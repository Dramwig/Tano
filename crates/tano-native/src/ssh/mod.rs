// SPDX-License-Identifier: Apache-2.0
//! SSH remote workspace subsystem (desktop-only, MIT core).
//!
//! Architecture:
//! - Phase 1 uses `SshSftpTransport` (`russh` + `russh-sftp` + `ssh2-config`), requiring zero
//!   remote installation while reusing `~/.ssh/config`, OS SSH Agent, keys, keyring secrets,
//!   ProxyJump/ProxyCommand, and strict host-key verification.
//! - All workspace/file/git/MCP/CLI layers talk to `RemoteTransport`, leaving Phase 2
//!   (`HelperTransport` / `tano-remote-helper`) as a drop-in upgrade.

pub mod agent;
pub mod challenges;
pub mod config;
pub mod credentials;
pub mod known_hosts;
mod operations;
pub mod remote;
pub mod session;
pub mod sftp_transport;
pub mod storage;
pub mod transport;
pub mod types;
pub mod uri;

#[cfg(feature = "agent-harness")]
pub use remote::remote_cli;
#[cfg(feature = "git")]
pub use remote::remote_git;
pub use remote::{remote_mcp, remote_search, remote_terminal};

#[cfg(test)]
mod tests;

use challenges::{SshChallengeRegistry, TauriChallengePrompter};
use config::ResolvedSshTarget;
use sftp_transport::{ConnectOptions, SshSftpTransport};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager, State};
use transport::RemoteTransport;
use types::{
    KnownHostRecord, RemoteConnectionPhase, RemoteListDirResponse, SshChallengeResponse,
    SshConnectResult, SshConnectionStatusEvent, SshHostInput, SshHostListResponse, SshHostProfile,
    SshSettings,
};
use uri::normalize_remote_posix_path;

pub struct LiveSshConnection {
    pub target: ResolvedSshTarget,
    pub transport: Arc<SshSftpTransport>,
    pub latency_ms: u64,
}

pub struct SshState {
    operations: operations::Operations,
    pub challenges: Arc<SshChallengeRegistry>,
    connections: Mutex<HashMap<String, Arc<LiveSshConnection>>>,
    statuses: Mutex<HashMap<String, SshConnectionStatusEvent>>,
}

impl Default for SshState {
    fn default() -> Self {
        Self {
            operations: operations::Operations::default(),
            challenges: Arc::new(SshChallengeRegistry::default()),
            connections: Mutex::new(HashMap::new()),
            statuses: Mutex::new(HashMap::new()),
        }
    }
}

