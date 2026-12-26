// SPDX-License-Identifier: Apache-2.0
//! `tano-native`: Optional desktop and mobile domain modules built on `tano-host`.
//!
//! ## Cargo Features & Security Migration Notice (0.22.1)
//!
//! - Default features include workspace `storage`, `git`, `mail`, `plans`, `ssh`,
//!   `import`, `assistant`, `plugins`, and `live-bridge`.
//! - **`execution` is opt-in starting in `0.22.1`**: In `0.22.0`, `execution` was
//!   inadvertently included in `default` features. Starting in `0.22.1`, `execution`
//!   is removed from `default` features so stable production hosts do not link any
//!   `execution_*` IPC commands. Furthermore, when `execution` is explicitly enabled
//!   (e.g. in development-channel builds), `execution_submit` enforces a native-rendered
//!   OS confirmation dialog before spawning any local process or container.
//!   **Third-party hosts built against `tano-native = "0.22.0"` should upgrade to
//!   `>= 0.22.1` immediately.**
//!
#[cfg(desktop)]
pub mod activation;
#[cfg(all(windows, feature = "readonly-transport"))]
mod readonly;
#[cfg(all(windows, feature = "readonly-transport"))]
#[path = "mail/readonly_imap.rs"]
pub(crate) mod readonly_imap;
#[cfg(any(tano_local_seed_dev, all(test, windows)))]
pub(crate) const DELEGATED_REVIEW_PROFILES: &[&str] = &["agent", "mail"];

#[cfg(all(windows, feature = "readonly-transport"))]
pub(crate) fn readonly_transport_policy() -> &'static readonly::ReadonlyPolicy {
    &readonly_imap::POLICY
}

#[cfg(all(windows, feature = "readonly-transport"))]
pub(crate) async fn readonly_transport_execute<
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
>(
    stream: S,
    user: &str,
    secret: &str,
    input: readonly::Input,
    quota: usize,
    permit: readonly::Permit,
) -> Result<(readonly::Reply, usize), String> {
    readonly_imap::execute(stream, user, secret, input, quota, permit).await
}
#[cfg(desktop)]
pub use tano_host::activation::CommandBinding;
#[cfg(feature = "storage")]
#[path = "assistant/agent.rs"]
mod agent;
#[cfg(all(desktop, any(feature = "models-extensions", feature = "agent-harness")))]
mod assistant;
#[cfg(feature = "storage")]
#[path = "assistant/files.rs"]
mod assistant_files;
#[cfg(all(desktop, feature = "browser"))]
pub mod browser;
pub mod error;
#[cfg(all(desktop, feature = "execution"))]
pub mod execution;
#[cfg(all(desktop, feature = "import"))]
mod import;
mod ipc;
#[cfg(all(desktop, feature = "agent-gateway"))]
pub(crate) mod live_bridge;
#[cfg(all(desktop, feature = "mail"))]
pub mod mail;
#[cfg(all(desktop, feature = "model-gateway"))]
pub mod model_gateway;
#[cfg(all(desktop, feature = "models"))]
mod models;
#[cfg(feature = "plans")]
mod plans;
#[cfg(all(desktop, feature = "plugins"))]
mod plugins;
#[cfg(all(windows, any(feature = "git", feature = "agent-harness")))]
mod process_tree;
#[cfg(desktop)]
mod profiles;
#[cfg(all(desktop, feature = "ssh"))]
pub(crate) mod ssh;
#[cfg(feature = "storage")]
pub mod storage;
#[cfg(any(feature = "storage", all(desktop, feature = "mail")))]
mod temporary;
#[cfg(all(desktop, feature = "terminal"))]
pub mod terminal;
#[cfg(all(test, feature = "storage"))]
mod tests;
#[cfg(feature = "storage")]
mod workspace;

// Re-export the minimal `tano-host` runtime primitives so downstream hosts
// (`apps/client`, `Tano-cloud`) keep stable public module paths.
pub use tano_host::{
    app_data, credentials, hooks, ipc as host_ipc, printing, updates, CommandModule, HostBuilder,
    HostCapabilitiesSnapshot, HostCommandRegistry,
};
#[cfg(desktop)]
pub use tano_host::{auxiliary_windows, window_tray};
#[cfg(feature = "storage")]
pub use workspace::identity_manifest;

