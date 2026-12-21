use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
};

const MAX_REQUEST_BYTES: usize = 2 * 1024 * 1024;
const RPC_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveBridgeInfo {
    pub version: u8,
    pub pid: u32,
    pub port: u16,
    pub token: String,
    pub started_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveBridgeAttachment {
    pub name: String,
    pub mime: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveBridgeResponse {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<LiveBridgeAttachment>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RpcRequestBody {
    method: String,
    #[serde(default)]
    params: Value,
    workspace_id: String,
    #[serde(default)]
    client_name: Option<String>,
    #[serde(default)]
    access: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FrontendBridgeEvent {
    request_id: String,
    method: String,
    params: Value,
    workspace_id: String,
    client_name: String,
    access: String,
}

#[derive(Default)]
pub struct LiveBridgeState {
    pending: Mutex<HashMap<String, PendingRequest>>,
    server: Mutex<Option<Server>>,
}

struct PendingRequest {
    request: Option<FrontendBridgeEvent>,
    reply: oneshot::Sender<LiveBridgeResponse>,
}

struct Server {
    info: LiveBridgeInfo,
    path: PathBuf,
    stop: oneshot::Sender<()>,
    done: std::sync::mpsc::Receiver<()>,
}

impl LiveBridgeState {
    fn is_current(&self, token: &str) -> bool {
        self.server.lock().is_ok_and(|s| {
            s.as_ref().is_some_and(|server| {
                constant_time_eq(server.info.token.as_bytes(), token.as_bytes())
            })
        })
    }
    pub fn cleanup(&self) {
        let server = self.server.lock().ok().and_then(|mut guard| guard.take());
        if let Some(server) = server {
            let _ = server.stop.send(());
            // The listener and all accepted sockets belong to a dedicated
            // runtime. Waiting here never blocks its executor.
            let _ = server.done.recv_timeout(Duration::from_secs(2));
            if std::fs::read(&server.path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<LiveBridgeInfo>(&bytes).ok())
                .is_some_and(|file| file.token == server.info.token)
            {
                let _ = std::fs::remove_file(&server.path);
            }
        }
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
    }
}

fn generate_token() -> String {
    let a = uuid::Uuid::new_v4();
    let b = uuid::Uuid::new_v4();
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(a.as_bytes());
    bytes[16..].copy_from_slice(b.as_bytes());
    URL_SAFE_NO_PAD.encode(bytes)
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn write_info_file(path: &Path, info: &LiveBridgeInfo) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let bytes = serde_json::to_vec_pretty(info).map_err(|e| e.to_string())?;
    let temp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = std::fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temp).map_err(|e| e.to_string())?;
    let result = std::io::Write::write_all(&mut file, &bytes);
    drop(file);
    if let Err(error) = result.and_then(|_| std::fs::rename(&temp, path)) {
        let _ = std::fs::remove_file(&temp);
        return Err(error.to_string());
    }
    Ok(())
}

async fn serve<F, Fut>(listener: TcpListener, mut stop: oneshot::Receiver<()>, handler: F)
where
    F: Fn(TcpStream) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let mut tasks = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _=&mut stop=>break,
            _=tasks.join_next(),if !tasks.is_empty()=>{},
            result=listener.accept(),if tasks.len()<32=>{
                match result {
                    Ok((stream,_))=>{ tasks.spawn(handler(stream)); },
                    Err(_)=>tokio::time::sleep(Duration::from_millis(100)).await,
                }
            }
        }
    }
    drop(listener);
    tasks.shutdown().await;
}