impl SshState {
    // Never wait for a storage or network lock on a WebView lifecycle callback.
    // The old session's guard rejects reads immediately, even before cleanup runs.
    pub(crate) fn retire(&self, app: &tauri::AppHandle) {
        self.cancel_all_prompts();
        let connections =
            std::mem::take(&mut *self.connections.lock().unwrap_or_else(|e| e.into_inner()));
        self.statuses
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        for (_, conn) in connections {
            tauri::async_runtime::spawn(async move {
                let _ =
                    tokio::time::timeout(std::time::Duration::from_secs(2), conn.transport.close())
                        .await;
            });
        }
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let state = app.state::<crate::AppState>();
            let mut guard = state.session.lock().unwrap_or_else(|e| e.into_inner());
            let retired: Vec<_> = guard
                .sessions
                .values()
                .filter_map(|active| match active {
                    crate::ActiveSession::Remote(remote) if (remote.check)().is_err() => {
                        remote.stop_watch();
                        remote.clear_asset_cache();
                        Some(remote.id.clone())
                    }
                    _ => None,
                })
                .collect();
            if retired.is_empty() {
                return;
            }
            if guard.space_store().is_some() {
                for id in retired {
                    guard.unmount(&id);
                }
            } else {
                guard.take();
                crate::ipc::workspace::stop_workspace_plugin_calls(&app);
            }
            drop(guard);
            let _ = app.emit("workspace-watch-error", "SSH 模块已停用，远程工作区已断开");
        });
    }

    fn require_current(&self, live: &Arc<LiveSshConnection>) -> Result<(), String> {
        let connections = self.connections.lock().map_err(|e| e.to_string())?;
        if connections
            .get(&live.target.host_id)
            .is_some_and(|active| Arc::ptr_eq(live, active))
        {
            Ok(())
        } else {
            Err("SSH 连接已断开或更换".into())
        }
    }

    fn remove_connection(
        &self,
        host_id: &str,
        expected: Option<&Arc<LiveSshConnection>>,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<Option<Arc<LiveSshConnection>>, String> {
        let mut connections = self.connections.lock().map_err(|e| e.to_string())?;
        check()?;
        if let Some(old) = expected {
            if !connections
                .get(host_id)
                .is_some_and(|c| Arc::ptr_eq(old, c))
            {
                return Err("SSH 连接已经更换".into());
            }
        }
        Ok(connections.remove(host_id))
    }

    pub async fn get_or_connect(
        &self,
        app: &tauri::AppHandle,
        host_id: &str,
        force_reconnect: bool,
        check: &(impl Fn() -> Result<(), String> + Sync + Send + Clone + 'static),
    ) -> Result<Arc<LiveSshConnection>, String> {
        check()?;
        let app_data = crate::app_data(app)?;
        let target = config::resolve_target(&app_data, host_id)?;

        let attempt = self
            .operations
            .begin(&target.host_id, force_reconnect, check)?;
        let turn = attempt.clone();
        let _turn = turn.enter().await?;
        let lease = (*check).clone();
        let current = move || {
            lease()?;
            attempt.check()
        };
        crate::activation::while_active(
            &current,
            self.connect_current(app, host_id, &target.host_id, force_reconnect, &current),
        )
        .await
    }

    async fn connect_current(
        &self,
        app: &tauri::AppHandle,
        host_id: &str,
        expected: &str,
        force_reconnect: bool,
        check: &(impl Fn() -> Result<(), String> + Sync + Send + Clone + 'static),
    ) -> Result<Arc<LiveSshConnection>, String> {
        // Target configuration can change while this request waits its turn.
        let app_data = crate::app_data(app)?;
        let target = config::resolve_target(&app_data, host_id)?;
        if target.host_id != expected {
            return Err("SSH 主机已变更".into());
        }
        if !force_reconnect {
            let existing = { self.get_existing(&target.host_id).await };
            if let Some(conn) = existing {
                if let Ok(latency) = conn.transport.health_check().await {
                    let status = SshConnectionStatusEvent {
                        host_id: target.host_id.clone(),
                        host_label: target.label.clone(),
                        status: RemoteConnectionPhase::Connected,
                        latency_ms: Some(latency.as_millis() as u64),
                        error: None,
                        capabilities: Some(conn.transport.capabilities()),
                    };
                    self.emit_status(app, status, check)?;
                    return Ok(conn);
                }
                check()?;
                let _ = self.remove_connection(&target.host_id, Some(&conn), check)?;
                conn.transport.close().await;
            }
        } else if let Some(old) = self.remove_connection(&target.host_id, None, check)? {
            old.transport.close().await;
        }

        self.emit_status(
            app,
            SshConnectionStatusEvent {
                host_id: target.host_id.clone(),
                host_label: target.label.clone(),
                status: if force_reconnect {
                    RemoteConnectionPhase::Reconnecting
                } else {
                    RemoteConnectionPhase::Connecting
                },
                latency_ms: None,
                error: None,
                capabilities: None,
            },
            check,
        )?;

        let prompter = Arc::new(TauriChallengePrompter::new(
            app.clone(),
            self.challenges.clone(),
            (*check).clone(),
        ));
        let options = ConnectOptions {
            app_data: app_data.clone(),
            prompter,
            secrets_override: None,
            use_keyring: true,
            use_os_agent: true,
        };
        check()?;
        let (transport, elapsed) = match SshSftpTransport::connect(target.clone(), options).await {
            Ok(pair) => pair,
            Err(err) => {
                self.emit_status(
                    app,
                    SshConnectionStatusEvent {
                        host_id: target.host_id.clone(),
                        host_label: target.label.clone(),
                        status: RemoteConnectionPhase::Disconnected,
                        latency_ms: None,
                        error: Some(err.clone()),
                        capabilities: None,
                    },
                    check,
                )?;
                return Err(err);
            }
        };

        let latency_ms = elapsed.as_millis() as u64;
        let caps = transport.capabilities();
        let live = Arc::new(LiveSshConnection {
            target: target.clone(),
            transport: Arc::new(transport),
            latency_ms,
        });
        {
            let mut connections = self.connections.lock().map_err(|e| e.to_string())?;
            check()?;
            connections.insert(target.host_id.clone(), live.clone());
        }
        check()?;
        let _ = config::record_host_connected(&app_data, &target.host_id, None);
        self.emit_status(
            app,
            SshConnectionStatusEvent {
                host_id: target.host_id,
                host_label: target.label,
                status: RemoteConnectionPhase::Connected,
                latency_ms: Some(latency_ms),
                error: None,
                capabilities: Some(caps),
            },
            check,
        )?;
        Ok(live)
    }

    pub async fn get_existing(&self, host_id: &str) -> Option<Arc<LiveSshConnection>> {
        self.connections.lock().ok()?.get(host_id).cloned()
    }

    async fn disconnect_host(
        &self,
        app: &tauri::AppHandle,
        host_id: &str,
        check: &(impl Fn() -> Result<(), String> + Sync),
        remove: bool,
    ) -> Result<(), String> {
        let canonical = config::resolve_target(&crate::app_data(app)?, host_id)
            .map(|t| t.host_id)
            .unwrap_or_else(|_| host_id.to_owned());
        let host_id = canonical.as_str();
        let attempt = self.operations.begin(host_id, true, check)?;
        let _turn = attempt.enter().await?;
        let current = || {
            check()?;
            attempt.check()
        };
        let check = &current;
        let label = if let Some(conn) = self.remove_connection(host_id, None, check)? {
            conn.transport.close().await;
            Some(conn.target.label.clone())
        } else {
            // A cancelled handshake has a Connecting status but no transport yet.
            self.status_snapshot(host_id).map(|event| event.host_label)
        };
        if let Some(label) = label {
            self.emit_status(
                app,
                SshConnectionStatusEvent {
                    host_id: host_id.to_owned(),
                    host_label: label,
                    status: RemoteConnectionPhase::Disconnected,
                    latency_ms: None,
                    error: None,
                    capabilities: None,
                },
                check,
            )?;
        }
        check()?;
        if remove {
            config::remove_host(&crate::app_data(app)?, host_id)?;
        }
        Ok(())
    }

    fn record_status(
        &self,
        event: &SshConnectionStatusEvent,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<(), String> {
        let mut guard = self.statuses.lock().map_err(|e| e.to_string())?;
        // Retirement drains this same map. Never repopulate it from a late
        // health check or failed handshake belonging to a retired lease.
        check()?;
        guard.insert(event.host_id.clone(), event.clone());
        Ok(())
    }

    fn emit_status(
        &self,
        app: &tauri::AppHandle,
        event: SshConnectionStatusEvent,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<(), String> {
        self.record_status(&event, check)?;
        check()?;
        let _ = app.emit("ssh-connection-status", &event);
        Ok(())
    }

    pub fn status_snapshot(&self, host_id: &str) -> Option<SshConnectionStatusEvent> {
        self.statuses.lock().ok()?.get(host_id).cloned()
    }

    pub fn cancel_all_prompts(&self) {
        self.challenges.cancel_all();
    }
}

#[tauri::command(async)]
pub(crate) fn ssh_hosts_list(app: tauri::AppHandle) -> Result<SshHostListResponse, String> {
    config::list_hosts(&crate::app_data(&app)?)
}

#[tauri::command(async)]
pub(crate) fn ssh_host_save(
    input: SshHostInput,
    app: tauri::AppHandle,
) -> Result<SshHostProfile, String> {
    config::save_host(&crate::app_data(&app)?, input)
}

#[tauri::command(async)]
pub(crate) fn ssh_quick_connect_parse(
    raw: String,
    app: tauri::AppHandle,
) -> Result<(SshHostProfile, Option<String>), String> {
    let (input, remote_path) = config::parse_quick_connect(&raw)?;
    let app_data = crate::app_data(&app)?;
    let existing = config::list_hosts(&app_data)?;
    if let Some(found) = existing
        .saved_hosts
        .into_iter()
        .find(|h| h.host == input.host && h.port == input.port && h.username == input.username)
    {
        return Ok((found, remote_path));
    }
    let saved = config::save_host(&app_data, input)?;
    Ok((saved, remote_path))
}

#[tauri::command]
pub(crate) async fn ssh_host_remove(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_host_remove");
    crate::activation::while_active(&check, async {
        ssh.disconnect_host(&app, &host_id, &check, true).await
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_connect(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<SshConnectResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_connect");
    crate::activation::while_active(&check, async {
        let conn = ssh.get_or_connect(&app, &host_id, false, &check).await?;
        let home_dir = conn.transport.home_dir().await.map_err(|e| e.to_string())?;
        let recent_paths =
            config::recent_paths_for_host(&crate::app_data(&app)?, &conn.target.host_id);
        ssh.require_current(&conn)?;
        Ok(SshConnectResult {
            host_id: conn.target.host_id.clone(),
            host_label: conn.target.label.clone(),
            home_dir,
            latency_ms: conn.latency_ms,
            capabilities: conn.transport.capabilities(),
            recent_paths,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_host_test(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<SshConnectResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_host_test");
    crate::activation::while_active(&check, async {
        let conn = ssh.get_or_connect(&app, &host_id, true, &check).await?;
        let home_dir = conn.transport.home_dir().await.map_err(|e| e.to_string())?;
        let recent_paths =
            config::recent_paths_for_host(&crate::app_data(&app)?, &conn.target.host_id);
        ssh.require_current(&conn)?;
        Ok(SshConnectResult {
            host_id: conn.target.host_id.clone(),
            host_label: conn.target.label.clone(),
            home_dir,
            latency_ms: conn.latency_ms,
            capabilities: conn.transport.capabilities(),
            recent_paths,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_disconnect(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_disconnect");
    crate::activation::while_active(&check, async {
        ssh.disconnect_host(&app, &host_id, &check, false).await?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_reconnect(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<SshConnectResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_reconnect");
    let storage = crate::activation::NativeActivations::storage_guard(&app, webview.label());
    crate::activation::while_active(&check, async {
        // A host reconnect replaces one shared transport. Reattach all folders on that
        // host, but never revive a session that was unmounted while connecting.
        let originals = {
            let state = app.state::<crate::AppState>();
            let guard = state.session.lock().map_err(|e| e.to_string())?;
            guard
                .sessions
                .values()
                .filter_map(|active| match active {
                    crate::ActiveSession::Remote(remote) if (remote.check)().is_ok() => Some((
                        remote.host_id.clone(),
                        remote.uri.clone(),
                        Arc::downgrade(remote),
                        guard.space_store().is_some(),
                    )),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let conn = ssh.get_or_connect(&app, &host_id, true, &check).await?;
        let home_dir = conn.transport.home_dir().await.map_err(|e| e.to_string())?;
        let recent_paths =
            config::recent_paths_for_host(&crate::app_data(&app)?, &conn.target.host_id);
        let mut failure = None;
        for (_, uri, prior, mount) in originals
            .into_iter()
            .filter(|(host, _, _, _)| host == &conn.target.host_id)
        {
            let ssh_check = check.clone();
            let storage = storage.clone();
            let both = move || {
                storage()?;
                ssh_check()
            };
            match crate::activation::while_active(
                both.clone(),
                session::open_checked(uri, app.clone(), both, mount, Some((prior, conn.clone()))),
            )
            .await
            {
                Ok(_) => {
                    let _ = app.emit("workspace-changed", ());
                }
                Err(error) => failure = Some(error),
            }
        }
        if let Some(error) = failure {
            return Err(error);
        }
        ssh.require_current(&conn)?;
        Ok(SshConnectResult {
            host_id: conn.target.host_id.clone(),
            host_label: conn.target.label.clone(),
            home_dir,
            latency_ms: conn.latency_ms,
            capabilities: conn.transport.capabilities(),
            recent_paths,
        })
    })
    .await
}

#[tauri::command(async)]
pub(crate) fn ssh_connection_status(
    host_id: String,
    ssh: State<'_, SshState>,
) -> Option<SshConnectionStatusEvent> {
    ssh.status_snapshot(&host_id)
}

#[tauri::command(async)]
pub(crate) fn ssh_challenge_respond(
    response: SshChallengeResponse,
    ssh: State<'_, SshState>,
) -> Result<(), String> {
    ssh.challenges.respond(response)
}

#[tauri::command]
pub(crate) async fn ssh_list_dir(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    path: Option<String>,
    include_hidden: bool,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<RemoteListDirResponse, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_list_dir");
    crate::activation::while_active(&check, async {
        let conn = ssh.get_or_connect(&app, &host_id, false, &check).await?;
        let requested = match path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => p.to_owned(),
            None => conn.transport.home_dir().await.map_err(|e| e.to_string())?,
        };
        let canonical = conn
            .transport
            .canonicalize_dir(&requested)
            .await
            .map_err(|e| e.to_string())?;
        let entries = conn
            .transport
            .list_dir(&canonical, include_hidden)
            .await
            .map_err(|e| e.to_string())?;
        let parent = if canonical == "/" {
            None
        } else {
            Some(
                canonical
                    .rsplit_once('/')
                    .map(|(p, _)| if p.is_empty() { "/" } else { p })
                    .unwrap_or("/")
                    .to_owned(),
            )
        };
        Ok(RemoteListDirResponse {
            path: canonical,
            parent,
            entries,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_mkdir(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    path: String,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<String, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_mkdir");
    crate::activation::while_active(&check, async {
        let conn = ssh.get_or_connect(&app, &host_id, false, &check).await?;
        let normalized = normalize_remote_posix_path(&path).map_err(|e| e.to_string())?;
        conn.transport
            .mkdir(&normalized)
            .await
            .map_err(|e| e.to_string())?;
        Ok(normalized)
    })
    .await
}

#[tauri::command(async)]
pub(crate) fn ssh_known_hosts_list(app: tauri::AppHandle) -> Result<Vec<KnownHostRecord>, String> {
    known_hosts::list_known_hosts(&crate::app_data(&app)?)
}

#[tauri::command(async)]
pub(crate) fn ssh_known_hosts_remove(id: String, app: tauri::AppHandle) -> Result<(), String> {
    known_hosts::remove_known_host(&crate::app_data(&app)?, &id)
}

#[tauri::command(async)]
pub(crate) fn ssh_settings_load(app: tauri::AppHandle) -> Result<SshSettings, String> {
    config::load_settings(&crate::app_data(&app)?)
}

#[tauri::command(async)]
pub(crate) fn ssh_settings_save(
    settings: SshSettings,
    app: tauri::AppHandle,
) -> Result<SshSettings, String> {
    config::save_settings(&crate::app_data(&app)?, settings)
}

#[tauri::command]
pub(crate) async fn ssh_mcp_sync(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<types::SshMcpSyncResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_mcp_sync");
    crate::activation::while_active(&check, async {
        let (local_script, _) = remote_mcp::locate_local_mcp_script(&app)?;
        let conn = ssh.get_or_connect(&app, &host_id, false, &check).await?;
        remote_mcp::sync_remote_mcp(conn.transport.as_ref(), &local_script).await
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_open_terminal(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    host_id: String,
    remote_path: Option<String>,
    app: tauri::AppHandle,
    ssh: State<'_, SshState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_open_terminal");
    crate::activation::while_active(&check, async {
        let app_data = crate::app_data(&app)?;
        let target = config::resolve_target(&app_data, &host_id)?;
        let path = match remote_path
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())
        {
            Some(p) => normalize_remote_posix_path(p).map_err(|e| e.to_string())?,
            None => {
                if let Some(conn) = ssh.get_existing(&target.host_id).await {
                    conn.transport
                        .home_dir()
                        .await
                        .unwrap_or_else(|_| "/".into())
                } else {
                    "/".into()
                }
            }
        };
        check()?;
        remote_terminal::open_remote_terminal(&target, &path)
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_remote_search(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    workspace_id: String,
    query: String,
    app: tauri::AppHandle,
) -> Result<Vec<crate::search::SearchHit>, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_remote_search");
    crate::activation::while_active(&check, async {
        let remote =
            crate::remote_workspace_session(&workspace_id, &app.state::<crate::AppState>())?
                .ok_or("当前工作区不是 SSH 远端工作区")?;
        let cache = crate::cache_path(&app)?;
        remote_search::remote_search(
            remote.transport.as_ref(),
            &remote.remote_root,
            &remote.id,
            &cache,
            &query,
        )
        .await
    })
    .await
}

#[tauri::command]
pub(crate) async fn ssh_open_workspace(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    path: String,
    app: tauri::AppHandle,
) -> Result<crate::storage::Workspace, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_open_workspace");
    let storage = crate::activation::NativeActivations::storage_guard(&app, webview.label());
    let check = move || {
        storage()?;
        check()
    };
    crate::activation::while_active(
        check.clone(),
        session::open_remote_workspace(path, app, check),
    )
    .await
}

#[tauri::command]
pub(crate) async fn ssh_mount_workspace(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    path: String,
    app: tauri::AppHandle,
) -> Result<crate::storage::Workspace, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "ssh_mount_workspace");
    let storage = crate::activation::NativeActivations::storage_guard(&app, webview.label());
    let check = move || {
        storage()?;
        check()
    };
    crate::activation::while_active(
        check.clone(),
        session::mount_remote_workspace(path, app, check),
    )
    .await
}
