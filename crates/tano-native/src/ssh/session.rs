// SPDX-License-Identifier: Apache-2.0
//! Active SSH remote workspace session lifecycle, watcher bridge, and reconnect handling.

use super::{
    config::{self, ResolvedSshTarget},
    storage::{self as remote_storage, AssetCache},
    transport::{RemoteTransport, RemoteWatchEvent, RemoteWatchHandle},
    types::{RemoteConnectionPhase, RemoteTrashMode, SshConnectionStatusEvent},
    uri::{format_remote_workspace_uri, parse_remote_workspace_uri},
    SshState,
};
use crate::{
    app_data, cache_path, session_storage, storage, workspace_lock, ActiveSession, AppState,
};
use std::{
    sync::{atomic::AtomicU64, Arc, Mutex, Weak},
    time::Duration,
};
use tauri::{Emitter, Manager};
use tokio::sync::mpsc;

pub struct RemoteSession {
    pub check: Box<dyn Fn() -> Result<(), String> + Send + Sync>,
    pub id: String,
    pub uri: String,
    pub host_id: String,
    pub host_label: String,
    pub target: ResolvedSshTarget,
    pub remote_root: String,
    pub transport: Arc<dyn RemoteTransport>,
    pub asset_cache: Arc<Mutex<AssetCache>>,
    pub latency_ms: Arc<AtomicU64>,
    pub trash_mode: RemoteTrashMode,
    pub(crate) _lock: Arc<std::fs::File>,
    pub(super) watch_handle: Mutex<Option<RemoteWatchHandle>>,
}

impl RemoteSession {
    pub fn stop_watch(&self) {
        if let Ok(mut guard) = self.watch_handle.lock() {
            if let Some(handle) = guard.take() {
                handle.stop();
            }
        }
    }

    pub fn clear_asset_cache(&self) {
        if let Ok(mut guard) = self.asset_cache.lock() {
            guard.clear();
        }
    }
}

impl Drop for RemoteSession {
    fn drop(&mut self) {
        self.stop_watch();
    }
}

// Keeping the token alive prevents address reuse without retaining the active
// workspace or its OS lock for the duration of remote I/O.
struct Prior(Arc<()>);

fn same_instance<T>(expected: &Weak<T>, current: Option<&Arc<T>>) -> bool {
    current.is_some_and(|value| expected.ptr_eq(&Arc::downgrade(value)))
}

impl Prior {
    fn capture(current: &crate::SessionSlot) -> Self {
        Self(current.incarnation.clone())
    }

    fn verify(&self, current: &crate::SessionSlot) -> Result<(), String> {
        if Arc::ptr_eq(&self.0, &current.incarnation) {
            Ok(())
        } else {
            Err("工作区已切换，已取消此次远程打开".into())
        }
    }
}

pub async fn open_remote_workspace(
    uri_str: String,
    app: tauri::AppHandle,
    check: impl Fn() -> Result<(), String> + Send + Sync + Clone + 'static,
) -> Result<storage::Workspace, String> {
    open_checked(uri_str, app, check, false, None).await
}

pub async fn mount_remote_workspace(
    uri_str: String,
    app: tauri::AppHandle,
    check: impl Fn() -> Result<(), String> + Send + Sync + Clone + 'static,
) -> Result<storage::Workspace, String> {
    open_checked(uri_str, app, check, true, None).await
}