pub fn start(app: AppHandle) -> Result<(), String> {
    let state = app.state::<LiveBridgeState>();
    let mut guard = state.server.lock().map_err(|_| "活体桥状态锁异常")?;
    if guard.is_some() {
        return Err("活体桥已在运行".into());
    }
    let path = crate::app_data(&app)?.join("live-bridge.json");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let token = generate_token();
    let info = LiveBridgeInfo {
        version: 1,
        pid: std::process::id(),
        port: listener.local_addr().map_err(|e| e.to_string())?.port(),
        token: token.clone(),
        started_at: time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_else(|_| "unknown".into()),
    };
    let (stop, stopped) = oneshot::channel();
    let (done_tx, done) = std::sync::mpsc::channel();
    let (ready_tx, ready) = std::sync::mpsc::channel();
    let handle = app.clone();
    std::thread::Builder::new()
        .name("tano-live-bridge".into())
        .spawn(move || {
            let run = || -> std::io::Result<()> {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()?;
                rt.block_on(async move {
                    let listener = TcpListener::from_std(listener)?;
                    let _ = ready_tx.send(());
                    serve(listener, stopped, |stream| {
                        handle_connection(stream, handle.clone(), token.clone())
                    })
                    .await;
                    Ok(())
                })
            };
            let _ = run();
            let _ = done_tx.send(());
        })
        .map_err(|e| e.to_string())?;
    ready
        .recv_timeout(Duration::from_secs(2))
        .map_err(|_| "活体桥监听启动失败")?;
    write_info_file(&path, &info)?;
    *guard = Some(Server {
        info,
        path,
        stop,
        done,
    });
    Ok(())
}

async fn write_http_json(stream: &mut TcpStream, status: u16, reason: &str, body: &Value) {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n",
        payload.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    let _ = stream.write_all(&payload).await;
    let _ = stream.shutdown().await;
}

pub(crate) fn parse_http_request(
    raw: &[u8],
) -> Result<(String, String, HashMap<String, String>, &[u8]), &'static str> {
    let Some(header_end) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err("incomplete_headers");
    };
    let head = std::str::from_utf8(&raw[..header_end]).map_err(|_| "invalid_utf8")?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().ok_or("missing_request_line")?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().ok_or("missing_method")?.to_owned();
    let path = parts.next().ok_or("missing_path")?.to_owned();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_owned());
        }
    }
    Ok((method, path, headers, &raw[header_end + 4..]))
}

