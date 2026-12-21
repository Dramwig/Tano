// SPDX-License-Identifier: Apache-2.0
//! `tano-host`: Minimal Tano workbench host runtime (ADR 0003 D5 / W5).
//!
//! Owns windows, auxiliary windows, tray, watchdog, printing, capture,
//! modular IPC command registration, application data directory, OS credential
//! storage, and updater wiring — with zero dependency on workspace files,
//! SQLite, Git, mail, plans, SSH, or assistant modules.

pub mod activation;
pub mod app_data;
pub mod credentials;
pub mod error;
pub mod hooks;
pub mod ipc;
#[cfg(feature = "updater")]
pub mod updates;
pub mod window;

pub use app_data::app_data;
pub use error::{HostError, HostResult, CAPABILITY_ABSENT_PREFIX};
pub use hooks::{HostLifecycleHooks, MainRecoveryHook, WindowDestroyedHook};
pub use ipc::{CommandModule, HostCapabilitiesSnapshot, HostCommandRegistry, HostRegistryState};
#[cfg(desktop)]
pub use window::auxiliary as auxiliary_windows;
pub use window::printing;
#[cfg(desktop)]
pub use window::tray as window_tray;

use std::sync::Arc;
#[cfg(desktop)]
use tauri::Manager;

/// Builder for composing `tano-host` with optional native command modules and
/// window lifecycle hooks.
#[derive(Default)]
pub struct HostBuilder {
    registry: HostCommandRegistry,
    hooks: HostLifecycleHooks,
}

impl HostBuilder {
    /// Installs a fixed product-owned mapping after all optional groups are linked.
    pub fn bind_activations(
        &mut self,
        bindings: &[activation::CommandBinding],
        ttl: std::time::Duration,
    ) -> HostResult<activation::ActivationRegistry> {
        self.registry.bind_activations(bindings, ttl)
    }

    pub fn new() -> Self {
        Self::default()
    }

    /// Register a modular IPC command group (e.g. from `tano-native` features).
    pub fn register_module(mut self, module: CommandModule) -> Self {
        self.registry.register_module(module);
        self
    }

    /// Register a callback invoked when any Tauri window is destroyed.
    pub fn on_window_destroyed(
        mut self,
        hook: impl Fn(&tauri::Window) + Send + Sync + 'static,
    ) -> Self {
        self.hooks.push_window_destroyed(Arc::new(hook));
        self
    }

    /// Register a callback invoked before the watchdog reloads the main WebView.
    pub fn on_main_recovery(
        mut self,
        hook: impl Fn(&tauri::AppHandle) + Send + Sync + 'static,
    ) -> Self {
        self.hooks.push_main_recovery(Arc::new(hook));
        self
    }

    /// Inspect the declarative capabilities and IPC commands registered into this builder.
    pub fn snapshot(&self, extra_commands: &[&str]) -> HostCapabilitiesSnapshot {
        self.registry.snapshot(extra_commands)
    }

    /// Configure a `tauri::Builder` with `tano-host` and all registered modules.
    pub fn configure(self, builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
        self.configure_with_commands(builder, &[], |_| false)
    }

    /// Configure a `tauri::Builder` with `tano-host`, registered modules, and
    /// application-specific commands (e.g. `startup_ready`, `shell_take_workspace`).
    pub fn configure_with_commands(
        self,
        builder: tauri::Builder<tauri::Wry>,
        commands: &'static [&'static str],
        extra: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
    ) -> tauri::Builder<tauri::Wry> {
        let snapshot = Arc::new(self.registry.snapshot(commands));
        let registry = self.registry;
        let hooks = self.hooks;

        #[cfg(all(desktop, feature = "updater"))]
        let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
        #[cfg(desktop)]
        let builder = builder.plugin(window::watchdog::plugin());
        #[cfg(desktop)]
        let builder = builder.manage(window::tray::TrayState::default());
        #[cfg(feature = "updater")]
        let builder = builder.manage(updates::UpdateState::new(registry.activations.clone()));

        let event_hooks = hooks.clone();
        builder
            .plugin(tauri_plugin_dialog::init())
            .plugin(tauri_plugin_opener::init())
            .plugin(tauri_plugin_fs::init())
            .manage(hooks)
            .manage(HostRegistryState { snapshot })
            .on_window_event(move |window, event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    event_hooks.run_window_destroyed(window);
                    #[cfg(desktop)]
                    if window.label() == "main" {
                        window::tray::remove_tray(window.app_handle());
                    }
                }
            })
            .invoke_handler(move |invoke| registry.dispatch(invoke, commands, &extra))
    }
}

/// Configure a minimal `tano-host`-only Tauri application (L0 + L1 base host).
pub fn configure(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    HostBuilder::new().configure(builder)
}

/// Configure a minimal `tano-host`-only Tauri application with extra app commands.
pub fn configure_with_commands(
    builder: tauri::Builder<tauri::Wry>,
    commands: &'static [&'static str],
    extra: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> tauri::Builder<tauri::Wry> {
    HostBuilder::new().configure_with_commands(builder, commands, extra)
}