#[cfg(all(desktop, any(feature = "models-extensions", feature = "agent-harness")))]
pub(crate) use assistant::cli as assistant_cli;
#[cfg(all(desktop, feature = "import"))]
pub(crate) use import::connections as import_connections;
#[cfg(all(desktop, feature = "plans"))]
pub(crate) use plans::connections as plan_connections;
#[cfg(feature = "plans")]
pub(crate) use plans::personal as personal_plans;
#[cfg(all(desktop, feature = "plugins"))]
pub(crate) use plugins::{
    connections as plugin_connections, native as plugin_native, oauth as plugin_oauth,
};
#[cfg(feature = "storage")]
pub(crate) use storage::{assets, mobile as mobile_storage, search, session as session_storage};
#[cfg(all(desktop, feature = "git"))]
pub(crate) use workspace::git as workspace_git;
#[cfg(all(desktop, feature = "git"))]
pub(crate) use workspace::sync as workspace_sync;
#[cfg(feature = "storage")]
pub(crate) use workspace::{identity as workspace_identity, lock as workspace_lock};

#[cfg(feature = "storage")]
use error::NativeError;
#[cfg(all(desktop, feature = "ssh"))]
use std::sync::Arc;
#[cfg(feature = "storage")]
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
#[cfg(feature = "storage")]
use tauri::State;

#[cfg(feature = "storage")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SessionMode {
    Managed,
    Mount,
    SpaceStore,
}

#[cfg(feature = "storage")]
impl SessionMode {
    /// Apply the session boundary before resolving paths or creating parents.
    pub(crate) fn check_path(self, path: &str) -> Result<(), String> {
        match self {
            Self::Managed => Ok(()),
            Self::Mount => storage::validate_relative_path(path, false),
            Self::SpaceStore if storage::is_workspace_data_path(path) => {
                storage::validate_relative_path(path, true)
            }
            Self::SpaceStore => Err(NativeError::InvalidPath("个人空间仅允许访问空间数据").into()),
        }
    }
}

#[cfg(feature = "storage")]
pub struct Session {
    pub(crate) mode: SessionMode,
    pub root: PathBuf,
    pub id: String,
    pub(crate) root_key: String,
    pub(crate) _watcher: notify::RecommendedWatcher,
    pub(crate) _lock: std::fs::File,
}

#[cfg(feature = "storage")]
pub(crate) enum ActiveSession {
    Local(Session),
    #[cfg(all(desktop, feature = "ssh"))]
    Remote(Arc<ssh::session::RemoteSession>),
}

#[cfg(feature = "storage")]
impl ActiveSession {
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Local(s) => &s.id,
            #[cfg(all(desktop, feature = "ssh"))]
            Self::Remote(s) => &s.id,
        }
    }
}

#[cfg(feature = "storage")]
#[derive(Default)]
pub struct AppState {
    pub(crate) session: Mutex<SessionSlot>,
}

// Multi-mount session pool: every bound local or remote folder lives here
// concurrently with its own watcher and lock. `primary_id`
// preserves backward compatibility for callers that omit `workspace_id`.
#[cfg(feature = "storage")]
#[derive(Default)]
pub(crate) struct SessionSlot {
    sessions: HashMap<String, ActiveSession>,
    space_store: Option<ActiveSession>,
    primary_id: Option<String>,
    #[cfg(all(desktop, feature = "ssh"))]
    incarnation: Arc<()>,
}

#[cfg(feature = "storage")]
pub(crate) const PERSONAL_SPACE_ID: &str = "tano-personal-space";

#[cfg(feature = "storage")]
impl SessionSlot {
    pub(crate) fn as_ref(&self) -> Option<&ActiveSession> {
        self.primary_id
            .as_deref()
            .and_then(|id| self.sessions.get(id))
            .or_else(|| self.sessions.values().next())
    }

    pub(crate) fn set_space_store(&mut self, session: Session) {
        debug_assert_eq!(session.mode, SessionMode::SpaceStore);
        debug_assert_eq!(session.id, PERSONAL_SPACE_ID);
        self.space_store = Some(ActiveSession::Local(session));
    }

    pub(crate) fn space_store(&self) -> Option<&Session> {
        match self.space_store.as_ref()? {
            ActiveSession::Local(session) => Some(session),
            #[cfg(all(desktop, feature = "ssh"))]
            ActiveSession::Remote(_) => None,
        }
    }

    pub(crate) fn get(&self, id: &str) -> Option<&ActiveSession> {
        if id == PERSONAL_SPACE_ID {
            return self.space_store.as_ref();
        }
        self.sessions.get(id)
    }

