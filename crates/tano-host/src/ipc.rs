// SPDX-License-Identifier: Apache-2.0
//! Modular IPC command registry for `tano-host`.
//!
//! Host features and optional native modules (`storage`, `git`, `mail`, `plans`,
//! `ssh`, `import`, `assistant`, `plugins`, `live-bridge`) register their command
//! groups declaratively. Commands not linked into the current host binary resolve
//! with [`HostError::CapabilityAbsent`] so the frontend degrades gracefully.

use serde::Serialize;
use std::collections::BTreeSet;
use std::sync::Arc;
use tauri::State;

use crate::activation::{ActivationRegistry, CommandBinding, ACTIVATION_HEADER};
use crate::error::HostError;
use crate::window;

pub type InvokeHandler = fn(tauri::ipc::Invoke<tauri::Wry>) -> bool;

/// Declarative native command module registered into [`HostCommandRegistry`].
#[derive(Clone)]
pub struct CommandModule {
    pub id: &'static str,
    pub capabilities: &'static [&'static str],
    pub commands: &'static [&'static str],
    pub matcher: fn(&str) -> bool,
    pub handler: InvokeHandler,
}

#[derive(Clone, Default)]
pub struct HostCommandRegistry {
    modules: Vec<CommandModule>,
    pub(crate) activations: Option<ActivationRegistry>,
}

impl HostCommandRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_module(&mut self, module: CommandModule) {
        assert!(
            self.activations.is_none(),
            "register command modules before binding activations"
        );
        self.modules.push(module);
    }

    pub fn bind_activations(
        &mut self,
        bindings: &[CommandBinding],
        ttl: std::time::Duration,
    ) -> crate::HostResult<ActivationRegistry> {
        if self.activations.is_some() {
            return Err(HostError::Message(
                "Activation bindings already sealed".into(),
            ));
        }
        let mut linked = self.modules.clone();
        #[cfg(feature = "updater")]
        linked.push(CommandModule {
            id: "host.updater",
            capabilities: &["host.updater"],
            commands: HOST_UPDATER_COMMANDS,
            matcher: |cmd| HOST_UPDATER_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                crate::updates::update_status,
                crate::updates::update_check,
                crate::updates::update_download,
                crate::updates::update_install
            ],
        });
        let registry = ActivationRegistry::bind(&linked, bindings, ttl)?;
        self.activations = Some(registry.clone());
        Ok(registry)
    }

    pub fn snapshot(&self, extra_commands: &[&str]) -> HostCapabilitiesSnapshot {
        let mut modules = BTreeSet::new();
        let mut capabilities = BTreeSet::new();
        let mut commands = BTreeSet::new();

        modules.insert("host.window".to_owned());
        capabilities.insert("host.window".to_owned());
        capabilities.insert("host.app-data".to_owned());
        capabilities.insert("host.printing".to_owned());
        commands.insert("host_capabilities".to_owned());
        for cmd in HOST_CORE_COMMANDS {
            commands.insert((*cmd).to_owned());
        }

        #[cfg(desktop)]
        {
            modules.insert("host.watchdog".to_owned());
            modules.insert("host.tray".to_owned());
            modules.insert("host.capture".to_owned());
            capabilities.insert("host.watchdog".to_owned());
            capabilities.insert("host.tray".to_owned());
            capabilities.insert("host.capture".to_owned());
            for cmd in HOST_DESKTOP_COMMANDS {
                commands.insert((*cmd).to_owned());
            }
        }

        #[cfg(feature = "updater")]
        {
            modules.insert("host.updater".to_owned());
            capabilities.insert("host.updater".to_owned());
            for cmd in HOST_UPDATER_COMMANDS {
                commands.insert((*cmd).to_owned());
            }
        }

        if crate::credentials::credentials_available() {
            modules.insert("host.credentials".to_owned());
            capabilities.insert("host.credentials".to_owned());
        }

        for module in &self.modules {
            modules.insert(module.id.to_owned());
            for cap in module.capabilities {
                capabilities.insert((*cap).to_owned());
            }
            for cmd in module.commands {
                commands.insert((*cmd).to_owned());
            }
        }

        for cmd in extra_commands {
            commands.insert((*cmd).to_owned());
        }

        HostCapabilitiesSnapshot {
            host_version: env!("CARGO_PKG_VERSION").to_owned(),
            platform: std::env::consts::OS.to_owned(),
            mobile: cfg!(mobile),
            modules: modules.into_iter().collect(),
            capabilities: capabilities.into_iter().collect(),
            commands: commands.into_iter().collect(),
        }
    }

    pub fn dispatch(
        &self,
        invoke: tauri::ipc::Invoke<tauri::Wry>,
        extra_commands: &'static [&'static str],
        extra_handler: &(impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static),
    ) -> bool {
        let command = invoke.message.command();
        if let Some(activations) = &self.activations {
            if activations.protects(command) {
                let token = invoke
                    .message
                    .headers()
                    .get(ACTIVATION_HEADER)
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or_default();
                if !activations.permits(
                    invoke.message.webview_ref().label(),
                    token,
                    command,
                    |_, _| true,
                ) {
                    invoke.resolver.reject(
                        HostError::CapabilityAbsent(command.to_owned()).to_client_message(),
                    );
                    return true;
                }
            }
        }

        if command == "host_capabilities" {
            let handler: InvokeHandler = tauri::generate_handler![host_capabilities];
            return handler(invoke);
        }

        if let Some(handler) = host_builtin_handler(command) {
            return handler(invoke);
        }

        for module in &self.modules {
            if module.commands.contains(&command) && (module.matcher)(command) {
                return (module.handler)(invoke);
            }
        }

        if extra_commands.contains(&command) {
            return extra_handler(invoke);
        }

        let absent = HostError::CapabilityAbsent(command.to_owned()).to_client_message();
        invoke.resolver.reject(absent);
        true
    }
}

