// SPDX-License-Identifier: Apache-2.0
//! Link-time product policy plus native activation records. No WebView can
//! supply a scope, command list, generation, approval bit or target window.
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::Duration,
};
use tano_host::{
    activation::{
        ActivationLease, ActivationRegistry, ApprovedActivation, CommandBinding, Retirement,
    },
    CommandModule, HostBuilder, HostError,
};
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

pub const TTL: Duration = Duration::from_secs(300);

#[derive(Clone, Copy)]
pub struct FactoryActivation {
    pub binding: CommandBinding,
    /// Required native providers, in the same product, window and scope.
    /// Providers must precede their consumers in the factory policy.
    pub requires: &'static [&'static str],
    /// Only used on hosts which have not committed a device profile.
    pub legacy_enabled: bool,
    pub distro_id: &'static str,
    pub suites: &'static [&'static str],
    pub window: &'static str,
    pub scope: &'static str,
    pub description: &'static str,
}

#[derive(Default)]
struct Decisions {
    active: HashSet<&'static str>,
    pending: HashMap<&'static str, uuid::Uuid>,
    revoked: HashSet<&'static str>,
}

#[derive(Clone)]
pub struct NativeActivations {
    policy: &'static [FactoryActivation],
    registry: ActivationRegistry,
    decisions: Arc<Mutex<Decisions>>,
}

fn absent(cmd: &str) -> String {
    HostError::CapabilityAbsent(cmd.into()).to_client_message()
}

/// Capture the *original* invocation's lease. A blocked operation must never
/// pick up a subsequent generation's authorization after it wakes.
pub(crate) fn operation_guard(
    webview: &Webview,
    request: &tauri::ipc::Request<'_>,
    command: &'static str,
) -> impl Fn() -> Result<(), String> + Clone + Send + Sync + 'static {
    let registry = webview
        .try_state::<NativeActivations>()
        .map(|state| state.registry.clone());
    let window = webview.label().to_owned();
    let token = request
        .headers()
        .get(tano_host::activation::ACTIVATION_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    move || {
        if registry.as_ref().is_some_and(|r| {
            r.protects(command) && !r.permits(&window, &token, command, |_, _| true)
        }) {
            return Err(absent(command));
        }
        Ok(())
    }
}

/// Drop cancellable network futures when the initiating lease is retired.
/// The check also runs before the first poll, after scheduling delays.
#[cfg(any(
    feature = "plugins",
    feature = "import",
    feature = "git",
    feature = "ssh",
    feature = "plans",
    feature = "mail",
    feature = "models-extensions",
    feature = "agent-harness"
))]
pub(crate) async fn while_active<T>(
    check: impl Fn() -> Result<(), String>,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::pin!(work);
    // A socket may wake the task between timer ticks. Re-check before
    // polling the resumed operation, not just after it has produced output.
    let guarded = std::future::poll_fn(|cx| {
        if let Err(error) = check() {
            return std::task::Poll::Ready(Err(error));
        }
        std::future::Future::poll(work.as_mut(), cx)
    });
    tokio::pin!(guarded);
    loop {
        check()?;
        tokio::select! {
            result = &mut guarded => { check()?; return result; }
            _ = tokio::time::sleep(Duration::from_millis(25)) => {}
        }
    }
}