    pub(crate) fn find_local_by_root(&self, root: &Path) -> Option<&Session> {
        self.sessions.values().find_map(|active| match active {
            ActiveSession::Local(session) if session.root == root => Some(session),
            _ => None,
        })
    }

    pub(crate) fn mount(&mut self, next: ActiveSession) {
        let id = next.id().to_string();
        if self.primary_id.is_none() {
            self.primary_id = Some(id.clone());
        }
        self.sessions.insert(id, next);
    }

    pub(crate) fn unmount(&mut self, id: &str) -> Option<ActiveSession> {
        let removed = self.sessions.remove(id);
        if self.primary_id.as_deref() == Some(id) {
            self.primary_id = self.sessions.keys().next().cloned();
        }
        removed
    }

    pub(crate) fn take(&mut self) -> Option<ActiveSession> {
        #[cfg(all(desktop, feature = "ssh"))]
        {
            self.incarnation = Arc::new(());
        }
        let primary = self.primary_id.take();
        let removed = primary.and_then(|id| self.sessions.remove(&id));
        self.space_store = None;
        self.sessions.clear();
        removed
    }

    pub(crate) fn install(&mut self, next: ActiveSession) {
        #[cfg(all(desktop, feature = "ssh"))]
        {
            self.incarnation = Arc::new(());
        }
        self.space_store = None;
        self.sessions.clear();
        let id = next.id().to_string();
        self.primary_id = Some(id.clone());
        self.sessions.insert(id, next);
    }
}

#[cfg(all(desktop, feature = "ssh"))]
pub(crate) fn remote_session(state: &AppState) -> Option<Arc<ssh::session::RemoteSession>> {
    let guard = state.session.lock().ok()?;
    match guard.as_ref()? {
        ActiveSession::Remote(remote) => (remote.check)().ok().map(|_| remote.clone()),
        ActiveSession::Local(_) => None,
    }
}

#[cfg(all(desktop, feature = "ssh"))]
pub(crate) fn remote_target_session(
    workspace_id: Option<&str>,
    state: &AppState,
) -> Result<Option<Arc<ssh::session::RemoteSession>>, String> {
    if let Some(id) = workspace_id {
        return remote_workspace_session(id, state);
    }
    Ok(remote_session(state))
}

#[cfg(all(desktop, feature = "ssh"))]
pub(crate) fn remote_workspace_session(
    workspace_id: &str,
    state: &AppState,
) -> Result<Option<Arc<ssh::session::RemoteSession>>, String> {
    let guard = state.session.lock().map_err(|e| e.to_string())?;
    match guard.get(workspace_id) {
        Some(ActiveSession::Remote(remote)) => {
            (remote.check)()?;
            Ok(Some(remote.clone()))
        }
        Some(ActiveSession::Local(_)) => Ok(None),
        None => {
            if let Some(ActiveSession::Remote(_)) = guard.as_ref() {
                return Err(
                    NativeError::WorkspaceSwitched("所属工作空间已切换，操作已取消").into(),
                );
            }
            Ok(None)
        }
    }
}

#[cfg(feature = "storage")]
fn validate_local_session(session: &Session) -> Result<(), String> {
    if !session.root_key.is_empty() && storage::native_key(&session.root) != session.root_key {
        return Err(NativeError::WorkspaceSwitched("工作区根目录已替换，请重新打开工作区").into());
    }
    if session.mode == SessionMode::Managed {
        return identity_manifest::require(&session.root, &session.id);
    }
    if !session.root.is_dir() {
        return Err(NativeError::WorkspaceSwitched("挂载目录已不可访问，请检查文件夹").into());
    }
    Ok(())
}

#[cfg(feature = "storage")]
pub(crate) fn with_target_session<T>(
    workspace_id: Option<&str>,
    state: State<AppState>,
    f: impl FnOnce(&Session) -> Result<T, String>,
) -> Result<T, String> {
    with_session_slot(workspace_id, state, |session, _| f(session))
}

