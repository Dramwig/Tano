use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicI64, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::State;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{watch, Mutex as AsyncMutex},
};

use crate::{with_workspace_session, AppState};

const MAX_DIAGNOSTICS: usize = 30;
const LSP_INIT_TIMEOUT: Duration = Duration::from_secs(12);
const LSP_DIAG_WAIT: Duration = Duration::from_millis(1200);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticItem {
    pub line: u32,
    pub column: u32,
    pub severity: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LspDiagnosticsResult {
    pub path: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    pub diagnostics: Vec<LspDiagnosticItem>,
}

struct LspServerSpec {
    id: &'static str,
    command: &'static str,
    args: &'static [&'static str],
    language_id: &'static str,
}

fn server_spec_for_path(path: &str) -> Option<LspServerSpec> {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "ts" | "tsx" | "mts" | "cts" => Some(LspServerSpec {
            id: "typescript",
            command: "typescript-language-server",
            args: &["--stdio"],
            language_id: "typescript",
        }),
        "js" | "jsx" | "mjs" | "cjs" => Some(LspServerSpec {
            id: "typescript",
            command: "typescript-language-server",
            args: &["--stdio"],
            language_id: "javascript",
        }),
        "rs" => Some(LspServerSpec {
            id: "rust-analyzer",
            command: "rust-analyzer",
            args: &[],
            language_id: "rust",
        }),
        "py" => Some(LspServerSpec {
            id: "pyright",
            command: "pyright-langserver",
            args: &["--stdio"],
            language_id: "python",
        }),
        "go" => Some(LspServerSpec {
            id: "gopls",
            command: "gopls",
            args: &[],
            language_id: "go",
        }),
        _ => None,
    }
}

fn path_to_file_uri(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let slash = stripped.replace('\\', "/");
    if slash.starts_with('/') {
        format!("file://{slash}")
    } else {
        format!("file:///{slash}")
    }
}

fn encode_lsp_frame(payload: &Value) -> Vec<u8> {
    let body = serde_json::to_string(payload).unwrap_or_default();
    format!("Content-Length: {}\r\n\r\n{}", body.len(), body).into_bytes()
}

async fn read_lsp_message(reader: &mut BufReader<ChildStdout>) -> Result<Value, String> {
    let mut content_length: Option<usize> = None;
    let mut header = String::new();
    loop {
        header.clear();
        let n = reader
            .read_line(&mut header)
            .await
            .map_err(|e| format!("读取 LSP 头失败：{e}"))?;
        if n == 0 {
            return Err("LSP 服务进程已关闭".into());
        }
        let trimmed = header.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse::<usize>().ok();
            }
        }
    }
    let len = content_length.ok_or("LSP 消息缺少 Content-Length")?;
    if len > 4 * 1024 * 1024 {
        return Err("LSP 消息超过大小限制".into());
    }
    let mut buf = vec![0u8; len];
    reader
        .read_exact(&mut buf)
        .await
        .map_err(|e| format!("读取 LSP 正文失败：{e}"))?;
    serde_json::from_slice(&buf).map_err(|e| format!("解析 LSP JSON 失败：{e}"))
}