#[cfg(all(test, feature = "mail"))]
mod cancellation_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn retirement_before_wakeup_does_not_run_a_continuation() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let live = Arc::new(AtomicBool::new(true));
        let resumed = Arc::new(AtomicBool::new(false));
        let (started, pending) = tokio::sync::oneshot::channel();
        let (wake, wait) = tokio::sync::oneshot::channel();
        let before = live.clone();
        let after = resumed.clone();
        let task = tokio::spawn(async move {
            while_active(
                move || {
                    before
                        .load(Ordering::SeqCst)
                        .then_some(())
                        .ok_or_else(|| "retired".to_string())
                },
                async move {
                    started.send(()).unwrap();
                    wait.await.unwrap();
                    after.store(true, Ordering::SeqCst);
                    Ok(())
                },
            )
            .await
        });
        pending.await.unwrap();
        live.store(false, Ordering::SeqCst);
        wake.send(()).unwrap();
        assert_eq!(task.await.unwrap(), Err("retired".into()));
        assert!(!resumed.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn retirement_drops_a_stalled_loopback_operation_without_reusing_its_generation() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        const GROUP: &str = "test.network";
        const COMMAND: &str = "test_request";
        let mut host = HostBuilder::new().register_module(CommandModule {
            id: GROUP,
            capabilities: &[GROUP],
            commands: &[COMMAND],
            matcher: |command| command == COMMAND,
            handler: tauri::generate_handler![],
        });
        let registry = host
            .bind_activations(
                &[CommandBinding {
                    module_id: "test.mail",
                    groups: &[GROUP],
                }],
                Duration::from_secs(5),
            )
            .unwrap();
        let approval = || ApprovedActivation {
            module_id: "test.mail".into(),
            scope: "fixture".into(),
            window: "main".into(),
            config: serde_json::Value::Null,
        };
        let old = registry.issue(approval()).unwrap();
        let captured = registry.clone();
        let token = old.token.clone();
        let check = move || {
            if captured.permits("main", &token, COMMAND, |_, _| true) {
                Ok(())
            } else {
                Err("retired".to_owned())
            }
        };
        let work = async move {
            let mut client = tokio::net::TcpStream::connect(address)
                .await
                .map_err(|e| e.to_string())?;
            client
                .write_all(b"request")
                .await
                .map_err(|e| e.to_string())?;
            let mut response = [0; 1];
            client
                .read_exact(&mut response)
                .await
                .map_err(|e| e.to_string())?;
            Ok(())
        };
        let task = tokio::spawn(async move { while_active(check, work).await });
        let (mut peer, _) = listener.accept().await.unwrap();
        let mut request = [0; 7];
        peer.read_exact(&mut request).await.unwrap();
        assert_eq!(&request, b"request");
        registry.release("main", &old.token).unwrap();
        let replacement = registry.issue(approval()).unwrap();
        assert_ne!(old.generation, replacement.generation);
        assert!(registry.permits("main", &replacement.token, COMMAND, |_, _| true));
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), task)
                .await
                .unwrap()
                .unwrap(),
            Err("retired".into())
        );
        let mut byte = [0; 1];
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(2), peer.read(&mut byte))
                .await
                .unwrap()
                .unwrap(),
            0
        );
    }
}