#[cfg(feature = "storage")]
fn with_session_slot<T>(
    workspace_id: Option<&str>,
    state: State<AppState>,
    f: impl FnOnce(&Session, &SessionSlot) -> Result<T, String>,
) -> Result<T, String> {
    // Every command using this lock must dispatch off the window thread. Opening
    // a workspace holds it during scanning; a synchronous IPC/asset callback
    // waiting here would stall the WebView and all window events.
    let guard = state.session.lock().map_err(|e| e.to_string())?;
    if guard.as_ref().is_none() && guard.space_store().is_none() {
        return Err(NativeError::WorkspaceNotOpen.into());
    }
    let active = match workspace_id {
        None => guard.as_ref().ok_or(NativeError::WorkspaceNotOpen)?,
        Some(id) => guard
            .get(id)
            .ok_or_else(|| NativeError::WorkspaceSwitched("所属工作空间已切换，操作已取消"))?,
    };
    let session = match active {
        ActiveSession::Local(s) => s,
        #[cfg(all(desktop, feature = "ssh"))]
        ActiveSession::Remote(_) => {
            return Err("当前打开的是 SSH 远程工作区，此操作仅支持本地工作区".into());
        }
    };
    validate_local_session(session)?;
    f(session, &guard)
}

#[cfg(feature = "storage")]
pub(crate) fn with_session_id_for_journal<T>(
    state: State<AppState>,
    f: impl FnOnce(&str) -> Result<T, String>,
) -> Result<T, String> {
    let guard = state.session.lock().map_err(|e| e.to_string())?;
    let active = guard.as_ref().ok_or(NativeError::WorkspaceNotOpen)?;
    f(active.id())
}

#[cfg(feature = "storage")]
pub fn cache_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("index.sqlite"))
}

#[cfg(feature = "storage")]
pub fn with_workspace_session<T>(
    workspace_id: &str,
    state: State<AppState>,
    f: impl FnOnce(&Session) -> Result<T, String>,
) -> Result<T, String> {
    with_target_session(Some(workspace_id), state, f)
}

#[cfg(feature = "storage")]
pub fn with_workspace_mutating_session<T>(
    workspace_id: &str,
    state: State<AppState>,
    _app: &tauri::AppHandle,
    f: impl FnOnce(&Session) -> Result<T, String>,
) -> Result<T, String> {
    with_workspace_session(workspace_id, state, f)
}

/// Called under the workspace session lock before a cloud adapter applies local files.
#[cfg(feature = "storage")]
pub fn assert_cloud_sync_available(data: &Path, workspace_id: &str) -> Result<(), String> {
    let path = data
        .join("workspace-sync")
        .join(workspace_id)
        .join("state.json");
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    let state: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "同步配置损坏，已停止云端写入")?;
    match state.get("backend") {
        Some(serde_json::Value::Null) => Ok(()),
        Some(serde_json::Value::String(backend)) if backend == "cloud" => Ok(()),
        _ => Err("当前工作区由 Git 同步，已阻止云端文件写入".into()),
    }
}

pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    configure_with_commands(builder, &[], |_| false)
}

/// Returns a `HostBuilder` populated with all Cargo-enabled `tano-native` command modules.
pub fn registered_host_builder() -> HostBuilder {
    ipc::register_modules(HostBuilder::new())
}

/// Compose `tano-host` with all Cargo-enabled `tano-native` feature modules and
/// optional application-specific host commands.
pub fn configure_with_commands(
    builder: tauri::Builder<tauri::Wry>,
    commands: &'static [&'static str],
    extra: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> tauri::Builder<tauri::Wry> {
    configure_host(builder, commands, extra, registered_host_builder())
}