async fn handle_connection(mut stream: TcpStream, app: AppHandle, expected_token: String) {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut expected_total: Option<usize> = None;

    let read_result = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let n = stream.read(&mut chunk).await.map_err(|_| "read_error")?;
            if n == 0 {
                break;
            }
            if buf.len() + n > MAX_REQUEST_BYTES + 16_384 {
                return Err("payload_too_large");
            }
            buf.extend_from_slice(&chunk[..n]);
            if expected_total.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    if let Ok((_, _, headers, _)) = parse_http_request(&buf) {
                        let content_len = headers
                            .get("content-length")
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(0);
                        if content_len > MAX_REQUEST_BYTES {
                            return Err("payload_too_large");
                        }
                        expected_total = Some(pos + 4 + content_len);
                    }
                }
            }
            if let Some(total) = expected_total {
                if buf.len() >= total {
                    break;
                }
            }
        }
        Ok(())
    })
    .await;

    if read_result.is_err() || matches!(read_result, Ok(Err(_))) {
        write_http_json(
            &mut stream,
            400,
            "Bad Request",
            &json!({"ok": false, "code": "bad_request", "error": "无效的请求或正文超限"}),
        )
        .await;
        return;
    }

    let Ok((http_method, path, headers, body_bytes)) = parse_http_request(&buf) else {
        write_http_json(
            &mut stream,
            400,
            "Bad Request",
            &json!({"ok": false, "code": "bad_request", "error": "无法解析 HTTP 请求"}),
        )
        .await;
        return;
    };

    if http_method != "POST" || path != "/rpc" {
        write_http_json(
            &mut stream,
            404,
            "Not Found",
            &json!({"ok": false, "code": "not_found", "error": "仅支持 POST /rpc"}),
        )
        .await;
        return;
    }

    let auth = headers
        .get("authorization")
        .map(String::as_str)
        .unwrap_or("");
    let provided = auth.strip_prefix("Bearer ").unwrap_or("");
    if !constant_time_eq(provided.as_bytes(), expected_token.as_bytes()) {
        write_http_json(
            &mut stream,
            401,
            "Unauthorized",
            &json!({"ok": false, "code": "unauthorized", "error": "Live Bridge 令牌无效"}),
        )
        .await;
        return;
    }

    let bridge = app.state::<LiveBridgeState>();
    if !bridge.is_current(&expected_token) {
        write_http_json(
            &mut stream,
            503,
            "Service Unavailable",
            &json!({"ok": false, "code": "live_bridge_disabled", "error": "桌面端已关闭本机活体桥接"}),
        )
        .await;
        return;
    }

    let Ok(rpc) = serde_json::from_slice::<RpcRequestBody>(body_bytes) else {
        write_http_json(
            &mut stream,
            400,
            "Bad Request",
            &json!({"ok": false, "code": "invalid_json", "error": "RPC 请求体 JSON 无效"}),
        )
        .await;
        return;
    };

    // Verify active workspace UUID matches the caller's authorized workspace.
    let active_workspace_id = app
        .state::<crate::AppState>()
        .session
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| s.id().to_owned()));

    if rpc.method != "live.status" {
        match active_workspace_id.as_deref() {
            Some(active) if active == rpc.workspace_id => {}
            Some(active) => {
                write_http_json(
                    &mut stream,
                    409,
                    "Conflict",
                    &json!({
                        "ok": false,
                        "code": "workspace_mismatch",
                        "error": format!("桌面端当前打开的工作区（{active}）与 MCP 授权工作区（{}）不一致", rpc.workspace_id)
                    }),
                )
                .await;
                return;
            }
            None => {
                write_http_json(
                    &mut stream,
                    409,
                    "Conflict",
                    &json!({"ok": false, "code": "no_active_workspace", "error": "桌面端当前未打开本地工作区"}),
                )
                .await;
                return;
            }
        }
    }

    let target_window = app.get_webview_window("main");
    let Some(window) = target_window else {
        write_http_json(
            &mut stream,
            503,
            "Service Unavailable",
            &json!({"ok": false, "code": "no_window", "error": "桌面端没有可用工作台窗口"}),
        )
        .await;
        return;
    };

    let request_id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel::<LiveBridgeResponse>();
    let insert_error = match bridge.pending.lock() {
        Ok(mut map) => {
            if map.len() >= 16 {
                Some((
                    429u16,
                    "Too Many Requests",
                    "rate_limited",
                    "活体桥并发请求过多",
                ))
            } else {
                let event = FrontendBridgeEvent {
                    request_id: request_id.clone(),
                    method: rpc.method,
                    params: rpc.params,
                    workspace_id: rpc.workspace_id,
                    client_name: rpc.client_name.unwrap_or_else(|| "external-mcp".into()),
                    access: rpc.access.unwrap_or_else(|| "review".into()),
                };

                map.insert(
                    request_id.clone(),
                    PendingRequest {
                        request: Some(event),
                        reply: tx,
                    },
                );
                None
            }
        }
        Err(_) => Some((
            500u16,
            "Internal Server Error",
            "internal_error",
            "活体桥状态锁异常",
        )),
    };
    if let Some((status, reason, code, msg)) = insert_error {
        write_http_json(
            &mut stream,
            status,
            reason,
            &json!({"ok": false, "code": code, "error": msg}),
        )
        .await;
        return;
    }

    // Wakeup only. An event payload cannot supply a trusted RPC.
    if window.emit("live-bridge:request", &request_id).is_err() {
        if let Ok(mut map) = bridge.pending.lock() {
            map.remove(&request_id);
        }
        write_http_json(
            &mut stream,
            503,
            "Service Unavailable",
            &json!({"ok": false, "code": "emit_failed", "error": "无法向工作台前端派发请求"}),
        )
        .await;
        return;
    }

    match tokio::time::timeout(RPC_TIMEOUT, rx).await {
        Ok(Ok(response)) => {
            let value = serde_json::to_value(response).unwrap_or_else(|_| json!({"ok": false}));
            write_http_json(&mut stream, 200, "OK", &value).await;
        }
        Ok(Err(_)) => {
            write_http_json(
                &mut stream,
                503,
                "Service Unavailable",
                &json!({"ok": false, "code": "channel_closed", "error": "工作台窗口已关闭"}),
            )
            .await;
        }
        Err(_) => {
            if let Ok(mut map) = bridge.pending.lock() {
                map.remove(&request_id);
            }
            write_http_json(
                &mut stream,
                504,
                "Gateway Timeout",
                &json!({"ok": false, "code": "timeout", "error": "工作台响应活体请求超时"}),
            )
            .await;
        }
    }
}