impl NativeActivations {
    /// Assets and remote workspace open also require the current storage
    /// generation. The window comes from the native request context.
    #[cfg(feature = "storage")]
    pub(crate) fn storage_guard(
        app: &AppHandle,
        window: &str,
    ) -> impl Fn() -> Result<(), String> + Clone + Send + Sync + 'static {
        let registry = app
            .try_state::<NativeActivations>()
            .map(|s| s.registry.clone())
            .filter(|r| r.protects("open_workspace"));
        let window = window.to_owned();
        let generation = registry
            .as_ref()
            .and_then(|r| r.window_generation(&window, "open_workspace"));
        move || {
            if registry.as_ref().is_some_and(|r| {
                generation.is_none() || generation != r.window_generation(&window, "open_workspace")
            }) {
                return Err(absent("open_workspace"));
            }
            Ok(())
        }
    }

    #[cfg(feature = "ssh")]
    pub(crate) fn protects(&self, command: &str) -> bool {
        self.registry.protects(command)
    }
    /// Profiles can withhold an existing factory activation, never issue one.
    /// Read the actual CAS head, not an event payload supplied by a WebView.
    pub(crate) fn profile_changed(&self, app: &AppHandle, distro: &str) {
        let Ok(mut d) = self.decisions.lock() else {
            return;
        };
        for &p in self.policy.iter().filter(|p| p.distro_id == distro) {
            let id = p.binding.module_id;
            d.pending.remove(id);
            if !matches!(crate::profiles::selection(app, p), Ok((_, true))) {
                d.revoked.insert(id);
                if persist_denial(app, p).is_err() {
                    eprintln!("无法保存原生模块停用记录：{id}");
                }
                if let Ok(retired) = self.registry.revoke_module(id) {
                    for item in retired {
                        self.cleanup(app, &mut d, item);
                    }
                }
            }
        }
    }

    pub fn bind(
        host: &mut HostBuilder,
        policy: &'static [FactoryActivation],
    ) -> Result<Self, String> {
        #[cfg(all(windows, feature = "readonly-transport"))]
        {
            *host = std::mem::take(host).register_module(crate::readonly::desktop::commands());
        }
        let mut ids = HashSet::new();
        for (index, p) in policy.iter().enumerate() {
            if p.requires.iter().any(|required| {
                !policy[..index].iter().any(|provider| {
                    provider.binding.module_id == *required
                        && provider.window == p.window
                        && provider.distro_id == p.distro_id
                        && provider.scope == p.scope
                })
            }) || p.window.is_empty()
                || p.scope.is_empty()
                || p.description.is_empty()
                || !ids.insert(p.binding.module_id)
                || !p
                    .binding
                    .module_id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
            {
                return Err(absent("invalid product policy"));
            }
        }
        #[cfg(feature = "models")]
        if policy
            .iter()
            .any(|p| p.binding.groups.contains(&"native.document-models"))
        {
            use crate::models::document;
            const COMMANDS: &[&str] = &[
                "document_models_authorize",
                "document_models_forget",
                "document_models_cancel",
                "document_models_complete",
            ];
            *host = std::mem::take(host).register_module(CommandModule {
                id: "native.document-models",
                capabilities: &["native.document-models"],
                commands: COMMANDS,
                matcher: |cmd| COMMANDS.contains(&cmd),
                handler: tauri::generate_handler![
                    document::document_models_authorize,
                    document::document_models_forget,
                    document::document_models_cancel,
                    document::document_models_complete
                ],
            });
        }
        *host = std::mem::take(host).register_module(CommandModule {
            id: "native.activation",
            capabilities: &["native.activation"],
            commands: &[
                "host_claim_activation",
                "host_release_activation",
                "host_renew_activation",
            ],
            matcher: |cmd| {
                matches!(
                    cmd,
                    "host_claim_activation" | "host_release_activation" | "host_renew_activation"
                )
            },
            handler: tauri::generate_handler![
                host_claim_activation,
                host_release_activation,
                host_renew_activation
            ],
        });
        *host = std::mem::take(host).register_module(CommandModule {
            id: "native.profiles",
            capabilities: &["native.profiles"],
            commands: &["host_profile_store"],
            matcher: |cmd| cmd == "host_profile_store",
            handler: tauri::generate_handler![crate::profiles::host_profile_store],
        });
        let registry =
            host.bind_activations(&policy.iter().map(|p| p.binding).collect::<Vec<_>>(), TTL)?;
        Ok(Self {
            policy,
            registry,
            decisions: Default::default(),
        })
    }

    fn policy_for(&self, window: &str, module: &str) -> Result<FactoryActivation, String> {
        self.policy
            .iter()
            .copied()
            .find(|p| p.window == window && p.binding.module_id == module)
            .ok_or_else(|| absent("host_claim_activation"))
    }

    fn cleanup(&self, app: &AppHandle, d: &mut Decisions, retired: Retirement) {
        let Ok(p) = self.policy_for(&retired.window, &retired.module_id) else {
            return;
        };
        d.active.remove(p.binding.module_id);
        if !retired.last_holder {
            return;
        }
        // A provider's retirement cancels pending claims and all consumers
        // of that generation, even if the frontend has not observed a CAS yet.
        for child in self
            .policy
            .iter()
            .filter(|c| c.requires.contains(&p.binding.module_id))
        {
            let id = child.binding.module_id;
            d.pending.remove(id);
            if let Ok(retired) = self.registry.revoke_module(id) {
                for item in retired {
                    self.cleanup(app, d, item);
                }
            }
        }
        for &group in p.binding.groups {
            match group {
                #[cfg(feature = "models")]
                "native.document-models" => app
                    .state::<crate::models::document::DocumentModels>()
                    .0
                    .close(&retired.window),
                "host.updater" => app.state::<tano_host::updates::UpdateState>().retire(),
                #[cfg(feature = "storage")]
                "native.storage" => {
                    crate::ipc::workspace::stop_workspace_plugin_calls(app);
                    let state = app.state::<crate::AppState>();
                    let mut session = state.session.lock().unwrap_or_else(|p| p.into_inner());
                    session.take();
                }
                #[cfg(feature = "plugins")]
                "native.plugins" => app
                    .state::<crate::plugin_native::PluginNativeState>()
                    .stop_window(&retired.window),
                #[cfg(feature = "import")]
                "native.import" => crate::import_connections::retire(),
                #[cfg(all(desktop, feature = "terminal"))]
                "native.terminal" => app.state::<crate::terminal::TerminalState>().kill_all(),
                #[cfg(all(desktop, feature = "browser"))]
                "native.browser" => app.state::<crate::browser::BrowserState>().close_all(app),
                #[cfg(feature = "execution")]
                "native.execution" => app.state::<crate::execution::ExecutionState>().cancel_all(),
                #[cfg(feature = "model-gateway")]
                "native.model-gateway" => app.state::<crate::model_gateway::GatewayState>().close(),
                #[cfg(feature = "agent-harness")]
                "native.agent-harness" => app
                    .state::<crate::assistant::AssistantState>()
                    .stop_window(&retired.window),
                #[cfg(feature = "models-extensions")]
                "native.models-extensions" => app
                    .state::<crate::assistant::CatalogState>()
                    .stop_window(&retired.window),
                #[cfg(feature = "ssh")]
                "native.ssh" => app.state::<crate::ssh::SshState>().retire(app),
                #[cfg(feature = "mail")]
                "native.mail" => app.state::<crate::mail::MailState>().retire(),
                #[cfg(feature = "agent-gateway")]
                "native.live-bridge" => {
                    app.state::<crate::live_bridge::LiveBridgeState>().cleanup()
                }
                _ => {}
            }
        }
    }

    fn retire_window(&self, app: &AppHandle, window: &str) {
        #[cfg(all(windows, feature = "readonly-transport"))]
        app.state::<crate::readonly::desktop::Transport>()
            .close(window);
        if let Ok(mut d) = self.decisions.lock() {
            d.pending
                .retain(|id, _| self.policy_for(window, id).is_err());
            if let Ok(retired) = self.registry.revoke_window(window) {
                for item in retired {
                    self.cleanup(app, &mut d, item);
                }
            }
        }
    }

    fn reap(&self, app: &AppHandle) {
        #[cfg(all(windows, feature = "readonly-transport"))]
        app.state::<crate::readonly::desktop::Transport>().expire();
        if let Ok(mut d) = self.decisions.lock() {
            if let Ok(retired) = self.registry.expire() {
                for item in retired {
                    if let Ok(p) = self.policy_for(&item.window, &item.module_id) {
                        d.revoked.insert(p.binding.module_id);
                    }
                    self.cleanup(app, &mut d, item);
                }
            }
        }
    }
}