#[cfg(desktop)]
fn default_activation_hooks() -> (
    std::collections::HashMap<&'static str, activation::RetireHook>,
    std::collections::HashMap<&'static str, activation::ClaimHook>,
) {
    use std::sync::Arc;
    let mut retire: std::collections::HashMap<&'static str, activation::RetireHook> =
        std::collections::HashMap::new();
    let mut claim: std::collections::HashMap<&'static str, activation::ClaimHook> =
        std::collections::HashMap::new();

    #[cfg(feature = "storage")]
    retire.insert(
        "native.storage",
        Arc::new(|app, _| {
            crate::ipc::workspace::stop_workspace_plugin_calls(app);
            let state = app.state::<crate::AppState>();
            let mut session = state.session.lock().unwrap_or_else(|p| p.into_inner());
            session.take();
        }),
    );
    #[cfg(feature = "plugins")]
    retire.insert(
        "native.plugins",
        Arc::new(|app, retired| {
            app.state::<crate::plugin_native::PluginNativeState>()
                .stop_window(&retired.window);
        }),
    );
    #[cfg(feature = "import")]
    retire.insert(
        "native.import",
        Arc::new(|_, _| crate::import_connections::retire()),
    );
    #[cfg(all(desktop, feature = "terminal"))]
    retire.insert(
        "native.terminal",
        Arc::new(|app, _| app.state::<crate::terminal::TerminalState>().kill_all()),
    );
    #[cfg(all(desktop, feature = "browser"))]
    retire.insert(
        "native.browser",
        Arc::new(|app, _| app.state::<crate::browser::BrowserState>().close_all(app)),
    );
    #[cfg(feature = "execution")]
    retire.insert(
        "native.execution",
        Arc::new(|app, _| app.state::<crate::execution::ExecutionState>().cancel_all()),
    );
    #[cfg(feature = "model-gateway")]
    retire.insert(
        "native.model-gateway",
        Arc::new(|app, _| app.state::<crate::model_gateway::GatewayState>().close()),
    );
    #[cfg(feature = "agent-harness")]
    retire.insert(
        "native.agent-harness",
        Arc::new(|app, retired| {
            app.state::<crate::assistant::AssistantState>()
                .stop_window(&retired.window);
        }),
    );
    #[cfg(feature = "models-extensions")]
    retire.insert(
        "native.models-extensions",
        Arc::new(|app, retired| {
            app.state::<crate::assistant::CatalogState>()
                .stop_window(&retired.window);
        }),
    );
    #[cfg(feature = "ssh")]
    retire.insert(
        "native.ssh",
        Arc::new(|app, _| app.state::<crate::ssh::SshState>().retire(app)),
    );
    #[cfg(feature = "mail")]
    retire.insert(
        "native.mail",
        Arc::new(|app, _| app.state::<crate::mail::MailState>().retire()),
    );
    #[cfg(feature = "agent-gateway")]
    {
        retire.insert(
            "native.live-bridge",
            Arc::new(|app, _| {
                app.state::<crate::live_bridge::LiveBridgeState>().cleanup();
            }),
        );
        claim.insert(
            "native.live-bridge",
            Arc::new(|app| crate::live_bridge::start(app.clone())),
        );
    }

    (retire, claim)
}

#[cfg(desktop)]
pub fn configure_with_activations(
    builder: tauri::Builder<tauri::Wry>,
    commands: &'static [&'static str],
    extra: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
    policy: &'static [activation::FactoryActivation],
) -> tauri::Builder<tauri::Wry> {
    let mut host = registered_host_builder();
    let (retire_hooks, claim_hooks) = default_activation_hooks();
    let state = activation::NativeActivations::bind(&mut host, policy)
        .expect("invalid native activation bindings")
        .with_lifecycle_hooks(retire_hooks, claim_hooks);
    configure_host(activation::attach(builder, state), commands, extra, host)
}