pub(crate) fn parse_publish_diagnostics(
    params: &Value,
) -> Option<(String, Vec<LspDiagnosticItem>)> {
    let uri = params.get("uri")?.as_str()?.to_owned();
    let items = params
        .get("diagnostics")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .take(MAX_DIAGNOSTICS)
                .filter_map(|d| {
                    let msg = d.get("message")?.as_str()?.trim().to_owned();
                    let start = d.pointer("/range/start");
                    let line = start
                        .and_then(|s| s.get("line"))
                        .and_then(Value::as_u64)
                        .unwrap_or(0) as u32
                        + 1;
                    let column = start
                        .and_then(|s| s.get("character"))
                        .and_then(Value::as_u64)
                        .unwrap_or(0) as u32
                        + 1;
                    let severity = match d.get("severity").and_then(Value::as_u64).unwrap_or(1) {
                        1 => "error",
                        2 => "warning",
                        _ => "info",
                    }
                    .to_owned();
                    let code = d.get("code").and_then(|c| {
                        c.as_str()
                            .map(ToOwned::to_owned)
                            .or_else(|| c.as_i64().map(|n| n.to_string()))
                    });
                    let source = d
                        .get("source")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    Some(LspDiagnosticItem {
                        line,
                        column,
                        severity,
                        code,
                        source,
                        message: msg,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Some((uri, items))
}

struct LspClientHandle {
    server_id: String,
    child: Mutex<Option<Child>>,
    #[cfg(windows)]
    _tree: Option<crate::assistant::cli::ProcessTree>,
    stdin: AsyncMutex<ChildStdin>,
    diagnostics: Arc<Mutex<HashMap<String, Vec<LspDiagnosticItem>>>>,
    diag_tx: watch::Sender<u64>,
    diag_rx: watch::Receiver<u64>,
    opened_docs: Mutex<HashMap<String, i64>>,
    next_version: AtomicI64,
}

impl LspClientHandle {
    async fn spawn(spec: &LspServerSpec, workspace_root: &Path) -> Result<Self, String> {
        let mut proc = Command::new(spec.command);
        proc.args(spec.args)
            .current_dir(workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        proc.creation_flags(0x08000000);

        let mut child = proc
            .spawn()
            .map_err(|e| format!("本机未找到或无法启动 LSP ({})：{e}", spec.command))?;

        #[cfg(windows)]
        let tree = child
            .id()
            .and_then(|pid| crate::assistant::cli::ProcessTree::attach(pid).ok());

        let mut stdin = child.stdin.take().ok_or("无法打开 LSP stdin")?;
        let mut stdout = BufReader::new(child.stdout.take().ok_or("无法打开 LSP stdout")?);

        let root_uri = path_to_file_uri(workspace_root);
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "processId": std::process::id(),
                "rootUri": root_uri,
                "capabilities": {
                    "textDocument": {
                        "publishDiagnostics": { "relatedInformation": false }
                    }
                }
            }
        });
        stdin
            .write_all(&encode_lsp_frame(&init_req))
            .await
            .map_err(|e| format!("发送 LSP initialize 失败：{e}"))?;
        stdin.flush().await.map_err(|e| e.to_string())?;

        // Wait for initialize response (id == 1)
        tokio::time::timeout(LSP_INIT_TIMEOUT, async {
            loop {
                let msg = read_lsp_message(&mut stdout).await?;
                if msg.get("id").and_then(Value::as_u64) == Some(1) {
                    return Ok::<(), String>(());
                }
            }
        })
        .await
        .map_err(|_| "LSP 初始化超时".to_string())??;

        let initialized = json!({
            "jsonrpc": "2.0",
            "method": "initialized",
            "params": {}
        });
        stdin
            .write_all(&encode_lsp_frame(&initialized))
            .await
            .map_err(|e| format!("发送 LSP initialized 失败：{e}"))?;
        stdin.flush().await.map_err(|e| e.to_string())?;

        let diagnostics = Arc::new(Mutex::new(HashMap::new()));
        let (diag_tx, diag_rx) = watch::channel(0u64);
        let diag_map_bg = diagnostics.clone();
        let diag_tx_bg = diag_tx.clone();
        let counter = AtomicU64::new(1);

        tokio::spawn(async move {
            loop {
                let Ok(msg) = read_lsp_message(&mut stdout).await else {
                    break;
                };
                if msg.get("method").and_then(Value::as_str)
                    == Some("textDocument/publishDiagnostics")
                {
                    if let Some(params) = msg.get("params") {
                        if let Some((uri, items)) = parse_publish_diagnostics(params) {
                            if let Ok(mut map) = diag_map_bg.lock() {
                                map.insert(uri, items);
                            }
                            let next = counter.fetch_add(1, Ordering::Relaxed);
                            let _ = diag_tx_bg.send(next);
                        }
                    }
                }
            }
        });

        Ok(Self {
            server_id: spec.id.to_owned(),
            child: Mutex::new(Some(child)),
            #[cfg(windows)]
            _tree: tree,
            stdin: AsyncMutex::new(stdin),
            diagnostics,
            diag_tx,
            diag_rx,
            opened_docs: Mutex::new(HashMap::new()),
            next_version: AtomicI64::new(1),
        })
    }

    async fn sync_and_query(
        &self,
        uri: &str,
        language_id: &str,
        text: &str,
    ) -> Result<Vec<LspDiagnosticItem>, String> {
        let version = self.next_version.fetch_add(1, Ordering::Relaxed);
        let is_open = self
            .opened_docs
            .lock()
            .map(|m| m.contains_key(uri))
            .unwrap_or(false);

        let notif = if !is_open {
            if let Ok(mut m) = self.opened_docs.lock() {
                m.insert(uri.to_owned(), version);
            }
            json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didOpen",
                "params": {
                    "textDocument": {
                        "uri": uri,
                        "languageId": language_id,
                        "version": version,
                        "text": text
                    }
                }
            })
        } else {
            json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didChange",
                "params": {
                    "textDocument": { "uri": uri, "version": version },
                    "contentChanges": [{ "text": text }]
                }
            })
        };

        let mut rx = self.diag_rx.clone();
        let _ = *rx.borrow_and_update();
        {
            let mut stdin = self.stdin.lock().await;
            stdin
                .write_all(&encode_lsp_frame(&notif))
                .await
                .map_err(|e| format!("同步文档到 LSP 失败：{e}"))?;
            stdin.flush().await.map_err(|e| e.to_string())?;
        }

        // Wait briefly for updated publishDiagnostics notification
        let _ = tokio::time::timeout(LSP_DIAG_WAIT, rx.changed()).await;
        let _ = &self.diag_tx;

        let items = self
            .diagnostics
            .lock()
            .ok()
            .and_then(|m| m.get(uri).cloned())
            .unwrap_or_default();
        Ok(items)
    }
}

