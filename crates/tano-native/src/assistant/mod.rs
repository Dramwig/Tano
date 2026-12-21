use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
#[cfg(any(feature = "agent-harness", test))]
use serde_json::json;
use serde_json::Value;
use std::{
    collections::HashMap,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
#[cfg(feature = "agent-harness")]
use tauri::ipc::Channel;
use tauri::{State, WebviewWindow};
use tokio::sync::watch;

static CONNECTION_LOCK: Mutex<()> = Mutex::new(());
#[cfg(feature = "agent-harness")]
static SESSION_LOCK: Mutex<()> = Mutex::new(());

#[cfg(feature = "agent-harness")]
pub(crate) mod inbox;

#[cfg(feature = "models-extensions")]
pub(crate) mod cc_switch;

#[cfg(feature = "agent-harness")]
mod api;
#[cfg(feature = "agent-harness")]
pub(crate) mod cli;
#[cfg(not(feature = "agent-harness"))]
#[path = "cli/types.rs"]
pub(crate) mod cli;
#[cfg(feature = "agent-harness")]
pub(crate) mod coding;
#[cfg(feature = "agent-harness")]
pub(crate) use coding::{lsp, pty, runtime as coding_runtime};
#[cfg(feature = "agent-harness")]
pub(crate) mod mcp_client;
#[cfg(feature = "models-extensions")]
pub(crate) mod quota;
#[cfg(feature = "agent-harness")]
pub(crate) mod skills;
#[cfg(feature = "agent-harness")]
pub(crate) mod web;

#[cfg(feature = "agent-harness")]
#[derive(Default)]
pub struct AssistantState {
    admission: Mutex<()>,
    requests: Mutex<Requests>,
    profiles: Mutex<HashMap<String, api::Profile>>,
    pub(crate) mcp_pool: mcp_client::McpClientPool,
    pub(crate) bg_processes: coding_runtime::BackgroundProcessManager,
    pub(crate) checkpoints: coding_runtime::CodeCheckpointStore,
    pub(crate) lsp: lsp::LspManager,
    pub(crate) pty: pty::PtyManager,
}

#[derive(Default)]
struct Requests {
    active: HashMap<String, watch::Sender<bool>>,
    stopped: HashMap<String, Instant>,
}

impl Requests {
    fn stop_window(&self, label: &str) {
        for (owner, sender) in &self.active {
            if owner
                .rsplit_once(':')
                .is_some_and(|(window, _)| window == label)
            {
                let _ = sender.send(true);
            }
        }
    }
    fn start_scoped(
        &mut self,
        owner: &str,
        check: &impl Fn() -> Result<(), String>,
    ) -> Result<watch::Receiver<bool>, String> {
        // Holding the requests mutex prevents a revocation from missing a job
        // that passed dispatch before retirement but is only now starting.
        check()?;
        self.start(owner)
    }
    fn start(&mut self, owner: &str) -> Result<watch::Receiver<bool>, String> {
        self.stopped
            .retain(|_, at| at.elapsed() < Duration::from_secs(180));
        if self.stopped.remove(owner).is_some() {
            return Err("已停止生成".into());
        }
        if self.active.len() >= 8 || self.active.contains_key(owner) {
            return Err("助手运行数量超过限制或标识重复".into());
        }
        let (sender, receiver) = watch::channel(false);
        self.active.insert(owner.to_owned(), sender);
        Ok(receiver)
    }

    fn stop(&mut self, owner: String) -> Result<(), String> {
        if let Some(sender) = self.active.get(&owner) {
            let _ = sender.send(true);
        } else {
            self.stopped
                .retain(|_, at| at.elapsed() < Duration::from_secs(180));
            if self.stopped.len() >= 128 {
                return Err("停止请求过多，请稍后重试".into());
            }
            self.stopped.insert(owner, Instant::now());
        }
        Ok(())
    }
}

#[cfg(feature = "agent-harness")]
impl AssistantState {
    pub fn stop_window(&self, label: &str) {
        if let Ok(requests) = self.requests.lock() {
            requests.stop_window(label);
        }
        let _gate = self.admission.lock().unwrap_or_else(|e| e.into_inner());
        self.bg_processes.kill_all();
        self.pty.kill_all();
        self.lsp.clear();
        self.mcp_pool.clear();
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Protocol {
    ChatCompletions,
    Responses,
}

impl Default for Protocol {
    fn default() -> Self {
        Self::ChatCompletions
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "kebab-case")]
pub enum ExecutionTarget {
    #[default]
    Local,
    RemoteActiveSsh,
    RemoteHost {
        #[serde(rename = "hostId")]
        host_id: String,
    },
}

impl ExecutionTarget {
    pub fn is_local(&self) -> bool {
        matches!(self, Self::Local)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connection {
    id: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg(feature = "models-extensions")]
    quota: Option<quota::Config>,
    #[cfg(not(feature = "models-extensions"))]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    quota: Option<Value>,
    #[serde(default)]
    kind: crate::assistant_cli::Kind,
    #[serde(default)]
    cli_path: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    cli_native_capabilities: bool,
    #[serde(default, skip_serializing_if = "ExecutionTarget::is_local")]
    execution_target: ExecutionTarget,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reasoning_effort: Option<crate::assistant_cli::ReasoningEffort>,
    endpoint: String,
    #[serde(default)]
    protocol: Protocol,
    #[serde(default = "auto_adapt_default")]
    auto_adapt: bool,
    #[serde(default, skip_serializing, rename = "model")]
    _legacy_model: Option<String>,
    tools: bool,
    max_output_tokens: u32,
    #[serde(default)]
    has_key: bool,
}

fn auto_adapt_default() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredConnection {
    config: Connection,
    credential: Option<String>,
    #[serde(default)]
    quota_credential: Option<String>,
}

fn assistant_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = crate::app_data(app)?.join("assistant");
    std::fs::create_dir_all(&dir).map_err(|_| "无法创建助手数据目录")?;
    Ok(dir)
}

fn valid_id(id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| "助手记录标识无效".into())
}

fn endpoint(value: &str) -> Result<reqwest::Url, String> {
    service_endpoint(value, "chat/completions")
}

#[cfg(feature = "agent-harness")]
fn generation_endpoint(config: &Connection) -> Result<reqwest::Url, String> {
    service_endpoint(
        &config.endpoint,
        match config.protocol {
            Protocol::ChatCompletions => "chat/completions",
            Protocol::Responses => "responses",
        },
    )
}

fn service_endpoint(value: &str, resource: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(value).map_err(|_| "模型服务地址无效")?;
    let local = matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    );
    if (url.scheme() != "https" && !(url.scheme() == "http" && local))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host_str().is_none()
    {
        return Err("远程模型须使用 HTTPS；地址不能包含凭据、查询或片段".into());
    }
    let path = url.path().trim_end_matches('/').to_string();
    url.set_path(&format!("{path}/{resource}"));
    Ok(url)
}

fn validate_connection(connection: &Connection) -> Result<(), String> {
    #[cfg(feature = "models-extensions")]
    if let Some(config) = &connection.quota {
        quota::validate(config)?;
    }
    valid_id(&connection.id)?;
    if connection.icon.as_ref().is_some_and(|icon| {
        icon.len() > 64
            || !icon
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    }) {
        return Err("连接头像标识无效".into());
    }
    if connection.name.trim().is_empty()
        || connection.name.len() > 120
        || connection.endpoint.len() > 2000
        || !(256..=32768).contains(&connection.max_output_tokens)
    {
        return Err("模型连接设置无效".into());
    }
    if connection.kind == crate::assistant_cli::Kind::Api {
        if !connection.execution_target.is_local() {
            return Err("API 模式连接仅支持本地直连，远端执行仅适用于 Codex/Claude CLI".into());
        }
        endpoint(&connection.endpoint)?;
    } else if connection.cli_path.len() > 2000 || connection.cli_path.chars().any(char::is_control)
    {
        return Err("CLI 路径无效".into());
    } else if !connection.execution_target.is_local() {
        #[cfg(not(feature = "ssh"))]
        return Err("当前构建没有 SSH 远端执行能力".into());
        #[cfg(all(feature = "ssh", feature = "agent-harness"))]
        crate::ssh::remote_cli::validate_remote_cli_path(&connection.cli_path)?;
        #[cfg(feature = "ssh")]
        if let ExecutionTarget::RemoteHost { host_id } = &connection.execution_target {
            if host_id.trim().is_empty()
                || host_id.len() > 128
                || host_id.chars().any(char::is_control)
            {
                return Err("远端 SSH 主机标识无效".into());
            }
        }
    }
    Ok(())
}

#[cfg(feature = "agent-harness")]
#[cfg(feature = "ssh")]
async fn resolve_remote_cli_transport(
    app: &tauri::AppHandle,
    target: &ExecutionTarget,
) -> Result<std::sync::Arc<dyn crate::ssh::transport::RemoteTransport>, String> {
    use tauri::Manager as _;
    match target {
        ExecutionTarget::Local => Err("本地连接不需要 SSH 传输".into()),
        ExecutionTarget::RemoteActiveSsh => {
            let state = app.state::<crate::AppState>();
            let remote = crate::remote_session(&state)
                .ok_or("当前未打开 SSH 远端工作区；请先连接远端工作区，或指定固定 SSH 主机")?;
            Ok(remote.transport.clone())
        }
        ExecutionTarget::RemoteHost { host_id } => {
            let ssh = app.state::<crate::ssh::SshState>();
            // An assistant request cannot mint a fresh SSH connection or
            // reactivate a retired module. Borrow a connection the user opened.
            let conn = if app
                .try_state::<crate::activation::NativeActivations>()
                .is_some_and(|state| state.protects("ssh_connect"))
            {
                ssh.get_existing(host_id)
                    .await
                    .ok_or("请先在 SSH 模块中连接指定主机")?
            } else {
                ssh.get_or_connect(app, host_id, false, &|| Ok(())).await?
            };
            Ok(conn.transport.clone())
        }
    }
}

fn read_connections(directory: &Path) -> Result<Vec<StoredConnection>, String> {
    let path = directory.join("connections.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let bytes = std::fs::read(path).map_err(|_| "无法读取模型连接")?;
    let connections: Vec<StoredConnection> =
        serde_json::from_slice(&bytes).map_err(|_| "模型连接数据损坏，原记录已保留")?;
    if connections.len() > 20 {
        return Err("模型连接数量超过限制".into());
    }
    for stored in &connections {
        validate_connection(&stored.config)?;
        if let Some(credential) = &stored.credential {
            valid_id(credential)?;
        }
        if let Some(credential) = &stored.quota_credential {
            valid_id(credential)?;
        }
    }
    Ok(connections)
}

fn atomic_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path.parent().ok_or("助手数据路径无效")?;
    std::fs::create_dir_all(parent).map_err(|_| "无法创建助手数据目录")?;
    let bytes = serde_json::to_vec(value).map_err(|_| "助手数据无法序列化")?;
    let mut staged = tempfile::NamedTempFile::new_in(parent).map_err(|_| "无法保存助手数据")?;
    staged.write_all(&bytes).map_err(|_| "无法保存助手数据")?;
    staged
        .as_file()
        .sync_all()
        .map_err(|_| "无法持久化助手数据")?;
    staged.persist(path).map_err(|_| "无法发布助手数据")?;
    Ok(())
}

fn credential(id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("Tano.Assistant", id).map_err(|_| "无法访问系统凭据库".into())
}

fn load_connection(app: &tauri::AppHandle, id: &str) -> Result<StoredConnection, String> {
    valid_id(id)?;
    let _guard = CONNECTION_LOCK.lock().map_err(|_| "模型连接正忙")?;
    read_connections(&assistant_dir(app)?)?
        .into_iter()
        .find(|item| item.config.id == id)
        .ok_or_else(|| "模型连接已移除".into())
}

fn http_client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(timeout)
        .build()
        .map_err(|_| "无法建立模型连接".into())
}