/// Snapshot returned by the `host_capabilities` IPC command so the frontend can
/// inspect which native modules and commands are linked in the running binary.
#[derive(Clone, Debug, Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HostCapabilitiesSnapshot {
    pub host_version: String,
    pub platform: String,
    pub mobile: bool,
    pub modules: Vec<String>,
    pub capabilities: Vec<String>,
    pub commands: Vec<String>,
}

pub struct HostRegistryState {
    pub snapshot: Arc<HostCapabilitiesSnapshot>,
}

#[tauri::command]
pub(crate) fn host_capabilities(state: State<HostRegistryState>) -> HostCapabilitiesSnapshot {
    (*state.snapshot).clone()
}

pub const HOST_CORE_COMMANDS: &[&str] = &[
    "runtime_platform",
    "tab_drag_release",
    "open_external_url",
    "document_print_printers",
    "document_print_preview",
    "document_print_submit",
];

#[cfg(desktop)]
pub const HOST_DESKTOP_COMMANDS: &[&str] = &[
    "main_webview_heartbeat",
    "open_devtools",
    "window_list_descriptors",
    "window_capture_snapshot",
    "window_set_minimize_to_tray",
    "window_hide_to_tray",
];

#[cfg(feature = "updater")]
pub const HOST_UPDATER_COMMANDS: &[&str] = &[
    "update_status",
    "update_check",
    "update_download",
    "update_install",
];

fn host_builtin_handler(command: &str) -> Option<InvokeHandler> {
    #[cfg(desktop)]
    if command == "main_webview_heartbeat" {
        return Some(tauri::generate_handler![
            window::watchdog::main_webview_heartbeat
        ]);
    }
    #[cfg(desktop)]
    if matches!(
        command,
        "open_devtools"
            | "window_list_descriptors"
            | "window_capture_snapshot"
            | "window_set_minimize_to_tray"
            | "window_hide_to_tray"
    ) {
        return Some(tauri::generate_handler![
            window::commands::open_devtools,
            window::capture::window_list_descriptors,
            window::capture::window_capture_snapshot,
            window::tray::window_set_minimize_to_tray,
            window::tray::window_hide_to_tray,
        ]);
    }
    #[cfg(feature = "updater")]
    if matches!(
        command,
        "update_status" | "update_check" | "update_download" | "update_install"
    ) {
        return Some(tauri::generate_handler![
            crate::updates::update_status,
            crate::updates::update_check,
            crate::updates::update_download,
            crate::updates::update_install,
        ]);
    }
    if matches!(
        command,
        "runtime_platform"
            | "tab_drag_release"
            | "open_external_url"
            | "document_print_printers"
            | "document_print_preview"
            | "document_print_submit"
    ) {
        return Some(tauri::generate_handler![
            window::commands::runtime_platform,
            window::commands::tab_drag_release,
            window::commands::open_external_url,
            window::printing::document_print_printers,
            window::printing::document_print_preview,
            window::printing::document_print_submit,
        ]);
    }
    None
}