fn disabled_marker(app: &AppHandle, p: FactoryActivation) -> Result<std::path::PathBuf, String> {
    Ok(crate::app_data(app)?
        .join("activation")
        .join(format!("{}.disabled", p.binding.module_id)))
}

#[tauri::command(async)]
fn host_claim_activation(
    app: AppHandle,
    webview: Webview,
    state: State<'_, NativeActivations>,
    module_id: String,
) -> Result<ActivationLease, String> {
    let p = state.policy_for(webview.label(), &module_id)?;
    let id = p.binding.module_id;
    let marker = disabled_marker(&app, p)?;
    let nonce = uuid::Uuid::new_v4();
    let (head, needs_confirmation) = {
        let mut d = state.decisions.lock().map_err(|_| absent(id))?;
        if d.pending.contains_key(id)
            || d.active.contains(id)
            || p.requires.iter().any(|id| !d.active.contains(id))
        {
            return Err(absent(id));
        }
        let (head, enabled) = crate::profiles::selection(&app, p)?;
        let confirm =
            !enabled || d.revoked.contains(id) || marker.try_exists().map_err(|_| absent(id))?;
        d.pending.insert(id, nonce);
        (head, confirm)
    };
    let accepted = !needs_confirmation
        || app
            .dialog()
            .message(format!(
                "是否重新启用以下模块？\n{}\n{}\n作用域：{}",
                id, p.description, p.scope
            ))
            .title("同页 · 原生模块授权")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "重新启用".into(),
                "取消".into(),
            ))
            .blocking_show();
    let mut d = state.decisions.lock().map_err(|_| absent(id))?;
    // A concurrent navigation or window loss invalidates the approval.
    if d.pending.get(id) != Some(&nonce) {
        return Err(absent(id));
    }
    d.pending.remove(id);
    if !accepted || crate::profiles::selection(&app, p)?.0 != head {
        return Err(absent(id));
    }
    let lease = state.registry.issue_requiring(
        ApprovedActivation {
            module_id,
            scope: p.scope.into(),
            window: p.window.into(),
            config: serde_json::Value::Null,
        },
        p.requires,
    )?;
    let result = (|| -> Result<(), String> {
        #[cfg(feature = "agent-gateway")]
        if p.binding.groups.contains(&"native.live-bridge") {
            crate::live_bridge::start(app.clone())?;
        }
        if needs_confirmation {
            match std::fs::remove_file(&marker) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(absent(id)),
            }
        }
        Ok(())
    })();
    if let Err(error) = result {
        let retired = state.registry.release(p.window, &lease.token)?;
        state.cleanup(&app, &mut d, retired);
        return Err(error);
    }
    d.revoked.remove(id);
    d.active.insert(id);
    Ok(lease)
}