fn configure_host(
    builder: tauri::Builder<tauri::Wry>,
    commands: &'static [&'static str],
    extra: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
    #[allow(unused_mut)] mut host: HostBuilder,
) -> tauri::Builder<tauri::Wry> {
    #[cfg(all(desktop, feature = "agent-harness"))]
    let builder = builder.manage(assistant::AssistantState::default());
    #[cfg(all(desktop, feature = "models-extensions"))]
    let builder = builder.manage(assistant::CatalogState::default());
    #[cfg(all(desktop, feature = "models"))]
    let builder = builder.manage(models::ModelState::default());
    #[cfg(all(desktop, feature = "model-gateway"))]
    let builder = builder.manage(model_gateway::GatewayState::default());
    #[cfg(all(desktop, feature = "plugins"))]
    let builder = builder
        .manage(plugin_native::PluginNativeState::default())
        .manage(plugin_oauth::PluginOAuthState::default());
    #[cfg(all(desktop, feature = "mail"))]
    let builder = builder.manage(mail::MailState::default());
    #[cfg(all(desktop, feature = "ssh"))]
    let builder = builder.manage(ssh::SshState::default());
    #[cfg(all(desktop, feature = "execution"))]
    let builder = builder.manage(execution::ExecutionState::default());
    #[cfg(all(desktop, feature = "agent-gateway"))]
    let builder = builder.manage(live_bridge::LiveBridgeState::default());
    #[cfg(all(desktop, feature = "terminal"))]
    let builder = builder.manage(terminal::TerminalState::default());
    #[cfg(all(desktop, feature = "browser"))]
    let builder = builder.manage(browser::BrowserState::default());
    #[cfg(feature = "storage")]
    let builder = builder.manage(AppState::default());

    #[cfg(all(desktop, feature = "models"))]
    {
        host = host
            .on_window_destroyed(|window| {
                window.state::<models::ModelState>().close(window.label())
            })
            .on_main_recovery(|app| app.state::<models::ModelState>().close("main"));
    }
    #[cfg(all(desktop, feature = "agent-harness"))]
    {
        host = host
            .on_window_destroyed(|window| {
                window
                    .state::<assistant::AssistantState>()
                    .stop_window(window.label());
            })
            .on_main_recovery(|app| {
                app.state::<assistant::AssistantState>().stop_window("main");
            });
    }
    #[cfg(all(desktop, feature = "plugins"))]
    {
        host = host
            .on_window_destroyed(|window| {
                window
                    .state::<plugin_native::PluginNativeState>()
                    .stop_window(window.label());
            })
            .on_main_recovery(|app| {
                app.state::<plugin_native::PluginNativeState>()
                    .stop_window("main");
            });
    }
    #[cfg(all(desktop, feature = "ssh"))]
    {
        host = host.on_window_destroyed(|window| {
            if window.label() == "main" {
                window.state::<ssh::SshState>().cancel_all_prompts();
            }
        });
    }
    #[cfg(all(desktop, feature = "execution"))]
    {
        host = host
            .on_window_destroyed(|window| {
                if window.label() == "main" {
                    window.state::<execution::ExecutionState>().cancel_all();
                }
            })
            .on_main_recovery(|app| {
                app.state::<execution::ExecutionState>().cancel_all();
            });
    }
    #[cfg(all(desktop, feature = "terminal"))]
    {
        host = host
            .on_window_destroyed(|window| {
                if window.label() == "main" {
                    window.state::<terminal::TerminalState>().kill_all();
                }
            })
            .on_main_recovery(|app| {
                app.state::<terminal::TerminalState>().kill_all();
            });
    }
    #[cfg(all(desktop, feature = "browser"))]
    {
        host = host
            .on_window_destroyed(|window| {
                if window.label() == "main" {
                    window
                        .state::<browser::BrowserState>()
                        .close_all(window.app_handle());
                }
            })
            .on_main_recovery(|app| {
                app.state::<browser::BrowserState>().close_all(app);
            });
    }
    #[cfg(feature = "storage")]
    let builder = builder.register_asynchronous_uri_scheme_protocol(
        "tano-asset",
        |context, request, responder| {
            let app = context.app_handle().clone();
            #[cfg(desktop)]
            let check = activation::NativeActivations::storage_guard(&app, context.webview_label());
            #[cfg(mobile)]
            let check = || Ok::<(), String>(());
            let denied = || {
                tauri::http::Response::builder()
                    .status(403)
                    .body(b"Workspace unavailable".to_vec())
                    .expect("static response")
            };
            if check().is_err() {
                responder.respond(denied());
                return;
            }
            let requested_ws_id = request
                .uri()
                .path()
                .trim_start_matches('/')
                .split('/')
                .next()
                .filter(|segment| !segment.is_empty())
                .map(|segment| segment.to_string());
            #[cfg(all(desktop, feature = "ssh"))]
            let remote_opt = {
                let state = app.state::<AppState>();
                match requested_ws_id.as_deref() {
                    Some(id) => remote_workspace_session(id, &state).ok().flatten(),
                    None => remote_session(&state),
                }
            };
            #[cfg(all(desktop, feature = "ssh"))]
            if let Some(remote) = remote_opt {
                tauri::async_runtime::spawn(async move {
                    let response = ssh::storage::remote_respond_asset(
                        remote.transport.as_ref(),
                        &remote.remote_root,
                        &remote.id,
                        &remote.asset_cache,
                        &request,
                    )
                    .await;
                    responder.respond(if check().is_ok() { response } else { denied() });
                });
                return;
            }
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<AppState>();
                let response = match state.session.lock() {
                    Ok(guard) => {
                        let target = requested_ws_id
                            .as_deref()
                            .and_then(|id| guard.get(id))
                            .or_else(|| guard.as_ref());
                        match target {
                            Some(ActiveSession::Local(session)) => {
                                assets::respond(&session.root, &session.id, &request)
                            }
                            _ => tauri::http::Response::builder()
                                .status(404)
                                .body(b"No workspace".to_vec())
                                .expect("static response"),
                        }
                    }
                    _ => tauri::http::Response::builder()
                        .status(404)
                        .body(b"No workspace".to_vec())
                        .expect("static response"),
                };
                responder.respond(if check().is_ok() { response } else { denied() });
            });
        },
    );

    host.configure_with_commands(builder, commands, extra)
}