#[tauri::command]
pub(crate) fn live_bridge_take(
    state: State<'_, LiveBridgeState>,
    request_id: String,
) -> Result<Option<FrontendBridgeEvent>, String> {
    Ok(state
        .pending
        .lock()
        .map_err(|_| "活体桥状态锁异常")?
        .get_mut(&request_id)
        .and_then(|item| item.request.take()))
}

#[tauri::command]
pub fn live_bridge_respond(
    state: State<'_, LiveBridgeState>,
    request_id: String,
    response: LiveBridgeResponse,
) -> Result<(), String> {
    let sender = state
        .pending
        .lock()
        .map_err(|_| "活体桥状态锁异常")?
        .remove(&request_id);
    if let Some(tx) = sender {
        let _ = tx.reply.send(response);
    }
    Ok(())
}

#[tauri::command]
pub fn live_bridge_status(state: State<'_, LiveBridgeState>) -> Result<Value, String> {
    let server = state.server.lock().map_err(|_| "活体桥状态锁异常")?;
    Ok(json!({
        "enabled":server.is_some(),
        "running":server.is_some(),
        "port":server.as_ref().map(|item|item.info.port),
    }))
}

fn malleable_file_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    if !matches!(
        name,
        "overlay.json" | "forge-drafts.json" | "proposals.json"
    ) {
        return Err("不支持的应用数据文件名".into());
    }
    Ok(crate::app_data(app)?.join("malleable").join(name))
}

#[tauri::command]
pub fn live_bridge_malleable_read(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let path = malleable_file_path(&app, &name)?;
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("无法读取 {name}：{e}"))?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("应用数据文件超过 4 MiB 上限".into());
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| "应用数据文件不是有效 UTF-8".into())
}

#[tauri::command]
pub fn live_bridge_malleable_write(
    app: AppHandle,
    name: String,
    content: String,
) -> Result<(), String> {
    if content.len() > 4 * 1024 * 1024 {
        return Err("应用数据内容超过 4 MiB 上限".into());
    }
    let path = malleable_file_path(&app, &name)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, content.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn shutdown_drops_the_listener_and_in_flight_connections() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (stop, stopped) = oneshot::channel();
        let (started, mut accepted) = tokio::sync::mpsc::channel(1);
        let task = tokio::spawn(serve(listener, stopped, move |mut stream| {
            let started = started.clone();
            async move {
                started.send(()).await.unwrap();
                let _ = stream.read_u8().await;
            }
        }));
        let mut peer = TcpStream::connect(address).await.unwrap();
        tokio::time::timeout(Duration::from_secs(2), accepted.recv())
            .await
            .unwrap()
            .unwrap();
        stop.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
        assert!(tokio::time::timeout(Duration::from_secs(2), peer.read_u8())
            .await
            .unwrap()
            .is_err());
        assert!(TcpStream::connect(address).await.is_err());
    }

    #[test]
    fn validates_constant_time_token_and_http_parser() {
        let token = generate_token();
        assert_eq!(token.len(), 43);
        assert!(constant_time_eq(token.as_bytes(), token.as_bytes()));
        assert!(!constant_time_eq(token.as_bytes(), b"wrong-token"));

        let raw = b"POST /rpc HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer abc\r\nContent-Length: 2\r\n\r\n{}";
        let (method, path, headers, body) = parse_http_request(raw).unwrap();
        assert_eq!(method, "POST");
        assert_eq!(path, "/rpc");
        assert_eq!(
            headers.get("authorization").map(String::as_str),
            Some("Bearer abc")
        );
        assert_eq!(body, b"{}");
    }
}