fn authenticate(
    request: reqwest::RequestBuilder,
    config: &StoredConnection,
) -> Result<reqwest::RequestBuilder, String> {
    match &config.credential {
        Some(id) => {
            let secret = credential(id)?
                .get_password()
                .map_err(|_| "无法读取 API 密钥，请重新配置连接")?;
            Ok(request.bearer_auth(secret))
        }
        None => Ok(request),
    }
}

pub(crate) fn valid_model_id(model: &str) -> bool {
    !model.is_empty()
        && model.trim() == model
        && model.encode_utf16().count() <= 200
        && !model.chars().any(char::is_control)
}

#[derive(Default)]
#[cfg(feature = "models-extensions")]
pub struct CatalogState {
    requests: Mutex<Requests>,
}
#[cfg(feature = "models-extensions")]
impl CatalogState {
    pub fn stop_window(&self, label: &str) {
        if let Ok(requests) = self.requests.lock() {
            requests.stop_window(label);
        }
    }
}
#[tauri::command]
#[cfg(feature = "models-extensions")]
pub fn assistant_catalog_cancel(
    window: WebviewWindow,
    state: State<CatalogState>,
    request_id: String,
) -> Result<(), String> {
    valid_id(&request_id)?;
    let owner = format!("{}:{request_id}", window.label());
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .stop(owner)
}

#[cfg(feature = "models-extensions")]
#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CatalogFormat {
    Model,
    Name,
    Id,
}

#[cfg(feature = "models-extensions")]
fn parse_catalog(value: Value, formats: &[CatalogFormat]) -> Result<Vec<String>, String> {
    // Never reinterpret a malformed standard response via a less restrictive schema.
    if value.get("data").is_some() || formats.is_empty() {
        return parse_models(value);
    }
    let entries = value
        .get("models")
        .and_then(Value::as_array)
        .ok_or("模型列表格式无效")?;
    if entries.len() > 1000 || formats.len() > 3 {
        return Err("模型列表超出限制".into());
    }
    let mut models = std::collections::BTreeSet::new();
    for entry in entries {
        let id = formats
            .iter()
            .find_map(|format| {
                entry.get(match format {
                    CatalogFormat::Model => "model",
                    CatalogFormat::Name => "name",
                    CatalogFormat::Id => "id",
                })
            })
            .and_then(Value::as_str)
            .filter(|id| valid_model_id(id))
            .ok_or("模型列表包含无效 ID")?;
        models.insert(id.to_owned());
    }
    Ok(models.into_iter().collect())
}

#[cfg(feature = "models-extensions")]
fn parse_models(value: Value) -> Result<Vec<String>, String> {
    let entries = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or("模型列表格式无效")?;
    if entries.len() > 1000 {
        return Err("模型列表超过 1000 项".into());
    }
    let mut models = std::collections::BTreeSet::new();
    for entry in entries {
        let id = entry
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| valid_model_id(id))
            .ok_or("模型列表包含无效 ID")?;
        models.insert(id.to_owned());
    }
    Ok(models.into_iter().collect())
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub async fn assistant_models(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, CatalogState>,
    connection_id: String,
    request_id: String,
    catalog_formats: Option<Vec<CatalogFormat>>,
) -> Result<Vec<String>, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_models");
    valid_id(&request_id)?;
    let config = load_connection(&app, &connection_id)?;
    let owner = format!("{}:{request_id}", window.label());
    let mut cancelled = state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .start_scoped(&owner, &check)?;
    let result = async {
        if config.config.kind != crate::assistant_cli::Kind::Api {
            return Err("[tano:cli-catalog]".into());
        }
        let url = service_endpoint(&config.config.endpoint, "models")?;
        let request = authenticate(http_client(Duration::from_secs(30))?.get(url), &config)?;
        let mut response = tokio::select! {
            _ = cancelled.changed() => return Err("已取消读取模型列表".into()),
            response = request.send() => response.map_err(|_| "模型列表读取失败或超时，请检查网络与服务地址")?,
        };
        if !response.status().is_success() {
            return Err(match response.status().as_u16() {
                401 | 403 => "API 密钥无效或无权读取模型列表".into(),
                404 | 405 => "服务不支持模型列表".into(),
                429 => "模型服务限流或额度不足，请稍后重试".into(),
                status => format!("模型列表返回 HTTP {status}"),
            });
        }
        let mut bytes = Vec::new();
        loop {
            let chunk = tokio::select! {
                _ = cancelled.changed() => return Err("已取消读取模型列表".into()),
                chunk = response.chunk() => chunk.map_err(|_| "模型列表响应中断或超时")?,
            };
            let Some(chunk) = chunk else { break; };
            if bytes.len() + chunk.len() > 1_000_000 { return Err("模型列表响应超过大小限制".into()); }
            bytes.extend_from_slice(&chunk);
        }
        let value = serde_json::from_slice(&bytes).map_err(|_| "模型列表不是有效 JSON")?;
        parse_catalog(value, catalog_formats.as_deref().unwrap_or_default())
    }.await;
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .active
        .remove(&owner);
    result
}

#[cfg(feature = "models-extensions")]
const MAX_AUDIO_TRANSCRIPTION_BYTES: usize = 25 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg(feature = "models-extensions")]
pub struct TranscriptionPayload {
    audio_base64: String,
    mime_type: String,
    file_name: Option<String>,
    language: Option<String>,
    model: Option<String>,
}

#[cfg(feature = "models-extensions")]
fn sanitize_multipart_token(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .chars()
        .filter(|ch| !matches!(ch, '\r' | '\n' | '"'))
        .take(120)
        .collect();
    if cleaned.trim().is_empty() {
        fallback.into()
    } else {
        cleaned
    }
}

#[cfg(feature = "models-extensions")]
fn build_transcription_multipart(
    boundary: &str,
    audio_bytes: &[u8],
    mime_type: &str,
    file_name: &str,
    model: &str,
    language: Option<&str>,
) -> Vec<u8> {
    let mut body = Vec::with_capacity(audio_bytes.len() + 512);
    let safe_name = sanitize_multipart_token(file_name, "voice.webm");
    let safe_mime = sanitize_multipart_token(mime_type, "audio/webm");
    let safe_model = sanitize_multipart_token(model, "whisper-1");

    let _ = write!(
        body,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe_name}\"\r\nContent-Type: {safe_mime}\r\n\r\n"
    );
    body.extend_from_slice(audio_bytes);
    body.extend_from_slice(b"\r\n");

    let _ = write!(
        body,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{safe_model}\r\n"
    );
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
        let safe_lang = sanitize_multipart_token(lang, "");
        if !safe_lang.is_empty() {
            let _ = write!(
                body,
                "--{boundary}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n{safe_lang}\r\n"
            );
        }
    }
    let _ = write!(
        body,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n--{boundary}--\r\n"
    );
    body
}

