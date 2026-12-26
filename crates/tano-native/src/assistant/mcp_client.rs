use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::State;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex as AsyncMutex,
};

use crate::{with_workspace_session, AppState};

const MAX_MCP_SERVERS: usize = 16;
const MAX_MCP_TOOLS_PER_SERVER: usize = 64;
const MCP_REQUEST_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_MCP_OUTPUT_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub disabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpConfigFile {
    #[serde(default)]
    mcp_servers: HashMap<String, McpServerConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSummary {
    pub name: String,
    pub transport: String,
    pub source: String,
    pub connected: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub tools: Vec<McpToolInfo>,
}

struct StdioConnection {
    child: Child,
    #[cfg(windows)]
    _tree: Option<super::cli::ProcessTree>,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: AtomicU64,
}

impl StdioConnection {
    async fn spawn(config: &McpServerConfig, cwd: &Path) -> Result<Self, String> {
        let cmd_str = config
            .command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("MCP stdio 配置缺少 command")?;

        let mut proc = Command::new(cmd_str);
        proc.args(&config.args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        for (k, v) in &config.env {
            proc.env(k, v);
        }
        #[cfg(windows)]
        proc.creation_flags(0x08000000);

        let mut child = proc
            .spawn()
            .map_err(|e| format!("无法启动 MCP Server ({cmd_str})：{e}"))?;

        #[cfg(windows)]
        let tree = child
            .id()
            .and_then(|pid| super::cli::ProcessTree::attach(pid).ok());

        let stdin = child.stdin.take().ok_or("无法打开 MCP stdin")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("无法打开 MCP stdout")?);

        let mut conn = Self {
            child,
            #[cfg(windows)]
            _tree: tree,
            stdin,
            stdout,
            next_id: AtomicU64::new(1),
        };

        // MCP JSON-RPC 2.0 initialize handshake
        let _init = conn
            .request(
                "initialize",
                json!({
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": { "name": "tano-assistant", "version": env!("CARGO_PKG_VERSION") }
                }),
            )
            .await?;
        let _ = conn.notify("notifications/initialized", json!({})).await;
        Ok(conn)
    }

    async fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        let line = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        }))
        .map_err(|e| e.to_string())?;
        self.stdin
            .write_all(format!("{line}\n").as_bytes())
            .await
            .map_err(|e| format!("写入 MCP 通知失败：{e}"))?;
        self.stdin.flush().await.map_err(|e| e.to_string())?;
        Ok(())
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let payload = serde_json::to_string(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        }))
        .map_err(|e| e.to_string())?;
        self.stdin
            .write_all(format!("{payload}\n").as_bytes())
            .await
            .map_err(|e| format!("发送 MCP 请求失败：{e}"))?;
        self.stdin.flush().await.map_err(|e| e.to_string())?;

        tokio::time::timeout(MCP_REQUEST_TIMEOUT, async {
            let mut line = String::new();
            loop {
                line.clear();
                let n = self
                    .stdout
                    .read_line(&mut line)
                    .await
                    .map_err(|e| format!("读取 MCP 响应失败：{e}"))?;
                if n == 0 {
                    return Err("MCP Server 进程已意外退出".into());
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if val.get("id").and_then(Value::as_u64) == Some(id) {
                    if let Some(err) = val.get("error") {
                        let msg = err
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("MCP 工具调用失败");
                        return Err(format!("MCP 错误：{msg}"));
                    }
                    return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        })
        .await
        .map_err(|_| "MCP 请求超时".to_string())?
    }
}

impl Drop for StdioConnection {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

#[derive(Default)]
pub struct McpClientPool {
    stdio: std::sync::Mutex<HashMap<String, Arc<AsyncMutex<StdioConnection>>>>,
}

impl McpClientPool {
    pub fn clear(&self) {
        if let Ok(mut map) = self.stdio.lock() {
            map.clear();
        }
    }

    fn get_stdio(&self, key: &str) -> Option<Arc<AsyncMutex<StdioConnection>>> {
        self.stdio.lock().ok()?.get(key).cloned()
    }

    fn insert_stdio(
        &self,
        check: &impl Fn() -> Result<(), String>,
        key: String,
        conn: Arc<AsyncMutex<StdioConnection>>,
    ) -> Result<(), String> {
        let mut map = self.stdio.lock().map_err(|_| "MCP 连接池不可用")?;
        check()?;
        map.insert(key, conn);
        Ok(())
    }

    fn remove_stdio(&self, key: &str) {
        if let Ok(mut map) = self.stdio.lock() {
            map.remove(key);
        }
    }
}

fn valid_server_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 48
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub(crate) fn load_mcp_configs(
    workspace_root: &Path,
    app_data_dir: Option<&Path>,
) -> Vec<(String, String, McpServerConfig)> {
    let mut merged: HashMap<String, (String, McpServerConfig)> = HashMap::new();

    if let Some(app_dir) = app_data_dir {
        let global_path = app_dir.join("mcp.json");
        if let Ok(text) = std::fs::read_to_string(&global_path) {
            if let Ok(parsed) = serde_json::from_str::<McpConfigFile>(&text) {
                for (name, cfg) in parsed.mcp_servers {
                    if valid_server_name(&name) && !cfg.disabled {
                        merged.insert(name, ("global".to_owned(), cfg));
                    }
                }
            }
        }
    }

    let space = app_data_dir.and_then(|data| crate::workspace::space_store::root(data).ok());
    for root in space
        .as_deref()
        .filter(|root| *root != workspace_root)
        .into_iter()
        .chain([workspace_root])
    {
        if !crate::storage::plain_directory(&root.join(".tano")) {
            continue;
        }
        let ws_path = root.join(".tano/mcp.json");
        if let Ok(text) = crate::storage::read_bounded(&ws_path, 1024 * 1024) {
            let Ok(text) = String::from_utf8(text) else {
                continue;
            };
            if let Ok(parsed) = serde_json::from_str::<McpConfigFile>(&text) {
                for (name, cfg) in parsed.mcp_servers {
                    if valid_server_name(&name) {
                        if cfg.disabled {
                            merged.remove(&name);
                        } else {
                            merged.insert(name, ("workspace".to_owned(), cfg));
                        }
                    }
                }
            }
        }
    }
    let mut items: Vec<(String, String, McpServerConfig)> = merged
        .into_iter()
        .map(|(name, (src, cfg))| (name, src, cfg))
        .collect();
    items.sort_by(|a, b| a.0.cmp(&b.0));
    items.truncate(MAX_MCP_SERVERS);
    items
}

fn parse_http_jsonrpc_body(body: &str) -> Result<Value, String> {
    let trimmed = body.trim();
    if trimmed.starts_with('{') {
        let val: Value = serde_json::from_str(trimmed).map_err(|_| "MCP HTTP 响应 JSON 无效")?;
        if let Some(err) = val.get("error") {
            let msg = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("MCP HTTP 调用失败");
            return Err(format!("MCP 错误：{msg}"));
        }
        return Ok(val.get("result").cloned().unwrap_or(Value::Null));
    }
    // Support Streamable HTTP SSE (`data: {...}`)
    for line in trimmed.lines().rev() {
        if let Some(data) = line.strip_prefix("data:") {
            let data = data.trim();
            if data.starts_with('{') {
                if let Ok(val) = serde_json::from_str::<Value>(data) {
                    if let Some(err) = val.get("error") {
                        let msg = err
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("MCP HTTP 调用失败");
                        return Err(format!("MCP 错误：{msg}"));
                    }
                    if let Some(res) = val.get("result") {
                        return Ok(res.clone());
                    }
                }
            }
        }
    }
    Err("无法解析 MCP HTTP 响应".into())
}

async fn http_mcp_request(
    config: &McpServerConfig,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let url_str = config
        .url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("MCP HTTP 配置缺少 url")?;
    let url = reqwest::Url::parse(url_str).map_err(|_| "MCP Server URL 无效")?;
    let is_local = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    if url.scheme() != "https" && !(url.scheme() == "http" && is_local) {
        return Err("远程 MCP Server 必须使用 HTTPS".into());
    }

    let client = reqwest::Client::builder()
        .timeout(MCP_REQUEST_TIMEOUT)
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;

    let mut req = client
        .post(url)
        .header("Accept", "application/json, text/event-stream")
        .header("Content-Type", "application/json")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params
        }));

    for (k, v) in &config.headers {
        req = req.header(k.as_str(), v.as_str());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("连接 MCP HTTP Server 失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("MCP HTTP Server 返回状态码 {}", resp.status()));
    }
    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取 MCP HTTP 响应失败：{e}"))?;
    parse_http_jsonrpc_body(&text)
}

