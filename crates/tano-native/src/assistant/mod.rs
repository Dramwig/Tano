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

#[cfg(any(feature = "models-extensions", feature = "agent-harness"))]
pub(crate) mod catalog;
#[cfg(feature = "agent-harness")]
pub(crate) mod sessions;
#[cfg(feature = "models-extensions")]
pub(crate) mod transcribe;

#[cfg(feature = "models-extensions")]
pub use catalog::CatalogState;
#[cfg(all(test, feature = "models-extensions"))]
use catalog::{parse_catalog, parse_models, CatalogFormat};
#[cfg(feature = "agent-harness")]
use sessions::session_storage;
#[cfg(all(test, feature = "agent-harness"))]
use sessions::{accepted_workspace_id, external_root_key, rewrite_session_workspace_id, validate_session};
#[cfg(all(test, feature = "models-extensions"))]
use transcribe::{build_transcription_multipart, parse_transcription_response};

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

#[cfg(all(test, feature = "agent-harness", feature = "models-extensions"))]
mod tests;