#[cfg(feature = "models-extensions")]
fn parse_transcription_response(bytes: &[u8]) -> Result<String, String> {
    if let Ok(value) = serde_json::from_slice::<Value>(bytes) {
        if let Some(text) = value.get("text").and_then(Value::as_str) {
            return Ok(text.trim().to_string());
        }
        return Err("语音转录响应缺少 text 字段".into());
    }
    let raw = String::from_utf8(bytes.to_vec()).map_err(|_| "语音转录响应格式无效")?;
    Ok(raw.trim().to_string())
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub async fn assistant_transcribe(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, CatalogState>,
    connection_id: String,
    request_id: String,
    request: TranscriptionPayload,
) -> Result<String, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_transcribe");
    valid_id(&request_id)?;
    let config = load_connection(&app, &connection_id)?;
    if config.config.kind != crate::assistant_cli::Kind::Api {
        return Err(
            "当前连接为 CLI 模式，不支持语音转录接口；请切换 API 连接或使用浏览器语音识别".into(),
        );
    }
    let audio_bytes = STANDARD
        .decode(request.audio_base64.trim())
        .map_err(|_| "音频数据编码无效")?;
    if audio_bytes.is_empty() {
        return Err("未录到有效音频".into());
    }
    if audio_bytes.len() > MAX_AUDIO_TRANSCRIPTION_BYTES {
        return Err("录音文件超过 25 MB 上限，请分段录制".into());
    }
    let owner = format!("{}:{request_id}", window.label());
    let mut cancelled = state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .start_scoped(&owner, &check)?;
    let result = async {
        let url = service_endpoint(&config.config.endpoint, "audio/transcriptions")?;
        let boundary = format!("tano-voice-{}", uuid::Uuid::new_v4().simple());
        let file_name = request.file_name.as_deref().unwrap_or("voice.webm");
        let model = request
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("whisper-1");
        let body = build_transcription_multipart(
            &boundary,
            &audio_bytes,
            &request.mime_type,
            file_name,
            model,
            request.language.as_deref(),
        );
        let http_request = authenticate(
            http_client(Duration::from_secs(60))?
                .post(url)
                .header(
                    reqwest::header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body),
            &config,
        )?;
        let mut response = tokio::select! {
            _ = cancelled.changed() => return Err("已取消语音转录".into()),
            response = http_request.send() => response.map_err(|_| "语音转录请求失败或超时，请检查网络与服务地址")?,
        };
        if !response.status().is_success() {
            return Err(match response.status().as_u16() {
                401 | 403 => "API 密钥无效或无权访问语音转录接口".into(),
                404 | 405 | 501 => "当前模型服务不支持 /audio/transcriptions 语音转录接口".into(),
                429 => "语音转录服务限流或额度不足，请稍后重试".into(),
                status => format!("语音转录返回 HTTP {status}"),
            });
        }
        let mut bytes = Vec::new();
        loop {
            let chunk = tokio::select! {
                _ = cancelled.changed() => return Err("已取消语音转录".into()),
                chunk = response.chunk() => chunk.map_err(|_| "语音转录响应中断或超时")?,
            };
            let Some(chunk) = chunk else { break };
            if bytes.len() + chunk.len() > 1_000_000 {
                return Err("语音转录响应超过大小限制".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        parse_transcription_response(&bytes)
    }
    .await;
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .active
        .remove(&owner);
    result
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub fn assistant_protocol_version() -> u32 {
    15
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub fn assistant_connections(app: tauri::AppHandle) -> Result<Vec<Connection>, String> {
    let _guard = CONNECTION_LOCK.lock().map_err(|_| "模型连接正忙")?;
    Ok(read_connections(&assistant_dir(&app)?)?
        .into_iter()
        .map(|stored| Connection {
            has_key: stored.credential.is_some(),
            ..stored.config
        })
        .collect())
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub fn assistant_connection_key(
    app: tauri::AppHandle,
    connection_id: String,
) -> Result<String, String> {
    let connection = load_connection(&app, &connection_id)?;
    let id = connection.credential.ok_or("此连接没有已保存的 API 密钥")?;
    credential(&id)?
        .get_password()
        .map_err(|_| "无法读取 API 密钥，请重新配置连接".into())
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub fn assistant_connection_save(
    app: tauri::AppHandle,
    mut connection: Connection,
    key: Option<String>,
) -> Result<(), String> {
    validate_connection(&connection)?;
    let _guard = CONNECTION_LOCK.lock().map_err(|_| "模型连接正忙")?;
    let directory = assistant_dir(&app)?;
    let mut connections = read_connections(&directory)?;
    let old = connections
        .iter()
        .find(|item| item.config.id == connection.id)
        .cloned();
    // Quota has its own editor and save command; a stale model form must not overwrite it.
    if let Some(previous) = &old {
        connection.quota = previous.config.quota.clone();
    }
    if old.is_none() && connections.len() >= 20 {
        return Err("最多保存 20 个模型连接".into());
    }
    if old.as_ref().is_some_and(|s| {
        s.quota_credential.is_some()
            && s.config
                .quota
                .as_ref()
                .and_then(|c| c.base_url.as_deref())
                .filter(|s| !s.is_empty())
                .is_none()
            && s.config.endpoint != connection.endpoint
    }) {
        return Err("请先在额度查询面板清除独立查询密钥，再更换模型服务地址".into());
    }
    #[cfg(not(feature = "agent-harness"))]
    if connection.kind != crate::assistant_cli::Kind::Api {
        return Err("CLI 连接需要 Agent 运行环境".into());
    }
    #[cfg(feature = "agent-harness")]
    if connection.kind != crate::assistant_cli::Kind::Api {
        if connection.execution_target.is_local() {
            crate::assistant_cli::resolve(connection.kind, &connection.cli_path)?;
        }
        connections.retain(|item| item.config.id != connection.id);
        connections.push(StoredConnection {
            config: connection,
            credential: None,
            quota_credential: old.as_ref().and_then(|item| item.quota_credential.clone()),
        });
        atomic_json(&directory.join("connections.json"), &connections)?;
        if let Some(id) = old.and_then(|old| old.credential) {
            let _ = credential(&id)?.delete_credential();
        }
        return Ok(());
    }
    let supplied = key.filter(|value| !value.is_empty());
    if let Some(previous) = &old {
        if previous.credential.is_some()
            && supplied.is_none()
            && previous.config.kind == crate::assistant_cli::Kind::Api
            && endpoint(&previous.config.endpoint)?.origin()
                != endpoint(&connection.endpoint)?.origin()
        {
            return Err("模型服务主机已变化，请重新填写 API 密钥或新增无密钥的本机连接".into());
        }
    }
    if supplied
        .as_ref()
        .is_some_and(|value| value.len() > 2000 || value.contains(['\r', '\n']))
    {
        return Err("API 密钥格式无效".into());
    }
    if supplied.is_none()
        && old.as_ref().is_some_and(|old| {
            old.config.kind == crate::assistant_cli::Kind::Api
                && old.config.endpoint != connection.endpoint
        })
    {
        return Err("更换服务地址时请重新填写 API 密钥".into());
    }
    let new_id = supplied.as_ref().map(|_| uuid::Uuid::new_v4().to_string());
    let credential_id = new_id
        .clone()
        .or_else(|| old.as_ref().and_then(|old| old.credential.clone()));
    let remote = reqwest::Url::parse(&connection.endpoint)
        .map_err(|_| "模型地址无效")?
        .scheme()
        == "https";
    if remote && credential_id.is_none() {
        return Err("请填写 API 密钥".into());
    }
    if let (Some(id), Some(secret)) = (&new_id, &supplied) {
        credential(id)?
            .set_password(secret)
            .map_err(|_| "无法将 API 密钥存入系统凭据库")?;
    }
    connections.retain(|item| item.config.id != connection.id);
    connections.push(StoredConnection {
        config: connection,
        credential: credential_id.clone(),
        quota_credential: old.as_ref().and_then(|item| item.quota_credential.clone()),
    });
    if let Err(error) = atomic_json(&directory.join("connections.json"), &connections) {
        if let Some(id) = new_id {
            let _ = credential(&id)?.delete_credential();
        }
        return Err(error);
    }
    if let Some(id) = old
        .and_then(|old| old.credential)
        .filter(|id| Some(id) != credential_id.as_ref())
    {
        let _ = credential(&id)?.delete_credential();
    }
    Ok(())
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub fn assistant_connection_remove(app: tauri::AppHandle, id: String) -> Result<(), String> {
    valid_id(&id)?;
    let _guard = CONNECTION_LOCK.lock().map_err(|_| "模型连接正忙")?;
    let directory = assistant_dir(&app)?;
    let mut connections = read_connections(&directory)?;
    let removed = connections
        .iter()
        .find(|item| item.config.id == id)
        .and_then(|item| item.credential.clone());
    let quota_removed = connections
        .iter()
        .find(|item| item.config.id == id)
        .and_then(|item| item.quota_credential.clone());
    connections.retain(|item| item.config.id != id);
    atomic_json(&directory.join("connections.json"), &connections)?;
    if let Some(id) = removed {
        let _ = credential(&id)?.delete_credential();
    }
    if let Some(id) = quota_removed {
        let _ = credential(&id)?.delete_credential();
    }
    Ok(())
}

#[tauri::command]
#[cfg(feature = "agent-harness")]
pub async fn assistant_cli_models(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, AssistantState>,
    connection_id: String,
    request_id: String,
) -> Result<Vec<String>, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_cli_models");
    valid_id(&request_id)?;
    let config = load_connection(&app, &connection_id)?;
    let owner = format!("{}:{request_id}", window.label());
    let cancelled = state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .start_scoped(&owner, &check)?;
    let result = async {
        if config.config.kind != crate::assistant_cli::Kind::Api {
            if !config.config.execution_target.is_local() {
                #[cfg(not(feature = "ssh"))]
                return Err("当前构建没有 SSH 远端执行能力".into());
                #[cfg(feature = "ssh")]
                let transport =
                    resolve_remote_cli_transport(&app, &config.config.execution_target).await?;
                #[cfg(feature = "ssh")]
                return crate::ssh::remote_cli::probe_remote_cli_models(
                    transport.as_ref(),
                    config.config.kind,
                    &config.config.cli_path,
                )
                .await;
            }
            return crate::assistant_cli::models(
                config.config.kind,
                &config.config.cli_path,
                &assistant_dir(&app)?,
                cancelled,
            )
            .await;
        }
        Err("模型目录只允许查询 CLI 连接".into())
    }
    .await;
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .active
        .remove(&owner);
    result
}

#[tauri::command]
#[cfg(feature = "agent-harness")]
pub fn assistant_harness_protocol_version() -> u32 {
    15
}

#[cfg(feature = "agent-harness")]
fn is_attachment_image(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    )
}

#[cfg(feature = "agent-harness")]
fn is_responses_only_attachment(mime: &str) -> bool {
    mime != "application/pdf" && !is_attachment_image(mime)
}

#[cfg(feature = "agent-harness")]
fn is_attachment_mime(mime: &str) -> bool {
    let valid_part = |part: &str| {
        !part.is_empty()
            && part.bytes().all(|byte| {
                byte.is_ascii_lowercase() || byte.is_ascii_digit() || b".+_-".contains(&byte)
            })
    };
    mime.len() <= 127
        && mime
            .split_once('/')
            .is_some_and(|(kind, subtype)| valid_part(kind) && valid_part(subtype))
}

#[cfg(feature = "agent-harness")]
fn request_messages(config: &Connection, request: &Value) -> Result<Vec<Value>, String> {
    let message_bytes = serde_json::to_vec(request)
        .map_err(|_| "模型请求无效")?
        .len();
    if message_bytes > 7_000_000 {
        return Err("模型请求超过大小限制".into());
    }
    let mut messages = request
        .get("messages")
        .and_then(Value::as_array)
        .ok_or("模型消息无效")?
        .clone();
    if messages.is_empty() || messages.len() > 350 {
        return Err("模型消息数量无效".into());
    }
    let mut decoded_bytes = 0;
    let mut encoded_bytes = 0;
    let mut attachment_count = 0;
    for message in &mut messages {
        if message["content"].is_array() {
            return Err("模型消息内容无效".into());
        }
        let Some(attachments) = message
            .as_object_mut()
            .and_then(|item| item.remove("attachments"))
        else {
            continue;
        };
        let attachments = attachments
            .as_array()
            .filter(|items| !items.is_empty())
            .ok_or("模型附件无效")?;
        attachment_count += attachments.len();
        if attachment_count > 10 || message["role"] != "user" {
            return Err("模型附件无效".into());
        }
        let text = message["content"].as_str().ok_or("模型消息内容无效")?;
        let responses = config.protocol == Protocol::Responses;
        let mut parts =
            vec![json!({"type": if responses { "input_text" } else { "text" }, "text": text})];
        for attachment in attachments {
            let name = attachment["name"]
                .as_str()
                .filter(|name| !name.trim().is_empty() && name.chars().count() <= 255)
                .ok_or("模型附件名称无效")?;
            let mime = attachment["mime"]
                .as_str()
                .filter(|mime| is_attachment_mime(mime))
                .ok_or("模型附件类型不受支持")?;
            let image = is_attachment_image(mime);
            let cli_staged_attachment = config.kind != crate::assistant_cli::Kind::Api
                && config.cli_native_capabilities
                && config.execution_target.is_local()
                && !(config.kind == crate::assistant_cli::Kind::CodexCli && image);
            if (config.kind == crate::assistant_cli::Kind::ClaudeCli && !cli_staged_attachment)
                || (config.kind == crate::assistant_cli::Kind::CodexCli
                    && !image
                    && !cli_staged_attachment)
                || (!responses && !cli_staged_attachment && is_responses_only_attachment(mime))
            {
                return Err("当前模型连接无法接收此附件".into());
            }
            let data = attachment["data"]
                .as_str()
                .filter(|data| !data.is_empty())
                .ok_or("模型附件数据无效")?;
            encoded_bytes += data.len();
            decoded_bytes += STANDARD.decode(data).map_err(|_| "模型附件数据无效")?.len();
            if decoded_bytes > 4 * 1024 * 1024 {
                return Err("模型附件超过大小限制".into());
            }
            let url = format!("data:{mime};base64,{data}");
            parts.push(match (responses, image) {
                (true, false) => json!({"type": "input_file", "filename": name, "file_data": url}),
                (false, false) => {
                    json!({"type": "file", "file": {"filename": name, "file_data": url}})
                }
                (true, true) => json!({"type": "input_image", "image_url": url, "detail": "auto"}),
                (false, true) => json!({"type": "image_url", "image_url": {"url": url}}),
            });
        }
        message["content"] = Value::Array(parts);
    }
    if message_bytes - encoded_bytes > 1_000_000 {
        return Err("模型请求超过大小限制".into());
    }
    Ok(messages)
}

#[cfg(feature = "agent-harness")]
fn request_body(config: &Connection, request: Value) -> Result<Value, String> {
    let messages = request_messages(config, &request)?;
    let model = request
        .get("model")
        .and_then(Value::as_str)
        .filter(|model| valid_model_id(model))
        .ok_or("请为当前对话选择有效模型")?;
    let mut body = match config.protocol {
        Protocol::ChatCompletions => {
            let mut messages = messages;
            // Several compatible services accept only one leading system message.
            // Preserve every instruction in order, without promoting later messages
            // (or document/tool data) into the system role.
            let system_count = messages
                .iter()
                .take_while(|message| message["role"] == "system" && message["content"].is_string())
                .count();
            if system_count > 1 {
                let content = messages[..system_count]
                    .iter()
                    .map(|message| message["content"].as_str().unwrap())
                    .collect::<Vec<_>>()
                    .join("\n\n");
                messages[0]["content"] = json!(content);
                messages.drain(1..system_count);
            }
            for message in &mut messages {
                if let Some(message) = message.as_object_mut() {
                    message.remove("responseItems");
                }
            }
            json!({ "model": model, "messages": messages, "stream": true,
                "stream_options": { "include_usage": true }, "max_completion_tokens": config.max_output_tokens })
        }
        Protocol::Responses => {
            let mut instructions = Vec::new();
            let mut input = Vec::new();
            for message in &messages {
                let role = message
                    .get("role")
                    .and_then(Value::as_str)
                    .ok_or("模型消息角色无效")?;
                let content = message.get("content").and_then(Value::as_str);
                match role {
                    "system" => instructions.push(content.ok_or("模型指令无效")?),
                    "tool" => input.push(json!({"type": "function_call_output", "call_id": message.get("tool_call_id").and_then(Value::as_str).ok_or("工具回执标识无效")?, "output": content.ok_or("工具回执无效")?})),
                    "assistant" if message.get("responseItems").is_some() => {
                        let items = message["responseItems"].as_array().ok_or("模型续轮数据无效")?;
                        if items.iter().any(|item| !matches!(item.get("type").and_then(Value::as_str), Some("reasoning" | "message" | "function_call"))) {
                            return Err("模型续轮类型不受支持".into());
                        }
                        input.extend(items.clone());
                    }
                    "user" | "assistant" => {
                        if content.is_some() || (role == "user" && message["content"].is_array()) {
                            input.push(json!({"role": role, "content": message["content"]}));
                        }
                        if role == "assistant" {
                            if let Some(calls) = message.get("tool_calls") {
                                for call in calls.as_array().ok_or("模型工具调用无效")? {
                                    input.push(json!({"type": "function_call", "call_id": call.get("id").and_then(Value::as_str).ok_or("模型工具标识无效")?, "name": call.pointer("/function/name").and_then(Value::as_str).ok_or("模型工具名称无效")?, "arguments": call.pointer("/function/arguments").and_then(Value::as_str).ok_or("模型工具参数无效")?}));
                                }
                            }
                        }
                    }
                    _ => return Err("模型消息角色无效".into()),
                }
            }
            json!({"model": model, "instructions": instructions.join("\n\n"), "input": input,
                "stream": true, "store": false, "include": ["reasoning.encrypted_content"],
                "max_output_tokens": config.max_output_tokens})
        }
    };
    if let Some(tools) = request.get("tools") {
        let tools = tools.as_array().ok_or("模型工具无效")?;
        if !config.tools
            || tools.len() > 96
            || tools.iter().any(|tool| {
                let name = tool.pointer("/function/name").and_then(Value::as_str);
                !name.is_some_and(is_authorized_tool_name)
            })
        {
            return Err("模型工具未授权".into());
        }
        body["tools"] = Value::Array(match config.protocol {
            Protocol::ChatCompletions => tools.clone(),
            Protocol::Responses => tools
                .iter()
                .map(|tool| {
                    json!({"type": "function",
                "name": tool["function"]["name"], "description": tool["function"]["description"],
                "parameters": tool["function"]["parameters"], "strict": false})
                })
                .collect(),
        });
    }
    Ok(body)
}

#[cfg(feature = "agent-harness")]
fn is_authorized_tool_name(name: &str) -> bool {
    is_kernel_tool_name(name)
        || is_namespaced_tool_name(name)
        || matches!(
            name,
            "propose_edit"
                | "ask_user"
                | "propose_create"
                | "propose_delete"
                | "propose_rename"
                | "propose_move"
                | "search_documents"
                | "read_document"
                | "read_workspace_objects"
                | "read_reference_context"
                | "propose_event"
                | "propose_relation"
                | "propose_task_update"
                | "propose_assignment"
                | "propose_relation_change"
                | "query_tasks"
                | "edit_document"
                | "create_document"
                | "delete_document"
                | "rename_document"
                | "move_document"
                | "create_event"
                | "create_relation"
                | "update_task"
                | "update_assignment"
                | "change_relation"
                | "find"
                | "grep"
                | "read"
                | "edit"
                | "write"
                | "shell"
                | "read_skill"
                | "load_tools"
                | "goal_complete"
                | "web_fetch"
                | "memory_recall"
                | "memory_store"
                | "memory_trace"
                | "memory_forget"
                | "inspect_plugins"
                | "inspect_plugin_logs"
                | "open_plugin_view"
                | "ui_inspect"
                | "ui_query"
                | "ui_act"
                | "ui_visual_state"
                | "ui_capture"
                | "inspect_workbench_overlay"
                | "propose_workbench_overlay"
                | "forge_inspect_drafts"
                | "forge_upsert_draft"
                | "forge_trial_draft"
        )
}

#[cfg(feature = "agent-harness")]
fn is_kernel_tool_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix("kernel_") else {
        return false;
    };
    // The client dispatches only schemas declared by the conversation's approved harness.
    suffix.len() <= 56
        && suffix
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_lowercase)
        && suffix
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

#[cfg(feature = "agent-harness")]
fn is_namespaced_tool_name(name: &str) -> bool {
    if name.len() > 64 {
        return false;
    }
    let Some(rest) = name
        .strip_prefix("plugin__")
        .or_else(|| name.strip_prefix("mcp__"))
    else {
        return false;
    };
    let Some((owner, tool)) = rest.split_once("__") else {
        return false;
    };
    let valid_segment = |segment: &str| {
        !segment.is_empty()
            && segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    };
    valid_segment(owner) && valid_segment(tool)
}

#[cfg(test)]
#[cfg(feature = "agent-harness")]
fn provider_error(status: u16, bytes: &[u8]) -> String {
    api::ProviderError::parse(status, bytes).display()
}

#[cfg(feature = "agent-harness")]
fn requested_reasoning_effort(
    config: &Connection,
    request: &Value,
) -> Result<Option<crate::assistant_cli::ReasoningEffort>, String> {
    let Some(value) = request.get("reasoningEffort") else {
        return Ok(config.reasoning_effort);
    };
    if config.kind != crate::assistant_cli::Kind::CodexCli {
        return Err("当前连接不支持选择推理强度".into());
    }
    if value.as_str() == Some("cli-default") {
        return Ok(None);
    }
    serde_json::from_value(value.clone())
        .map(Some)
        .map_err(|_| "推理强度无效".into())
}

#[cfg(feature = "agent-harness")]
fn active_local_workspace_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager as _;
    let state = app.state::<crate::AppState>();
    let guard = state.session.lock().ok()?;
    match guard.as_ref() {
        Some(crate::ActiveSession::Local(session)) if session.root.is_dir() => {
            Some(session.root.clone())
        }
        _ => None,
    }
}

#[tauri::command]
#[cfg(feature = "agent-harness")]
pub async fn assistant_request(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, AssistantState>,
    connection_id: String,
    request_id: String,
    request: Value,
    on_chunk: Channel<Vec<u8>>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_request");
    valid_id(&request_id)?;
    let config = load_connection(&app, &connection_id)?;
    if config.config.kind != crate::assistant_cli::Kind::Api {
        let reasoning_effort = requested_reasoning_effort(&config.config, &request)?;
        let mut validation = config.config.clone();
        validation.protocol = Protocol::ChatCompletions;
        let body = request_body(&validation, request)?;
        let owner = format!("{}:{request_id}", window.label());
        let cancelled = state
            .requests
            .lock()
            .map_err(|_| "助手运行正忙")?
            .start_scoped(&owner, &check)?;
        let result = if !config.config.execution_target.is_local() {
            #[cfg(not(feature = "ssh"))]
            let result: Result<(), String> = Err("当前构建没有 SSH 远端执行能力".into());
            #[cfg(feature = "ssh")]
            let result =
                match resolve_remote_cli_transport(&app, &config.config.execution_target).await {
                    Ok(transport) => {
                        crate::ssh::remote_cli::run_remote_cli(
                            transport.as_ref(),
                            config.config.kind,
                            &config.config.cli_path,
                            config.config.cli_native_capabilities,
                            reasoning_effort,
                            body,
                            cancelled,
                            &on_chunk,
                        )
                        .await
                    }
                    Err(error) => Err(error),
                };
            result
        } else {
            let workspace_dir = if config.config.cli_native_capabilities {
                active_local_workspace_root(&app)
            } else {
                None
            };
            crate::assistant_cli::run(
                config.config.kind,
                &config.config.cli_path,
                config.config.cli_native_capabilities,
                workspace_dir.as_deref(),
                reasoning_effort,
                &assistant_dir(&app)?,
                body,
                cancelled,
                &on_chunk,
            )
            .await
        };
        state
            .requests
            .lock()
            .map_err(|_| "助手运行正忙")?
            .active
            .remove(&owner);
        result?;
        return on_chunk
            .send(Vec::new())
            .map_err(|_| "助手界面已关闭".into());
    }
    request_body(&config.config, request.clone())?;
    let profile_key = api::profile_key(&config, &request)?;
    let cached = state
        .profiles
        .lock()
        .map_err(|_| "助手运行正忙")?
        .get(&profile_key)
        .copied();
    let mut profile = api::Profile::for_request(&config.config, &request, cached);
    let client = http_client(Duration::from_secs(180))?;
    let owner = format!("{}:{request_id}", window.label());
    let mut cancelled = state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .start_scoped(&owner, &check)?;
    let result: Result<(), String> = tokio::time::timeout(Duration::from_secs(180), async {
        let mut response = api::open_stream(
            &client,
            &config,
            &request,
            &mut profile,
            &mut cancelled,
            |notice| {
                let data = format!(
                    "data: {}\n\n",
                    json!({"type": "tano.adaptation", "kind": notice})
                );
                on_chunk
                    .send(data.into_bytes())
                    .map_err(|_| "助手界面已关闭".to_owned())
            },
        )
        .await?;
        let mut size = 0;
        loop {
            let chunk = tokio::select! {
                _ = cancelled.changed() => return Err("已停止生成".into()),
                chunk = response.chunk() => chunk.map_err(|_| "模型响应中断或超时")?,
            };
            let Some(chunk) = chunk else {
                break;
            };
            size += chunk.len();
            if size > 4_000_000 {
                return Err("模型响应超过大小限制".into());
            }
            if !chunk.is_empty() {
                on_chunk
                    .send(chunk.to_vec())
                    .map_err(|_| "助手界面已关闭")?;
            }
        }
        Ok(())
    })
    .await
    .unwrap_or_else(|_| Err("模型连接失败或超时，请检查网络与服务地址".into()));
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .active
        .remove(&owner);
    result?;
    if config.config.auto_adapt {
        let mut profiles = state.profiles.lock().map_err(|_| "助手运行正忙")?;
        if profiles.len() >= 256 {
            profiles.clear();
        }
        profiles.insert(profile_key, profile);
    }
    // Ordered channel completion is separate from the command's IPC response.
    on_chunk
        .send(Vec::new())
        .map_err(|_| "助手界面已关闭".into())
}

#[tauri::command]
#[cfg(feature = "agent-harness")]
pub fn assistant_cancel(
    window: WebviewWindow,
    state: State<AssistantState>,
    request_id: String,
) -> Result<(), String> {
    valid_id(&request_id)?;
    let owner = format!("{}:{request_id}", window.label());
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .stop(owner)
}

#[cfg(feature = "agent-harness")]
fn session_directory(
    app: &tauri::AppHandle,
    workspace_id: &str,
    state: State<crate::AppState>,
) -> Result<PathBuf, String> {
    crate::with_workspace_session(workspace_id, state, |session| {
        let location = format!(
            "{}:{}:{}",
            session.id,
            session.root.to_string_lossy(),
            session.root_key
        );
        Ok(assistant_dir(app)?
            .join("sessions")
            .join(crate::storage::hash(location.as_bytes())))
    })
}

#[cfg(feature = "agent-harness")]
fn validate_session(session: &Value, workspace_id: &str) -> Result<String, String> {
    let id = session
        .get("id")
        .and_then(Value::as_str)
        .ok_or("助手会话标识无效")?;
    valid_id(id)?;
    if session.get("version").and_then(Value::as_u64) != Some(1)
        || session.get("workspaceId").and_then(Value::as_str) != Some(workspace_id)
        || session
            .get("messages")
            .and_then(Value::as_array)
            .is_none_or(|messages| messages.len() > 300)
        || serde_json::to_vec(session)
            .map_err(|_| "助手会话无效")?
            .len()
            > 8_000_000
    {
        return Err("助手会话身份或大小无效".into());
    }
    Ok(id.to_string())
}

#[cfg(feature = "agent-harness")]
fn external_root_key(key: &str) -> Result<String, String> {
    let parts: Vec<_> = key.split(':').collect();
    if parts.len() == 3 {
        let high = parts[1].parse::<u32>().map_err(|_| "工作区本机身份无效")?;
        let low = parts[2].parse::<u32>().map_err(|_| "工作区本机身份无效")?;
        Ok(format!(
            "{}:{}",
            parts[0],
            (u64::from(high) << 32) | u64::from(low)
        ))
    } else if parts.len() == 2 {
        Ok(key.to_owned())
    } else {
        Err("工作区本机身份不可用".into())
    }
}

#[tauri::command(async)]
#[cfg(feature = "agent-harness")]
pub fn assistant_external_sessions(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
) -> Result<Vec<Value>, String> {
    crate::with_workspace_session(&workspace_id, state, |session| {
        let path = crate::app_data(&app)?
            .join("agents")
            .join(format!("{workspace_id}.sqlite"));
        if !path.exists() {
            return Ok(Vec::new());
        }
        let db =
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|_| "无法读取外部提案")?;
        let exists: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_proposals')", [], |row| row.get(0)).map_err(|_| "无法读取外部提案")?;
        if !exists {
            return Ok(Vec::new());
        }
        let root = session
            .root
            .to_string_lossy()
            .trim_start_matches("\\\\?\\")
            .to_string();
        let mut statement = db.prepare("SELECT body FROM agent_proposals WHERE root=?1 COLLATE NOCASE AND root_key=?2 AND status='ready' ORDER BY rowid DESC LIMIT 200").map_err(|_| "无法读取外部提案")?;
        let rows = statement
            .query_map(
                rusqlite::params![root, external_root_key(&session.root_key)?],
                |row| row.get::<_, String>(0),
            )
            .map_err(|_| "无法读取外部提案")?;
        let mut values = Vec::new();
        for row in rows {
            let body = row.map_err(|_| "无法读取外部提案")?;
            if body.len() > 2_000_000 {
                return Err("外部提案超过大小限制".into());
            }
            let value: Value =
                serde_json::from_str(&body).map_err(|_| "外部提案格式损坏，原记录已保留")?;
            validate_session(&value, &workspace_id)?;
            values.push(value);
        }
        Ok(values)
    })
}

#[tauri::command(async)]
#[cfg(feature = "agent-harness")]
pub fn assistant_external_result(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
    id: String,
    expected_revision: u64,
) -> Result<(), String> {
    valid_id(&id)?;
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let directory = session_directory(&app, &workspace_id, state.clone())?;
    let value: Value = serde_json::from_slice(
        &std::fs::read(directory.join(format!("{id}.json"))).map_err(|_| "请先保存助手提案结果")?,
    )
    .map_err(|_| "助手结果记录损坏")?;
    if value.get("revision").and_then(Value::as_u64) != Some(expected_revision)
        || value.get("external").and_then(Value::as_bool) != Some(true)
    {
        return Err("助手结果记录已变化".into());
    }
    let proposal = value
        .pointer("/messages/0/proposals/0")
        .ok_or("助手提案结果缺失")?;
    if proposal.get("id").and_then(Value::as_str) != Some(id.as_str()) {
        return Err("外部提案身份无效".into());
    }
    let status = proposal
        .get("status")
        .and_then(Value::as_str)
        .ok_or("提案状态无效")?;
    if !matches!(
        status,
        "applied" | "rejected" | "unknown" | "ready" | "conflicted"
    ) {
        return Err("提案尚未处理完成".into());
    }
    crate::with_workspace_session(&workspace_id, state, |session| {
        let db = rusqlite::Connection::open(
            crate::app_data(&app)?
                .join("agents")
                .join(format!("{workspace_id}.sqlite")),
        )
        .map_err(|_| "无法记录外部提案结果")?;
        db.busy_timeout(Duration::from_secs(3))
            .map_err(|_| "外部提案记录正忙")?;
        let root = session
            .root
            .to_string_lossy()
            .trim_start_matches("\\\\?\\")
            .to_string();
        let changed = db.execute("UPDATE agent_proposals SET status=?1,body=?5 WHERE id=?2 AND root=?3 COLLATE NOCASE AND root_key=?4", rusqlite::params![status, id, root, external_root_key(&session.root_key)?, value.to_string()]).map_err(|_| "无法记录外部提案结果")?;
        if changed != 1 {
            return Err("外部提案已移除或工作区本机身份已变化".into());
        }
        Ok(())
    })
}

#[tauri::command(async)]
#[cfg(feature = "agent-harness")]
pub fn assistant_sessions_load(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
) -> Result<Vec<Value>, String> {
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let directory = session_directory(&app, &workspace_id, state)?;
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let mut sessions = Vec::new();
    for entry in std::fs::read_dir(directory).map_err(|_| "无法读取助手会话")? {
        let entry = entry.map_err(|_| "无法读取助手会话")?;
        if entry.path().extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        if entry
            .file_type()
            .map_err(|_| "无法读取助手会话")?
            .is_symlink()
            || entry.metadata().map_err(|_| "无法读取助手会话")?.len() > 8_000_000
        {
            return Err("助手会话文件无效，原记录已保留".into());
        }
        let value: Value =
            serde_json::from_slice(&std::fs::read(entry.path()).map_err(|_| "无法读取助手会话")?)
                .map_err(|_| "助手会话记录损坏，原记录已保留")?;
        validate_session(&value, &workspace_id)?;
        sessions.push(value);
        if sessions.len() > 200 {
            return Err("助手会话超过 200 条，请清理旧会话".into());
        }
    }
    Ok(sessions)
}

#[tauri::command(async)]
#[cfg(feature = "agent-harness")]
pub fn assistant_session_save(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    mut session: Value,
) -> Result<u64, String> {
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let workspace_id = session
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or("工作区身份无效")?
        .to_string();
    let id = validate_session(&session, &workspace_id)?;
    let directory = session_directory(&app, &workspace_id, state)?;
    let path = directory.join(format!("{id}.json"));
    let expected = session
        .get("revision")
        .and_then(Value::as_u64)
        .ok_or("助手会话版本无效")?;
    let current = if path.exists() {
        let old: Value =
            serde_json::from_slice(&std::fs::read(&path).map_err(|_| "无法读取助手会话")?)
                .map_err(|_| "助手会话记录损坏，原记录已保留")?;
        if validate_session(&old, &workspace_id)? != id {
            return Err("助手会话身份损坏，原记录已保留".into());
        }
        old.get("revision")
            .and_then(Value::as_u64)
            .ok_or("助手会话版本损坏")?
    } else {
        if directory.exists()
            && std::fs::read_dir(&directory)
                .map_err(|_| "无法读取助手会话")?
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry
                        .path()
                        .extension()
                        .is_some_and(|extension| extension == "json")
                })
                .count()
                >= 200
        {
            return Err("助手会话已达到 200 条，请先删除旧会话".into());
        }
        0
    };
    if expected != current {
        return Err("助手会话已在其他窗口更新，请重新打开；当前记录已保留".into());
    }
    session["revision"] = json!(current + 1);
    atomic_json(&path, &session)?;
    Ok(current + 1)
}

#[tauri::command(async)]
#[cfg(feature = "agent-harness")]
pub fn assistant_session_delete(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
    id: String,
    expected_revision: u64,
) -> Result<(), String> {
    valid_id(&id)?;
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let path = session_directory(&app, &workspace_id, state)?.join(format!("{id}.json"));
    if path.exists() {
        let value: Value =
            serde_json::from_slice(&std::fs::read(&path).map_err(|_| "无法读取助手会话")?)
                .map_err(|_| "助手会话记录损坏，原记录已保留")?;
        if validate_session(&value, &workspace_id)? != id {
            return Err("助手会话身份损坏，原记录已保留".into());
        }
        if value.get("revision").and_then(Value::as_u64) != Some(expected_revision) {
            return Err("助手会话已在其他窗口更新，请重新打开后删除".into());
        }
        std::fs::remove_file(path).map_err(|_| "无法删除助手会话")?;
    }
    Ok(())
}

#[cfg(all(test, feature = "agent-harness", feature = "models-extensions"))]
mod tests {
    use super::*;

    fn diagnostic_connection() -> (StoredConnection, String) {
        let directory = std::env::var("TANO_ASSISTANT_DIAGNOSTIC_DATA")
            .expect("explicit assistant data directory required");
        let connection_id = std::env::var("TANO_ASSISTANT_DIAGNOSTIC_CONNECTION")
            .expect("explicit connection ID required");
        let model =
            std::env::var("TANO_ASSISTANT_DIAGNOSTIC_MODEL").expect("explicit model required");
        let config = read_connections(Path::new(&directory))
            .unwrap()
            .into_iter()
            .find(|entry| entry.config.id == connection_id)
            .expect("selected connection not found");
        (config, model)
    }

    #[tokio::test]
    #[ignore = "opt-in authenticated tool round trip; synthetic data, no workspace writes"]
    async fn configured_provider_tool_round_trip() {
        let (config, model) = diagnostic_connection();
        let mut request = json!({"model":model, "messages":[
            {"role":"system", "content":"You are the Tano workspace assistant."},
            {"role":"system", "content":"Use the read_document tool before answering any question about a document."},
            {"role":"system", "content":"After the tool receipt, reply with exactly the document content and no other words. Do not repeat tool calls."},
            {"role":"user", "content":"Read document fixture and reply with its content."}
        ], "tools":[{"type":"function", "function":{"name":"read_document", "description":"Read the requested document", "parameters":{"type":"object", "properties":{"fileId":{"type":"string"}}, "required":["fileId"], "additionalProperties":false}}}]});
        let client = http_client(Duration::from_secs(120)).unwrap();
        let mut profile = api::Profile::for_request(&config.config, &request, None);
        let (_sender, mut cancelled) = watch::channel(false);
        for round in 0..2 {
            let response = api::open_stream(
                &client,
                &config,
                &request,
                &mut profile,
                &mut cancelled,
                |kind| {
                    println!("Provider adaptation: {kind}");
                    Ok(())
                },
            )
            .await
            .unwrap();
            let bytes = response.bytes().await.unwrap();
            assert!(bytes.len() <= 4_000_000);
            let text = std::str::from_utf8(&bytes).unwrap();
            let mut content = String::new();
            let mut calls = std::collections::BTreeMap::<u64, Value>::new();
            let mut done = false;
            let mut finish = String::new();
            for data in text
                .lines()
                .filter_map(|line| line.strip_prefix("data:").map(str::trim))
            {
                if data == "[DONE]" {
                    done = true;
                    continue;
                }
                let frame: Value = serde_json::from_str(data).unwrap();
                assert!(
                    frame.get("error").is_none(),
                    "provider returned a stream error"
                );
                let choice = &frame["choices"][0];
                if let Some(reason) = choice["finish_reason"].as_str() {
                    finish = reason.into();
                }
                if let Some(delta) = choice["delta"]["content"].as_str() {
                    content.push_str(delta);
                }
                for delta in choice["delta"]["tool_calls"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    let call = calls.entry(delta["index"].as_u64().unwrap()).or_insert_with(|| json!({"id":"", "type":"function", "function":{"name":"", "arguments":""}}));
                    for path in ["/id", "/function/name", "/function/arguments"] {
                        if let Some(part) = delta.pointer(path).and_then(Value::as_str) {
                            let value = call.pointer_mut(path).unwrap();
                            *value = json!(format!("{}{part}", value.as_str().unwrap()));
                        }
                    }
                }
            }
            assert!(done, "provider stream did not complete");
            if round == 0 {
                assert_eq!(finish, "tool_calls");
                assert_eq!(calls.len(), 1);
                let call = calls.into_values().next().unwrap();
                assert_eq!(call["function"]["name"], "read_document");
                assert_eq!(
                    serde_json::from_str::<Value>(call["function"]["arguments"].as_str().unwrap())
                        .unwrap(),
                    json!({"fileId":"fixture"})
                );
                let messages = request["messages"].as_array_mut().unwrap();
                messages.push(
                    json!({"role":"assistant", "content":content, "tool_calls":[call.clone()]}),
                );
                messages.push(
                    json!({"role":"tool", "tool_call_id":call["id"], "content":"TANO_API_OK"}),
                );
            } else {
                assert_eq!(finish, "stop");
                assert!(calls.is_empty());
                assert!(
                    content.contains("TANO_API_OK"),
                    "provider did not use the synthetic receipt"
                );
            }
            println!("Provider round {} completed", round + 1);
        }
    }

    #[tokio::test]
    #[ignore = "opt-in authenticated provider diagnostic; sends only a synthetic prompt"]
    async fn configured_provider_diagnostic() {
        let (mut config, model) = diagnostic_connection();
        if let Ok(protocol) = std::env::var("TANO_ASSISTANT_DIAGNOSTIC_PROTOCOL") {
            config.config.protocol = serde_json::from_value(json!(protocol)).unwrap();
        }
        let mut request = json!({"model": model, "messages": [
            {"role": "system", "content": "You are the Tano workspace assistant."},
            {"role": "system", "content": "Use only supplied reference snapshots."},
            {"role": "system", "content": "Propose edits for user review; never write directly."},
            {"role": "user", "content": "Reply only OK. This is a connection diagnostic."}
        ]});
        if std::env::var_os("TANO_ASSISTANT_DIAGNOSTIC_TOOLS").is_some() {
            request["tools"] = json!([{"type": "function", "function": {"name": "read_document", "description": "Read a reference document", "parameters": {"type": "object", "properties": {"fileId": {"type": "string"}}, "required": ["fileId"]}}}]);
        }
        let body = request_body(&config.config, request).unwrap();
        let response = authenticate(
            http_client(Duration::from_secs(30))
                .unwrap()
                .post(generation_endpoint(&config.config).unwrap())
                .json(&body),
            &config,
        )
        .unwrap()
        .send()
        .await
        .expect("provider request failed");
        println!("Provider diagnostic HTTP {}", response.status().as_u16());
        if response.status().is_success() {
            return;
        }
        let bytes = response.bytes().await.unwrap();
        assert!(bytes.len() <= 32_768, "diagnostic error body too large");
        let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
            println!("Provider returned a non-JSON error body");
            return;
        };
        let secret = config
            .credential
            .as_ref()
            .map(|id| credential(id).unwrap().get_password().unwrap())
            .unwrap_or_default();
        for field in ["type", "code", "param", "message"] {
            if let Some(text) = value
                .get("error")
                .unwrap_or(&value)
                .get(field)
                .and_then(Value::as_str)
            {
                let text = if secret.is_empty() {
                    text.to_owned()
                } else {
                    text.replace(&secret, "[redacted]")
                };
                println!(
                    "{field}: {}",
                    text.chars()
                        .filter(|character| !character.is_control())
                        .take(400)
                        .collect::<String>()
                );
            }
        }
    }
    #[test]
    fn external_root_keys_match_node_file_identity() {
        assert_eq!(external_root_key("100:1:5").unwrap(), "100:4294967301");
        assert_eq!(external_root_key("100:1000").unwrap(), "100:1000");
        assert!(external_root_key("").is_err());
    }
    #[test]
    fn cancellation_before_registration_and_between_windows() {
        let mut requests = Requests::default();
        requests.stop("main:one".into()).unwrap();
        assert!(requests.start("main:one").is_err());
        let receiver = requests.start("other:one").unwrap();
        assert!(!*receiver.borrow());
        requests.stop("other:one".into()).unwrap();
        assert!(*receiver.borrow());
        assert!(requests.start("other:one").is_err());
        let main = requests.start("main:two").unwrap();
        let other = requests.start("other:two").unwrap();
        requests.stop_window("main");
        assert!(*main.borrow());
        assert!(!*other.borrow());
    }
    #[test]
    fn rejects_leaking_or_insecure_endpoints() {
        for url in [
            "http://example.com/v1",
            "https://user:secret@example.com",
            "https://example.com?key=secret",
            "file:///notes",
            "https://example.com/#token",
        ] {
            assert!(endpoint(url).is_err(), "{url}");
        }
        assert_eq!(
            endpoint("https://example.com/v1/").unwrap().as_str(),
            "https://example.com/v1/chat/completions"
        );
        assert!(endpoint("http://127.0.0.1:1234/v1").is_ok());
    }
    #[test]
    fn connection_icon_round_trip_and_legacy_compatibility() {
        let mut value = json!({"id": uuid::Uuid::new_v4().to_string(), "name": "test", "endpoint": "https://example.com/v1", "tools": false, "maxOutputTokens": 2048});
        let legacy: Connection = serde_json::from_value(value.clone()).unwrap();
        assert!(legacy.icon.is_none());
        value["icon"] = json!("siliconcloud");
        let config: Connection = serde_json::from_value(value.clone()).unwrap();
        assert!(validate_connection(&config).is_ok());
        assert_eq!(
            serde_json::to_value(config).unwrap()["icon"],
            "siliconcloud"
        );
        value["icon"] = json!("<svg onload=alert(1)>");
        assert!(validate_connection(&serde_json::from_value(value).unwrap()).is_err());
    }
    #[test]
    fn builds_only_authorized_requests_and_scopes_session_identity() {
        let connection = Connection {
            id: uuid::Uuid::new_v4().to_string(),
            name: "test".into(),
            kind: crate::assistant_cli::Kind::Api,
            cli_path: String::new(),
            cli_native_capabilities: false,
            execution_target: ExecutionTarget::Local,
            icon: None,
            quota: None,
            reasoning_effort: None,
            endpoint: "https://example.com/v1".into(),
            protocol: Protocol::ChatCompletions,
            auto_adapt: true,
            _legacy_model: Some("old-default".into()),
            tools: false,
            max_output_tokens: 2048,
            has_key: false,
        };
        assert!(request_body(&connection, json!({"model": "test", "messages": [{"role": "user", "content": "hello"}], "tools": [{"function": {"name": "execute_shell"}}]})).is_err());
        assert!(request_body(
            &connection,
            json!({"messages": [{"role": "user", "content": "hello"}]})
        )
        .is_err());
        let body = request_body(
            &connection,
            json!({"model": "test", "messages": [{"role": "user", "content": "hello"}]}),
        )
        .unwrap();
        assert_eq!(body["model"], "test");
        let session = json!({"version": 1, "id": uuid::Uuid::new_v4().to_string(), "workspaceId": "one", "messages": []});
        assert!(validate_session(&session, "two").is_err());
        assert!(validate_session(&session, "one").is_ok());
        let reference_request = json!({"model": "test", "messages": [{"role": "user", "content": "context"}],
            "tools": [{"type": "function", "function": {"name": "read_reference_context", "parameters": {"type": "object"}}}]});
        assert!(request_body(&connection, reference_request.clone()).is_err());
        let mut enabled = connection;
        enabled.tools = true;
        for protocol in [Protocol::ChatCompletions, Protocol::Responses] {
            enabled.protocol = protocol;
            let body = request_body(&enabled, reference_request.clone()).unwrap();
            let name = if matches!(enabled.protocol, Protocol::Responses) {
                &body["tools"][0]["name"]
            } else {
                &body["tools"][0]["function"]["name"]
            };
            assert_eq!(name, "read_reference_context");
        }
    }
    #[test]
    fn only_accepts_bounded_names_in_the_kernel_namespace() {
        for name in ["kernel_", "kernel_1", "kernel_TOOL", "kernel_a.b", "shell"] {
            assert!(!is_kernel_tool_name(name));
        }
        assert!(is_kernel_tool_name("kernel_diff_module"));
        assert!(!is_kernel_tool_name(&format!("kernel_{}", "a".repeat(57))));
    }

    #[test]
    fn kernel_tools_follow_the_connection_tool_permission() {
        let names = [
            "find",
            "grep",
            "read",
            "edit",
            "write",
            "read_skill",
            "load_tools",
            "kernel_inspect",
            "kernel_read_module_source",
            "kernel_stage",
            "kernel_install",
            "kernel_rollback",
            "kernel_exit_takeover",
            "kernel_diff_module",
        ];
        let tools: Vec<_> = names
            .iter()
            .map(|name| json!({"type": "function", "function": {"name": name, "parameters": {"type": "object"}}}))
            .collect();
        let request = json!({
            "model": "test",
            "messages": [{"role": "user", "content": "Open a board"}],
            "tools": tools
        });
        let mut connection: Connection = serde_json::from_value(json!({
            "id": "kernel-smoke", "name": "Kernel", "endpoint": "http://127.0.0.1:43847/v1",
            "tools": false, "maxOutputTokens": 2048
        }))
        .unwrap();
        assert!(request_body(&connection, request.clone()).is_err());

        connection.tools = true;
        for protocol in [Protocol::ChatCompletions, Protocol::Responses] {
            connection.protocol = protocol;
            let body = request_body(&connection, request.clone()).unwrap();
            for (index, name) in names.iter().enumerate() {
                let tool = &body["tools"][index];
                let wire_name = match protocol {
                    Protocol::ChatCompletions => &tool["function"]["name"],
                    Protocol::Responses => &tool["name"],
                };
                assert_eq!(wire_name, *name);
            }
        }

        let mut unknown = request;
        unknown["tools"][0]["function"]["name"] = json!("unrecognized_tool");
        assert!(request_body(&connection, unknown.clone()).is_err());
        unknown["tools"][0]["function"]["name"] = json!("kernel_invalid-name");
        assert!(request_body(&connection, unknown).is_err());
    }

    #[test]
    fn desktop_coding_deferred_and_namespaced_tools_are_authorized() {
        let names = [
            "find",
            "grep",
            "read",
            "edit",
            "write",
            "shell",
            "load_tools",
            "read_skill",
            "goal_complete",
            "web_fetch",
            "memory_recall",
            "memory_store",
            "memory_trace",
            "memory_forget",
            "inspect_plugins",
            "inspect_plugin_logs",
            "open_plugin_view",
            "ui_inspect",
            "ui_query",
            "ui_act",
            "ui_visual_state",
            "ui_capture",
            "inspect_workbench_overlay",
            "propose_workbench_overlay",
            "forge_inspect_drafts",
            "forge_upsert_draft",
            "forge_trial_draft",
            "plugin__github__list_issues",
            "mcp__filesystem__read_file",
        ];
        let tools: Vec<_> = names
            .iter()
            .map(|name| json!({"type": "function", "function": {"name": name, "parameters": {"type": "object"}}}))
            .collect();
        let request = json!({
            "model": "test",
            "messages": [{"role": "user", "content": "Check workspace"}],
            "tools": tools
        });
        let mut connection: Connection = serde_json::from_value(json!({
            "id": "desktop-tools", "name": "Desktop", "endpoint": "http://127.0.0.1:43847/v1",
            "tools": false, "maxOutputTokens": 2048
        }))
        .unwrap();
        assert!(request_body(&connection, request.clone()).is_err());

        connection.tools = true;
        let body = request_body(&connection, request.clone()).unwrap();
        assert_eq!(body["tools"].as_array().unwrap().len(), names.len());

        for bad in [
            "plugin__",
            "plugin__github",
            "plugin____tool",
            "plugin__github__",
            "plugin__github__bad.name",
            "mcp__server__bad name",
            &format!("plugin__a__{}", "x".repeat(60)),
        ] {
            let mut invalid = request.clone();
            invalid["tools"][0]["function"]["name"] = json!(bad);
            assert!(
                request_body(&connection, invalid).is_err(),
                "expected {bad} to be rejected"
            );
        }
    }
    #[test]
    fn reasoning_override_round_trips_without_changing_legacy_connections() {
        let legacy = json!({"id":"connection-test","name":"Codex","kind":"codex-cli","endpoint":"","tools":false,"maxOutputTokens":4096});
        let connection: Connection = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(connection.reasoning_effort, None);
        assert!(serde_json::to_value(connection)
            .unwrap()
            .get("reasoningEffort")
            .is_none());
        let mut configured = legacy;
        configured["reasoningEffort"] = json!("low");
        configured["cliNativeCapabilities"] = json!(true);
        let connection: Connection = serde_json::from_value(configured.clone()).unwrap();
        assert!(connection.cli_native_capabilities);
        assert_eq!(
            serde_json::to_value(connection).unwrap()["cliNativeCapabilities"],
            true
        );
        configured["reasoningEffort"] = json!("unsupported");
        assert!(serde_json::from_value::<Connection>(configured).is_err());
    }

    #[test]
    fn conversation_reasoning_takes_precedence_and_can_explicitly_inherit_cli() {
        use crate::assistant_cli::{Kind, ReasoningEffort};
        let mut config: Connection = serde_json::from_value(json!({"id":"connection-test","name":"Codex","kind":"codex-cli","endpoint":"","tools":false,"maxOutputTokens":4096,"reasoningEffort":"high"})).unwrap();
        assert_eq!(
            requested_reasoning_effort(&config, &json!({})).unwrap(),
            Some(ReasoningEffort::High)
        );
        assert_eq!(
            requested_reasoning_effort(&config, &json!({"reasoningEffort":"low"})).unwrap(),
            Some(ReasoningEffort::Low)
        );
        assert_eq!(
            requested_reasoning_effort(&config, &json!({"reasoningEffort":"cli-default"})).unwrap(),
            None
        );
        for value in [json!("invalid"), json!(null), json!({}), json!(1)] {
            assert!(
                requested_reasoning_effort(&config, &json!({"reasoningEffort":value})).is_err()
            );
        }
        config.kind = Kind::ClaudeCli;
        assert!(requested_reasoning_effort(&config, &json!({"reasoningEffort":"low"})).is_err());
    }

    #[test]
    fn atomic_data_replacement_and_corrupt_connections_are_preserved() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("connections.json");
        atomic_json(&path, &Vec::<StoredConnection>::new()).unwrap();
        assert!(read_connections(temp.path()).unwrap().is_empty());
        let stored = StoredConnection {
            quota_credential: None,
            config: Connection {
                id: uuid::Uuid::new_v4().to_string(),
                name: "fixture".into(),
                kind: crate::assistant_cli::Kind::Api,
                cli_path: String::new(),
                cli_native_capabilities: false,
                execution_target: ExecutionTarget::Local,
                icon: None,
                quota: None,
                reasoning_effort: None,
                endpoint: "http://127.0.0.1:1441/v1".into(),
                protocol: Protocol::ChatCompletions,
                auto_adapt: true,
                _legacy_model: None,
                tools: true,
                max_output_tokens: 4096,
                has_key: false,
            },
            credential: None,
        };
        atomic_json(&path, &vec![stored.clone()]).unwrap();
        let loaded = read_connections(temp.path()).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].config.id, stored.config.id);
        assert!(!loaded[0].config.has_key);
        std::fs::write(&path, b"corrupt").unwrap();
        assert!(read_connections(temp.path()).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"corrupt");
    }
    #[test]
    fn legacy_models_are_read_but_not_saved_as_connection_settings() {
        let value = json!({"id": uuid::Uuid::new_v4().to_string(), "name": "legacy", "endpoint": "https://example.com/v1", "model": "legacy-model", "tools": true, "maxOutputTokens": 2048});
        let connection: Connection = serde_json::from_value(value).unwrap();
        validate_connection(&connection).unwrap();
        assert_eq!(connection._legacy_model.as_deref(), Some("legacy-model"));
        let serialized = serde_json::to_value(connection).unwrap();
        assert!(serialized.get("model").is_none());
        let restored: Connection = serde_json::from_value(serialized).unwrap();
        assert!(restored._legacy_model.is_none());
        assert!(matches!(restored.protocol, Protocol::ChatCompletions));
    }
    #[test]
    fn authorizes_task_follow_up_tools_for_both_api_protocols() {
        let names = [
            "ask_user",
            "propose_edit",
            "propose_create",
            "propose_delete",
            "propose_rename",
            "propose_move",
            "search_documents",
            "read_document",
            "read_workspace_objects",
            "read_reference_context",
            "propose_event",
            "propose_relation",
            "propose_task_update",
            "propose_assignment",
            "propose_relation_change",
            "query_tasks",
            "edit_document",
            "create_document",
            "delete_document",
            "rename_document",
            "move_document",
            "create_event",
            "create_relation",
            "update_task",
            "update_assignment",
            "change_relation",
        ];
        for protocol in ["responses", "chat-completions"] {
            let config: Connection =
                serde_json::from_value(json!({"id": uuid::Uuid::new_v4().to_string(),
                "name": "test", "endpoint": "https://example.com/v1", "protocol": protocol,
                "tools": true, "maxOutputTokens": 2048}))
                .unwrap();
            let tools: Vec<Value> = names
                .iter()
                .map(|name| {
                    json!({"type": "function", "function": {
                "name": name, "description": "review", "parameters": {"type": "object"}}})
                })
                .collect();
            let request = json!({"model": "test", "messages": [{"role": "user", "content": "follow up"}], "tools": tools});
            assert_eq!(
                request_body(&config, request.clone()).unwrap()["tools"]
                    .as_array()
                    .unwrap()
                    .len(),
                26
            );
            let mut forbidden = request;
            forbidden["tools"][10]["function"]["name"] = json!("execute_shell");
            assert!(request_body(&config, forbidden).is_err());
        }
        assert_eq!(assistant_protocol_version(), 15);
    }
    #[test]
    fn sends_clipboard_media_in_each_provider_protocol() {
        let mut config: Connection = serde_json::from_value(json!({
            "id":"1735eb4e-b089-42e4-b1e2-1d92d4992063", "name":"fixture",
            "endpoint":"https://example.com/v1", "protocol":"chat-completions",
            "tools":true, "maxOutputTokens":4096
        }))
        .unwrap();
        let request = json!({"model":"test","messages":[{"role":"user","content":"Review these",
            "attachments":[{"name":"image.png","mime":"image/png","data":"UE5H"},
                {"name":"report.pdf","mime":"application/pdf","data":"JVBERi0="}]}]});
        let chat = request_body(&config, request.clone()).unwrap();
        assert_eq!(
            chat["messages"][0]["content"],
            json!([
                {"type":"text","text":"Review these"},
                {"type":"image_url","image_url":{"url":"data:image/png;base64,UE5H"}},
                {"type":"file","file":{"filename":"report.pdf","file_data":"data:application/pdf;base64,JVBERi0="}}
            ])
        );
        assert!(chat["messages"][0].get("attachments").is_none());
        config.protocol = Protocol::Responses;
        let responses = request_body(&config, request.clone()).unwrap();
        assert_eq!(
            responses["input"][0]["content"],
            json!([
                {"type":"input_text","text":"Review these"},
                {"type":"input_image","image_url":"data:image/png;base64,UE5H","detail":"auto"},
                {"type":"input_file","filename":"report.pdf","file_data":"data:application/pdf;base64,JVBERi0="}
            ])
        );
        let mut invalid = request;
        invalid["messages"][0]["attachments"][0]["data"] = json!("https://example.org/image.png");
        assert!(request_body(&config, invalid).is_err());

        let xls_request = json!({"model":"gpt-5.4","messages":[{"role":"user","content":"Read this",
            "attachments":[{"name":"05-Excel旧版-双工作表和分页.xls","mime":"application/vnd.ms-excel","data":"0M8R4Q=="}]}]});
        let mut codex: Connection = serde_json::from_value(json!({
            "id":"1735eb4e-b089-42e4-b1e2-1d92d4992064", "name":"codex", "kind":"codex-cli",
            "endpoint":"", "tools":true, "maxOutputTokens":4096
        }))
        .unwrap();
        assert!(request_body(&codex, xls_request.clone()).is_err());
        codex.cli_native_capabilities = true;
        let staged = request_body(&codex, xls_request.clone()).unwrap();
        assert_eq!(
            staged["messages"][0]["content"][1]["file"]["filename"],
            "05-Excel旧版-双工作表和分页.xls"
        );
        codex.execution_target = ExecutionTarget::RemoteHost {
            host_id: "remote-1".into(),
        };
        assert!(request_body(&codex, xls_request).is_err());
    }

    #[test]
    fn chat_combines_only_leading_system_messages_and_preserves_tool_receipts() {
        let config: Connection = serde_json::from_value(json!({
            "id":"1735eb4e-b089-42e4-b1e2-1d92d4992063", "name":"fixture",
            "endpoint":"https://example.com/v1", "protocol":"chat-completions",
            "tools":true, "maxOutputTokens":4096
        }))
        .unwrap();
        let request = json!({"model":"chosen-model", "messages":[
            {"role":"system", "content":"workspace instructions"},
            {"role":"system", "content":"current time"},
            {"role":"system", "content":"workspace rules"},
            {"role":"user", "content":"document data"},
            {"role":"assistant", "content":null, "tool_calls":[{"id":"call-one", "type":"function", "function":{"name":"read_document", "arguments":"{}"}}]},
            {"role":"tool", "tool_call_id":"call-one", "content":"receipt"},
            {"role":"system", "content":"later instruction"}
        ]});
        let original = request.clone();
        let body = request_body(&config, request.clone()).unwrap();
        assert_eq!(
            body["messages"][0],
            json!({"role":"system", "content":"workspace instructions\n\ncurrent time\n\nworkspace rules"})
        );
        assert_eq!(
            &body["messages"].as_array().unwrap()[1..],
            &original["messages"].as_array().unwrap()[3..]
        );
        assert_eq!(body["model"], original["model"]);
        assert_eq!(body["max_completion_tokens"], 4096);
        assert_eq!(request, original);
        let mut responses = config.clone();
        responses.protocol = Protocol::Responses;
        let response_body = request_body(&responses, original).unwrap();
        assert_eq!(
            response_body["instructions"],
            "workspace instructions\n\ncurrent time\n\nworkspace rules\n\nlater instruction"
        );
    }

    #[test]
    fn responses_requests_preserve_reasoning_and_use_flat_tools() {
        let config: Connection = serde_json::from_value(json!({"id": uuid::Uuid::new_v4().to_string(), "name": "test", "endpoint": "https://example.com/v1", "protocol": "responses", "tools": true, "maxOutputTokens": 2048})).unwrap();
        let items = json!([
            {"type": "reasoning", "encrypted_content": "opaque", "summary": []},
            {"type": "function_call", "call_id": "call_one", "name": "propose_create", "arguments": "{}"}
        ]);
        let body = request_body(&config, json!({"model": "chosen-model", "messages": [
            {"role": "system", "content": "first"}, {"role": "system", "content": "second"},
            {"role": "user", "content": "hello"},
            {"role": "assistant", "content": null, "responseItems": items},
            {"role": "tool", "tool_call_id": "call_one", "content": "{\"written\":false}"}
        ], "tools": [{"type": "function", "function": {"name": "propose_create", "description": "propose", "parameters": {"type": "object"}}}]})).unwrap();
        assert_eq!(
            generation_endpoint(&config).unwrap().as_str(),
            "https://example.com/v1/responses"
        );
        assert_eq!(body["model"], "chosen-model");
        assert_eq!(body["instructions"], "first\n\nsecond");
        assert_eq!(body["input"][1], items[0]);
        assert_eq!(body["input"][2], items[1]);
        assert_eq!(body["input"][3]["type"], "function_call_output");
        assert_eq!(body["input"][3]["call_id"], "call_one");
        assert_eq!(body["tools"][0]["name"], "propose_create");
        assert_eq!(body["tools"][0]["strict"], false);
        assert_eq!(body["store"], false);
        assert_eq!(body["include"], json!(["reasoning.encrypted_content"]));
        assert_eq!(body["max_output_tokens"], 2048);
        assert!(body.get("messages").is_none());
        assert!(body.get("max_completion_tokens").is_none());
        assert!(request_body(&config, json!({"model": "test", "messages": [{"role": "assistant", "responseItems": [{"type": "computer_call"}]}]})).is_err());
    }
    #[test]
    fn provider_errors_explain_known_causes_without_echoing_untrusted_text() {
        let bytes =
            br#"{"error":{"code":"protocol_not_supported","message":"secret and untrusted text"}}"#;
        let error = provider_error(400, bytes);
        assert!(error.contains("切换 Responses"));
        assert!(!error.contains("secret"));
        assert!(provider_error(400, b"<html>secret</html>").contains("HTTP 400"));
        assert!(!provider_error(400, b"<html>secret</html>").contains("secret"));
        assert!(provider_error(401, b"{}").contains("API 密钥"));
        assert!(provider_error(
            403,
            br#"{"error":{"code":"api_error","message":"Please use the standard Codex client"}}"#
        )
        .contains("标准 Codex 客户端"));
    }
    #[test]
    fn catalog_adapters_cannot_override_standard_ids_or_select_private_fields() {
        let formats = [CatalogFormat::Model, CatalogFormat::Id, CatalogFormat::Name];
        let other = json!({"models":[{"model":"b","name":"other"},{"name":"a"},{"id":"a"}]});
        assert!(parse_catalog(other.clone(), &[]).is_err());
        assert_eq!(parse_catalog(other, &formats).unwrap(), vec!["a", "b"]);
        assert!(serde_json::from_str::<CatalogFormat>(r#""token""#).is_err());
        assert!(parse_catalog(json!({"models":[{"name":"a\nb"}]}), &formats).is_err());
        assert!(parse_catalog(json!({"data": null, "models":[{"id":"b"}]}), &formats).is_err());
        assert!(parse_catalog(json!({"models": vec![json!({"id": "a"});1001]}), &formats).is_err());
        assert_eq!(
            parse_catalog(json!({"data":[{"id":"a"}],"models":[{"id":"b"}]}), &formats).unwrap(),
            vec!["a"]
        );
    }
    #[test]
    fn lists_unique_valid_models_and_builds_safe_discovery_endpoints() {
        assert_eq!(
            parse_models(json!({"data": [{"id": "b"}, {"id": "a"}, {"id": "b"}]})).unwrap(),
            vec!["a", "b"]
        );
        assert!(parse_models(json!({"data": []})).unwrap().is_empty());
        for value in [
            json!({}),
            json!({"data": ["a"]}),
            json!({"data": [{"id": ""}]}),
            json!({"data": [{"id": "a\nb"}]}),
        ] {
            assert!(parse_models(value).is_err());
        }
        assert!(parse_models(json!({"data": vec![json!({"id": "a"}); 1001]})).is_err());
        assert!(!valid_model_id(&"a".repeat(201)));
        assert!(!valid_model_id(" spaced "));
        assert_eq!(
            service_endpoint("https://example.com/v1/", "models")
                .unwrap()
                .as_str(),
            "https://example.com/v1/models"
        );
        assert!(service_endpoint("http://example.com/v1", "models").is_err());
    }

    #[test]
    fn builds_transcription_multipart_and_parses_response() {
        let body = build_transcription_multipart(
            "test-boundary",
            b"AUDIO",
            "audio/webm",
            "voice.webm",
            "whisper-1",
            Some("zh"),
        );
        let text = String::from_utf8(body).unwrap();
        assert!(text.contains("--test-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"voice.webm\"\r\nContent-Type: audio/webm\r\n\r\nAUDIO\r\n"));
        assert!(text.contains("name=\"model\"\r\n\r\nwhisper-1\r\n"));
        assert!(text.contains("name=\"language\"\r\n\r\nzh\r\n"));
        assert!(text.ends_with("--test-boundary--\r\n"));
        assert_eq!(
            parse_transcription_response(r#"{"text":"  你好，世界  "}"#.as_bytes()).unwrap(),
            "你好，世界"
        );
        assert_eq!(
            parse_transcription_response(b"  plain transcript \n").unwrap(),
            "plain transcript"
        );
        assert!(parse_transcription_response(br#"{"other":"x"}"#).is_err());
    }
}