pub(super) async fn open_checked(
    uri_str: String,
    app: tauri::AppHandle,
    check: impl Fn() -> Result<(), String> + Send + Sync + Clone + 'static,
    mount: bool,
    reconnecting: Option<(Weak<RemoteSession>, Arc<super::LiveSshConnection>)>,
) -> Result<storage::Workspace, String> {
    check()?;
    let app_state = app.state::<AppState>();
    let prior = {
        let current = app_state.session.lock().map_err(|e| e.to_string())?;
        if mount && current.space_store().is_none() {
            return Err("请先打开个人空间".into());
        }
        if let Some((expected, _)) = reconnecting.as_ref() {
            let prior = expected.upgrade().ok_or("远程工作区已关闭")?;
            if !matches!(current.get(&prior.id), Some(ActiveSession::Remote(remote)) if Arc::ptr_eq(&prior, remote))
            {
                return Err("工作区已切换，已取消此次远程打开".into());
            }
        }
        Prior::capture(&current)
    };
    let parsed = parse_remote_workspace_uri(&uri_str).map_err(|e| e.to_string())?;
    let ssh_state = app.state::<SshState>();
    // Reconnecting is one operation. Never redial after the user has
    // disconnected the transport established by its first phase.
    let live = match &reconnecting {
        Some((_, live)) => {
            if live.target.host_id != parsed.host_id {
                return Err("SSH 主机已更换".into());
            }
            ssh_state.require_current(&live)?;
            live.clone()
        }
        None => {
            ssh_state
                .get_or_connect(&app, &parsed.host_id, false, &check)
                .await?
        }
    };
    let transport: Arc<dyn RemoteTransport> = Arc::new(live.transport.for_session(check.clone()));

    let canonical_root = transport
        .canonicalize_dir(&parsed.remote_path)
        .await
        .map_err(|e| e.to_string())?;
    let canonical_uri = format_remote_workspace_uri(&live.target.host_id, &canonical_root)
        .map_err(|e| e.to_string())?;

    check()?;
    ssh_state.require_current(&live)?;
    {
        let current = app_state.session.lock().map_err(|e| e.to_string())?;
        prior.verify(&current)?;
    }
    let (id, newly_created) =
        remote_storage::ensure_workspace_identity(transport.as_ref(), &canonical_root).await?;

    // Check window switch guard & reuse lock if reopening the exact same remote workspace.
    let existing_lock = {
        let guard = app_state.session.lock().map_err(|e| e.to_string())?;
        prior.verify(&guard)?;
        if let Some((expected, _)) = &reconnecting {
            if !matches!(guard.get(&id), Some(ActiveSession::Remote(remote)) if same_instance(expected, Some(remote)))
            {
                return Err("远程工作区已更换或卸载".into());
            }
        }
        match guard.get(&id) {
            Some(ActiveSession::Remote(existing)) if existing.uri == canonical_uri => {
                Some((Arc::downgrade(existing), Arc::downgrade(&existing._lock)))
            }
            Some(_) => return Err("远程目录身份与已打开的目录重复".into()),
            None => {
                if !mount
                    && guard.as_ref().is_some()
                    && crate::ipc::workspace::workspace_switch_blocked(&app)
                {
                    return Err("请先关闭此工作区的独立窗口，再切换工作区".into());
                }
                None
            }
        }
    };

    let data = app_data(&app)?;
    let cache = cache_path(&app)?;
    let settings = config::load_settings(&data).unwrap_or_default();

    let mut workspace = remote_storage::remote_scan(
        transport.as_ref(),
        &canonical_root,
        &canonical_uri,
        &live.target.host_id,
        &live.target.label,
        &id,
        &cache,
        Some(live.latency_ms),
    )
    .await?;
    workspace.newly_created = newly_created.then_some(true);

    check()?;
    ssh_state.require_current(&live)?;
    let lock = match &existing_lock {
        Some((_, lock)) => lock.upgrade().ok_or("远程工作区已关闭")?,
        None => Arc::new(workspace_lock::acquire(
            &crate::ipc::workspace::workspace_lock_directory(&app)?,
            &id,
        )?),
    };

    let (watch_tx, mut watch_rx) = mpsc::channel::<RemoteWatchEvent>(16);
    let watch_handle = transport
        .start_watch(
            &canonical_root,
            Duration::from_secs(settings.poll_interval_secs.clamp(2, 60)),
            watch_tx,
        )
        .await
        .ok();

    let asset_cache = Arc::new(Mutex::new(AssetCache::default()));
    let session = Arc::new(RemoteSession {
        check: Box::new(check),
        id,
        uri: canonical_uri,
        host_id: live.target.host_id.clone(),
        host_label: live.target.label.clone(),
        target: live.target.clone(),
        remote_root: canonical_root,
        transport,
        asset_cache,
        latency_ms: Arc::new(AtomicU64::new(live.latency_ms)),
        trash_mode: settings.trash_mode,
        _lock: lock,
        watch_handle: Mutex::new(watch_handle),
    });
    let watching = Arc::downgrade(&session);
    let watching_id = session.id.clone();
    let connection = Arc::downgrade(&live);
    {
        let mut guard = app_state.session.lock().map_err(|e| e.to_string())?;
        prior.verify(&guard)?;
        match (&existing_lock, guard.get(&session.id)) {
            (Some((expected, _)), Some(ActiveSession::Remote(current)))
                if same_instance(expected, Some(current)) =>
            {
                ()
            }
            (None, None) => (),
            _ => return Err("远程工作区已更换或卸载".into()),
        }
        if !mount
            && existing_lock.is_none()
            && guard.as_ref().is_some()
            && crate::ipc::workspace::workspace_switch_blocked(&app)
        {
            return Err("请先关闭此工作区的独立窗口，再切换工作区".into());
        }
        let connections = ssh_state.connections.lock().map_err(|e| e.to_string())?;
        if !same_instance(&connection, connections.get(&session.host_id)) {
            return Err("SSH 连接已更换，已取消此次远程打开".into());
        }
        (session.check)()?;
        session_storage::record(&cache, &workspace)?;
        let _ = config::record_host_connected(&data, &session.host_id, Some(&session.remote_root));
        if let Some(ActiveSession::Remote(existing)) = guard.get(&session.id) {
            existing.stop_watch();
            existing.clear_asset_cache();
        }
        if mount {
            guard.mount(ActiveSession::Remote(session));
        } else {
            crate::ipc::workspace::stop_workspace_plugin_calls(&app);
            guard.install(ActiveSession::Remote(session));
        }
    }
    let emit_app = app.clone();
    let emit_host_id = live.target.host_id.clone();
    let emit_host_label = live.target.label.clone();
    tokio::spawn(async move {
        let mut consecutive_errors = 0u32;
        while let Some(event) = watch_rx.recv().await {
            // A stopped watcher can still have queued events. Check both the
            // session and the live connection, including the reconnect gap.
            let state = emit_app.state::<AppState>();
            let Ok(current) = state.session.lock() else {
                break;
            };
            let Some(ActiveSession::Remote(remote)) = current.get(&watching_id) else {
                break;
            };
            if !same_instance(&watching, Some(remote)) || (remote.check)().is_err() {
                break;
            }
            let ssh = emit_app.state::<SshState>();
            let Ok(connections) = ssh.connections.lock() else {
                break;
            };
            if !same_instance(&connection, connections.get(&emit_host_id)) {
                break;
            }
            match event {
                RemoteWatchEvent::Changed => {
                    consecutive_errors = 0;
                    remote.clear_asset_cache();
                    let _ = emit_app.emit("workspace-changed", ());
                }
                RemoteWatchEvent::Error(err) => {
                    consecutive_errors = consecutive_errors.saturating_add(1);
                    if consecutive_errors >= 2 {
                        if ssh
                            .emit_status(
                                &emit_app,
                                SshConnectionStatusEvent {
                                    host_id: emit_host_id.clone(),
                                    host_label: emit_host_label.clone(),
                                    status: RemoteConnectionPhase::Disconnected,
                                    latency_ms: None,
                                    error: Some(err.clone()),
                                    capabilities: None,
                                },
                                &*remote.check,
                            )
                            .is_err()
                        {
                            break;
                        }
                        let _ = emit_app.emit("workspace-watch-error", err);
                    }
                }
            }
        }
    });

    Ok(workspace)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local(root: &std::path::Path, id: &str) -> ActiveSession {
        ActiveSession::Local(crate::Session {
            mode: crate::SessionMode::Managed,
            root: root.to_owned(),
            id: id.to_owned(),
            root_key: storage::native_key(root),
            _watcher: notify::recommended_watcher(|_: notify::Result<notify::Event>| {}).unwrap(),
            _lock: workspace_lock::acquire(root, id).unwrap(),
        })
    }

    #[test]
    fn pending_remote_open_rejects_same_local_workspace_reopened() {
        let temp = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let state = AppState::default();
        let mut slot = state.session.lock().unwrap();
        slot.install(local(temp.path(), &id));
        let prior = Prior::capture(&slot);
        prior.verify(&slot).unwrap();
        drop(slot.take());
        // The pending open must not keep the old OS lock alive.
        slot.install(local(temp.path(), &id));
        assert!(prior.verify(&slot).is_err());
        assert_eq!(slot.as_ref().unwrap().id(), id);
    }

    #[test]
    fn pending_remote_open_rejects_empty_after_intervening_local_session() {
        let temp = tempfile::tempdir().unwrap();
        let state = AppState::default();
        let mut slot = state.session.lock().unwrap();
        let prior = Prior::capture(&slot);
        prior.verify(&slot).unwrap();
        slot.install(local(temp.path(), &uuid::Uuid::new_v4().to_string()));
        assert!(prior.verify(&slot).is_err());
        drop(slot.take());
        assert!(slot.as_ref().is_none());
        assert!(prior.verify(&slot).is_err());
        Prior::capture(&slot).verify(&slot).unwrap();
    }

    #[test]
    fn same_uri_reconnect_keeps_os_lock_until_last_session_drops() {
        let temp = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let old = Arc::new(workspace_lock::acquire(temp.path(), &id).unwrap());
        let pending = Arc::downgrade(&old);
        let replacement = pending.upgrade().unwrap();
        drop(old);
        assert!(workspace_lock::acquire(temp.path(), &id).is_err());
        drop(replacement);
        assert!(pending.upgrade().is_none());
        assert!(workspace_lock::acquire(temp.path(), &id).is_ok());
    }

    #[test]
    fn late_event_and_losing_open_cannot_match_replacement_even_for_same_uri() {
        let original = Arc::new("ssh://fixture/root");
        let captured = Arc::downgrade(&original);
        let replacement = Arc::new(*original);
        assert!(same_instance(&captured, Some(&original)));
        assert!(!same_instance(&captured, None));
        assert!(!same_instance(&captured, Some(&replacement)));
        drop(original);
        assert!(!same_instance(&captured, Some(&replacement)));
    }
}
