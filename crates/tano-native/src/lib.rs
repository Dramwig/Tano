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
#[cfg(feature = "storage")]
#[path = "assistant/agent.rs"]
mod agent;
#[cfg(all(desktop, feature = "assistant"))]
mod assistant;
#[cfg(feature = "storage")]
#[path = "assistant/files.rs"]
mod assistant_files;
pub mod error;
#[cfg(all(desktop, feature = "execution"))]
pub mod execution;
#[cfg(all(desktop, feature = "import"))]
mod import;
mod ipc;
#[cfg(all(desktop, feature = "live-bridge"))]
pub(crate) mod live_bridge;
#[cfg(all(desktop, feature = "mail"))]
pub mod mail;
#[cfg(feature = "plans")]
mod plans;
#[cfg(all(desktop, feature = "plugins"))]
mod plugins;
#[cfg(all(desktop, feature = "ssh"))]
pub(crate) mod ssh;
#[cfg(feature = "storage")]
pub mod storage;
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

#[cfg(all(desktop, feature = "assistant"))]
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
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;
#[cfg(feature = "storage")]
use tauri::State;

#[cfg(feature = "storage")]
pub struct Session {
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
    pub(crate) session: Mutex<Option<ActiveSession>>,
}

#[cfg(all(desktop, feature = "ssh"))]
pub(crate) fn remote_session(state: &AppState) -> Option<Arc<ssh::session::RemoteSession>> {
    let guard = state.session.lock().ok()?;
    match guard.as_ref()? {
        ActiveSession::Remote(remote) => Some(remote.clone()),
        ActiveSession::Local(_) => None,
    }
}

#[cfg(all(desktop, feature = "ssh"))]
pub(crate) fn remote_workspace_session(
    workspace_id: &str,
    state: &AppState,
) -> Result<Option<Arc<ssh::session::RemoteSession>>, String> {
    let guard = state.session.lock().map_err(|e| e.to_string())?;
    match guard.as_ref() {
        Some(ActiveSession::Remote(remote)) => {
            if remote.id != workspace_id {
                return Err(
                    NativeError::WorkspaceSwitched("所属工作空间已切换，操作已取消").into(),
                );
            }
            Ok(Some(remote.clone()))
        }
        _ => Ok(None),
    }
}

#[cfg(feature = "storage")]
pub(crate) fn with_session<T>(
    state: State<AppState>,
    f: impl FnOnce(&Session) -> Result<T, String>,
) -> Result<T, String> {
    // Every command using this lock must dispatch off the window thread. Opening
    // a workspace holds it during scanning; a synchronous IPC/asset callback
    // waiting here would stall the WebView and all window events.
    let guard = state.session.lock().map_err(|e| e.to_string())?;
    let active = guard.as_ref().ok_or(NativeError::WorkspaceNotOpen)?;
    let session = match active {
        ActiveSession::Local(s) => s,
        #[cfg(all(desktop, feature = "ssh"))]
        ActiveSession::Remote(_) => {
            return Err("当前打开的是 SSH 远程工作区，此操作仅支持本地工作区".into());
        }
    };
    if !session.root_key.is_empty() && storage::native_key(&session.root) != session.root_key {
        return Err(NativeError::WorkspaceSwitched("工作区根目录已替换，请重新打开工作区").into());
    }
    identity_manifest::require(&session.root, &session.id)?;
    f(session)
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
    with_session(state, |session| {
        if session.id != workspace_id {
            return Err(NativeError::WorkspaceSwitched("所属工作空间已切换，操作已取消").into());
        }
        f(session)
    })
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
    #[allow(unused_mut)]
    let mut host = registered_host_builder();

    #[cfg(all(desktop, feature = "assistant"))]
    let builder = builder.manage(assistant::AssistantState::default());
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
    #[cfg(all(desktop, feature = "live-bridge"))]
    let builder = builder
        .manage(live_bridge::LiveBridgeState::default())
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("tano-live-bridge")
                .setup(|app, _| {
                    live_bridge::start(app.clone());
                    Ok(())
                })
                .build(),
        );
    #[cfg(feature = "storage")]
    let builder = builder.manage(AppState::default());

    #[cfg(all(desktop, feature = "assistant"))]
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
    #[cfg(all(desktop, feature = "live-bridge"))]
    {
        host = host.on_window_destroyed(|window| {
            if window.label() == "main" {
                window.state::<live_bridge::LiveBridgeState>().cleanup();
            }
        });
    }

    #[cfg(feature = "storage")]
    let builder = builder.register_asynchronous_uri_scheme_protocol(
        "tano-asset",
        |context, request, responder| {
            let app = context.app_handle().clone();
            #[cfg(all(desktop, feature = "ssh"))]
            let remote_opt = remote_session(&app.state::<AppState>());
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
                    responder.respond(response);
                });
                return;
            }
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<AppState>();
                let response = match state.session.lock() {
                    Ok(guard) => match guard.as_ref() {
                        Some(ActiveSession::Local(session)) => {
                            assets::respond(&session.root, &session.id, &request)
                        }
                        _ => tauri::http::Response::builder()
                            .status(404)
                            .body(b"No workspace".to_vec())
                            .expect("static response"),
                    },
                    _ => tauri::http::Response::builder()
                        .status(404)
                        .body(b"No workspace".to_vec())
                        .expect("static response"),
                };
                responder.respond(response);
            });
        },
    );

    host.configure_with_commands(builder, commands, extra)
}
