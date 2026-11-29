use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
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
struct FrontendBridgeEvent {
    request_id: String,
    method: String,
    params: Value,
    workspace_id: String,
    client_name: String,
    access: String,
}

pub struct LiveBridgeState {
    pending: Mutex<HashMap<String, oneshot::Sender<LiveBridgeResponse>>>,
    info: Mutex<Option<LiveBridgeInfo>>,
    info_path: Mutex<Option<PathBuf>>,
    enabled: AtomicBool,
}

impl Default for LiveBridgeState {
    fn default() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
            info: Mutex::new(None),
            info_path: Mutex::new(None),
            enabled: AtomicBool::new(true),
        }
    }
}

impl LiveBridgeState {
    pub fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    pub fn set_enabled(&self, enabled: bool) {
        self.enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn cleanup(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
        if let Ok(guard) = self.info_path.lock() {
            if let Some(path) = guard.as_ref() {
                let _ = std::fs::remove_file(path);
            }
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
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, &bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&temp, path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(data_dir) = crate::app_data(&app) else {
            return;
        };
        let Ok(listener) = TcpListener::bind("127.0.0.1:0").await else {
            return;
        };
        let Ok(addr) = listener.local_addr() else {
            return;
        };
        let token = generate_token();
        let info = LiveBridgeInfo {
            version: 1,
            pid: std::process::id(),
            port: addr.port(),
            token: token.clone(),
            started_at: time::OffsetDateTime::now_utc()
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_else(|_| "unknown".into()),
        };
        let info_path = data_dir.join("live-bridge.json");
        if write_info_file(&info_path, &info).is_err() {
            return;
        }
        {
            let state = app.state::<LiveBridgeState>();
            if let Ok(mut guard) = state.info.lock() {
                *guard = Some(info);
            }
            if let Ok(mut guard) = state.info_path.lock() {
                *guard = Some(info_path);
            };
        }
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let app_clone = app.clone();
            let expected_token = token.clone();
            tauri::async_runtime::spawn(async move {
                handle_connection(stream, app_clone, expected_token).await;
            });
        }
    });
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
    if !bridge.is_enabled() {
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

    let target_window = app
        .get_webview_window("main")
        .or_else(|| app.webview_windows().into_values().next());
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
                map.insert(request_id.clone(), tx);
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

    let event = FrontendBridgeEvent {
        request_id: request_id.clone(),
        method: rpc.method,
        params: rpc.params,
        workspace_id: rpc.workspace_id,
        client_name: rpc.client_name.unwrap_or_else(|| "external-mcp".into()),
        access: rpc.access.unwrap_or_else(|| "review".into()),
    };

    if window.emit("live-bridge:request", &event).is_err() {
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
        let _ = tx.send(response);
    }
    Ok(())
}

#[tauri::command]
pub fn live_bridge_status(state: State<'_, LiveBridgeState>) -> Result<Value, String> {
    let info = state.info.lock().map_err(|_| "活体桥状态锁异常")?.clone();
    Ok(json!({
        "enabled": state.is_enabled(),
        "running": info.is_some(),
        "port": info.as_ref().map(|i| i.port),
    }))
}

#[tauri::command]
pub fn live_bridge_set_enabled(
    state: State<'_, LiveBridgeState>,
    enabled: bool,
) -> Result<bool, String> {
    state.set_enabled(enabled);
    Ok(state.is_enabled())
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