fn parse_tools_list(value: &Value) -> Vec<McpToolInfo> {
    value
        .get("tools")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .take(MAX_MCP_TOOLS_PER_SERVER)
                .filter_map(|item| {
                    let name = item.get("name")?.as_str()?.trim().to_owned();
                    if name.is_empty() {
                        return None;
                    }
                    let description = item
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or(&name)
                        .chars()
                        .take(300)
                        .collect();
                    let input_schema = item
                        .get("inputSchema")
                        .filter(|v| v.is_object())
                        .cloned()
                        .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
                    Some(McpToolInfo {
                        name,
                        description,
                        input_schema,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn ensure_stdio_connection(
    check: &(impl Fn() -> Result<(), String> + Sync),
    pool: &McpClientPool,
    pool_key: &str,
    config: &McpServerConfig,
    cwd: &Path,
) -> Result<Arc<AsyncMutex<StdioConnection>>, String> {
    if let Some(existing) = pool.get_stdio(pool_key) {
        return Ok(existing);
    }
    let spawned = StdioConnection::spawn(config, cwd).await?;
    let arc = Arc::new(AsyncMutex::new(spawned));
    pool.insert_stdio(check, pool_key.to_owned(), arc.clone())?;
    Ok(arc)
}

#[tauri::command]
pub async fn assistant_mcp_servers_list(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    workspace_id: String,
    state: State<'_, AppState>,
    assistant_state: State<'_, super::AssistantState>,
) -> Result<Vec<McpServerSummary>, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "assistant_mcp_servers_list");
    crate::activation::while_active(&check, async {
        let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
        let app_dir = crate::app_data(&app).ok();
        let configs = load_mcp_configs(&root, app_dir.as_deref());
        let mut results = Vec::new();

        for (name, source, cfg) in configs {
            check()?;
            let is_http = cfg.url.as_deref().is_some_and(|u| !u.trim().is_empty());
            let transport = if is_http { "http" } else { "stdio" }.to_owned();
            let pool_key = format!("{workspace_id}:{name}");

            let list_res = if is_http {
                http_mcp_request(&cfg, "tools/list", json!({})).await
            } else {
                match ensure_stdio_connection(
                    &check,
                    &assistant_state.mcp_pool,
                    &pool_key,
                    &cfg,
                    &root,
                )
                .await
                {
                    Ok(conn) => {
                        let mut guard = conn.lock().await;
                        let res = guard.request("tools/list", json!({})).await;
                        if res.is_err() {
                            assistant_state.mcp_pool.remove_stdio(&pool_key);
                        }
                        res
                    }
                    Err(e) => Err(e),
                }
            };

            match list_res {
                Ok(val) => results.push(McpServerSummary {
                    name,
                    transport,
                    source,
                    connected: true,
                    error: None,
                    tools: parse_tools_list(&val),
                }),
                Err(err) => results.push(McpServerSummary {
                    name,
                    transport,
                    source,
                    connected: false,
                    error: Some(err),
                    tools: Vec::new(),
                }),
            }
        }

        Ok(results)
    })
    .await
}

#[tauri::command]
pub async fn assistant_mcp_tool_call(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    workspace_id: String,
    server: String,
    tool: String,
    arguments: Value,
    state: State<'_, AppState>,
    assistant_state: State<'_, super::AssistantState>,
) -> Result<Value, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "assistant_mcp_tool_call");
    crate::activation::while_active(&check, async {
        let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
        let app_dir = crate::app_data(&app).ok();
        let configs = load_mcp_configs(&root, app_dir.as_deref());
        let (_, _, cfg) = configs
            .into_iter()
            .find(|(name, _, _)| name == &server)
            .ok_or_else(|| format!("未找到已配置的 MCP Server：{server}"))?;

        let is_http = cfg.url.as_deref().is_some_and(|u| !u.trim().is_empty());
        let params = json!({
            "name": tool,
            "arguments": if arguments.is_object() { arguments } else { json!({}) }
        });

        let result = if is_http {
            http_mcp_request(&cfg, "tools/call", params).await?
        } else {
            let pool_key = format!("{workspace_id}:{server}");
            let conn =
                ensure_stdio_connection(&check, &assistant_state.mcp_pool, &pool_key, &cfg, &root)
                    .await?;
            let mut guard = conn.lock().await;
            let res = guard.request("tools/call", params).await;
            if res.is_err() {
                assistant_state.mcp_pool.remove_stdio(&pool_key);
            }
            res?
        };

        let serialized = serde_json::to_string(&result).unwrap_or_default();
        if serialized.len() > MAX_MCP_OUTPUT_BYTES {
            let mut end = MAX_MCP_OUTPUT_BYTES;
            while end > 0 && !serialized.is_char_boundary(end) {
                end -= 1;
            }
            return Ok(json!({
                "truncated": true,
                "preview": &serialized[..end],
                "notice": "[MCP 工具返回值超过 64 KB，已截断]"
            }));
        }
        Ok(result)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_and_merges_global_and_workspace_mcp_configs() {
        let ws = tempfile::tempdir().unwrap();
        let app_data = tempfile::tempdir().unwrap();

        std::fs::write(
            app_data.path().join("mcp.json"),
            r#"{"mcpServers":{"github":{"command":"npx","args":["-y","@mcp/github"]},"legacy":{"command":"old"}}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(ws.path().join(".tano")).unwrap();
        std::fs::write(
            ws.path().join(".tano/mcp.json"),
            r#"{"mcpServers":{"legacy":{"disabled":true},"local":{"url":"http://127.0.0.1:8787/mcp"}}}"#,
        )
        .unwrap();

        let space = app_data.path().join("unified-space/.tano");
        std::fs::create_dir_all(&space).unwrap();
        std::fs::write(
            space.join("mcp.json"),
            r#"{"mcpServers":{"space":{"command":"test"}}}"#,
        )
        .unwrap();
        let configs = load_mcp_configs(ws.path(), Some(app_data.path()));
        assert_eq!(configs.len(), 3);
        assert_eq!(configs[2].0, "space");
        assert_eq!(configs[0].0, "github");
        assert_eq!(configs[0].1, "global");
        assert_eq!(configs[1].0, "local");
        assert_eq!(configs[1].1, "workspace");
    }

    #[test]
    fn parses_json_and_sse_http_responses() {
        let json_res = parse_http_jsonrpc_body(
            r#"{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"ping"}]}}"#,
        )
        .unwrap();
        assert_eq!(parse_tools_list(&json_res).len(), 1);

        let sse_res = parse_http_jsonrpc_body(
            "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"ok\":true}}\n\n",
        )
        .unwrap();
        assert_eq!(sse_res["ok"], Value::Bool(true));
    }
}