#[tauri::command]
fn host_renew_activation(
    webview: Webview,
    state: State<'_, NativeActivations>,
    token: String,
) -> Result<ActivationLease, String> {
    Ok(state.registry.renew(webview.label(), &token)?)
}

#[tauri::command(async)]
fn host_release_activation(
    app: AppHandle,
    webview: Webview,
    state: State<'_, NativeActivations>,
    token: String,
) -> Result<(), String> {
    let mut d = state.decisions.lock().map_err(|_| absent("release"))?;
    let retired = state.registry.release(webview.label(), &token)?;
    let p = state.policy_for(webview.label(), &retired.module_id)?;
    d.revoked.insert(p.binding.module_id);
    state.cleanup(&app, &mut d, retired);
    persist_denial(&app, p)
}

fn persist_denial(app: &AppHandle, p: FactoryActivation) -> Result<(), String> {
    let marker = disabled_marker(app, p)?;
    std::fs::create_dir_all(marker.parent().unwrap()).map_err(|e| e.to_string())?;
    // Store a denial only. Never write a token or an approval into a profile.
    match std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(marker)
    {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub(crate) fn attach(
    builder: tauri::Builder<tauri::Wry>,
    state: NativeActivations,
) -> tauri::Builder<tauri::Wry> {
    use tauri::{webview::PageLoadEvent, RunEvent, WindowEvent};
    #[cfg(feature = "models")]
    let builder = builder.manage(crate::models::document::DocumentModels::default());
    #[cfg(all(windows, feature = "readonly-transport"))]
    let builder = builder.manage(crate::readonly::desktop::Transport::default());
    let (stop, stopped) = std::sync::mpsc::channel::<()>();
    builder.manage(state).plugin(
        tauri::plugin::Builder::<tauri::Wry, ()>::new("tano-activations")
            .setup(move |app, _| {
                let app = app.clone();
                std::thread::Builder::new()
                    .name("tano-activation-expiry".into())
                    .spawn(move || {
                        while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
                            stopped.recv_timeout(Duration::from_secs(1))
                        {
                            app.state::<NativeActivations>().reap(&app);
                        }
                    })?;
                Ok(())
            })
            .on_page_load(|webview, event| {
                if event.event() == PageLoadEvent::Started {
                    webview
                        .state::<NativeActivations>()
                        .retire_window(webview.app_handle(), webview.label());
                }
            })
            .on_event(move |app, event| match event {
                RunEvent::WindowEvent {
                    label,
                    event: WindowEvent::Destroyed,
                    ..
                } => app.state::<NativeActivations>().retire_window(app, label),
                RunEvent::Exit => {
                    let _ = stop.send(());
                    let state = app.state::<NativeActivations>();
                    for p in state.policy {
                        state.retire_window(app, p.window)
                    }
                }
                _ => {}
            })
            .build(),
    )
}

#[cfg(all(test, feature = "mail"))]
mod tests {
    use super::*;
    const POLICY: &[FactoryActivation] = &[FactoryActivation {
        binding: CommandBinding {
            module_id: "test.mail",
            groups: &["native.mail"],
        },
        requires: &[],
        legacy_enabled: true,
        description: "test",
        distro_id: "test",
        suites: &[],
        window: "main",
        scope: "factory",
    }];
    #[test]
    fn dependencies_must_be_known_and_topologically_ordered() {
        const BAD: &[FactoryActivation] = &[FactoryActivation {
            requires: &["test.mail"],
            ..POLICY[0]
        }];
        const MISSING: &[FactoryActivation] = &[FactoryActivation {
            requires: &["test.other"],
            ..POLICY[0]
        }];
        for policy in [BAD, MISSING] {
            assert!(
                NativeActivations::bind(&mut crate::registered_host_builder(), policy).is_err()
            );
        }
    }
    #[test]
    fn only_registered_window_and_linked_commands_can_receive_the_activation() {
        let mut host = crate::registered_host_builder();
        let state = NativeActivations::bind(&mut host, POLICY).unwrap();
        assert!(state.policy_for("main", "test.mail").is_ok());
        assert!(state.policy_for("other", "test.mail").is_err());
        assert!(state.policy_for("main", "test.unregistered").is_err());
        assert!(state.registry.protects("mail_send"));
        assert!(!state.registry.permits("main", "", "mail_send", |_, _| true));
        assert!(!state.registry.protects("host_capabilities"));
        assert!(host
            .snapshot(&[])
            .commands
            .iter()
            .any(|cmd| cmd == "host_claim_activation"));
    }
}