impl Drop for LspClientHandle {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut c) = guard.take() {
                let _ = c.start_kill();
            }
        }
    }
}

#[derive(Default)]
pub struct LspManager {
    clients: Mutex<HashMap<String, Arc<LspClientHandle>>>,
}

impl LspManager {
    pub fn clear(&self) {
        if let Ok(mut map) = self.clients.lock() {
            map.clear();
        }
    }

    fn get(&self, key: &str) -> Option<Arc<LspClientHandle>> {
        self.clients.lock().ok()?.get(key).cloned()
    }

    fn insert(&self, key: String, handle: Arc<LspClientHandle>) {
        if let Ok(mut map) = self.clients.lock() {
            map.insert(key, handle);
        }
    }
}

fn resolve_workspace_file(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let trimmed = rel.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains('\0') {
        return Err("路径必须是工作区内的相对路径".into());
    }
    let mut normalized = PathBuf::new();
    for comp in Path::new(&trimmed).components() {
        match comp {
            Component::Normal(p) => normalized.push(p),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("路径不能超出当前工作区目录".into());
            }
        }
    }
    let canon_root = std::fs::canonicalize(root).map_err(|_| "无法解析工作区根目录")?;
    let canon =
        std::fs::canonicalize(canon_root.join(&normalized)).map_err(|_| "目标文件不存在")?;
    if !canon.starts_with(&canon_root) || !canon.is_file() {
        return Err("不允许访问工作区之外的路径".into());
    }
    Ok(canon)
}

#[tauri::command]
pub async fn assistant_lsp_diagnostics(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    workspace_id: String,
    path: String,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<LspDiagnosticsResult, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "assistant_lsp_diagnostics");
    crate::activation::while_active(&check, async {
        let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
        let Some(spec) = server_spec_for_path(&path) else {
            return Ok(LspDiagnosticsResult {
                path,
                available: false,
                server: None,
                note: Some("当前文件类型未配置 LSP 映射".into()),
                diagnostics: Vec::new(),
            });
        };

        let root_for_read = root.clone();
        let path_for_read = path.clone();
        let (full_path, text) = tokio::task::spawn_blocking(move || {
            let full_path = resolve_workspace_file(&root_for_read, &path_for_read)?;
            let text = std::fs::read_to_string(&full_path).map_err(|_| "无法读取文件内容")?;
            Ok::<(PathBuf, String), String>((full_path, text))
        })
        .await
        .map_err(|_| "读取 LSP 诊断文件任务异常中止".to_string())??;
        let uri = path_to_file_uri(&full_path);
        let key = format!("{workspace_id}:{}", spec.id);

        let handle = match assistant_state.lsp.get(&key) {
            Some(existing) => existing,
            None => match LspClientHandle::spawn(&spec, &root).await {
                Ok(spawned) => {
                    let arc = Arc::new(spawned);
                    let _gate = assistant_state
                        .admission
                        .lock()
                        .map_err(|_| "任务注册失败")?;
                    check()?;
                    assistant_state.lsp.insert(key, arc.clone());
                    arc
                }
                Err(note) => {
                    return Ok(LspDiagnosticsResult {
                        path,
                        available: false,
                        server: Some(spec.id.to_owned()),
                        note: Some(note),
                        diagnostics: Vec::new(),
                    });
                }
            },
        };

        let diagnostics = handle.sync_and_query(&uri, spec.language_id, &text).await?;
        Ok(LspDiagnosticsResult {
            path,
            available: true,
            server: Some(handle.server_id.clone()),
            note: None,
            diagnostics,
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_lsp_content_length_frame_and_parses_diagnostics() {
        let frame = encode_lsp_frame(&json!({"jsonrpc":"2.0","id":1}));
        let text = String::from_utf8(frame).unwrap();
        assert!(text.starts_with("Content-Length: "));
        assert!(text.contains("\r\n\r\n{"));

        let params = json!({
            "uri": "file:///workspace/src/app.ts",
            "diagnostics": [
                {
                    "range": { "start": { "line": 4, "character": 10 } },
                    "severity": 1,
                    "code": 2322,
                    "source": "ts",
                    "message": "Type 'string' is not assignable to type 'number'."
                }
            ]
        });
        let (uri, items) = parse_publish_diagnostics(&params).unwrap();
        assert_eq!(uri, "file:///workspace/src/app.ts");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].line, 5);
        assert_eq!(items[0].column, 11);
        assert_eq!(items[0].severity, "error");
        assert_eq!(items[0].code.as_deref(), Some("2322"));
    }
}
