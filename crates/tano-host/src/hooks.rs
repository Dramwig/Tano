// SPDX-License-Identifier: Apache-2.0
//! Lifecycle hooks registered by feature crates (such as `tano-native`) so
//! `tano-host` can clean up module state on window destruction or watchdog
//! recovery without knowing about any domain module.

use std::sync::Arc;

pub type WindowDestroyedHook = Arc<dyn Fn(&tauri::Window) + Send + Sync + 'static>;
pub type MainRecoveryHook = Arc<dyn Fn(&tauri::AppHandle) + Send + Sync + 'static>;

#[derive(Default, Clone)]
pub struct HostLifecycleHooks {
    window_destroyed: Vec<WindowDestroyedHook>,
    main_recovery: Vec<MainRecoveryHook>,
}

impl HostLifecycleHooks {
    pub fn push_window_destroyed(&mut self, hook: WindowDestroyedHook) {
        self.window_destroyed.push(hook);
    }

    pub fn push_main_recovery(&mut self, hook: MainRecoveryHook) {
        self.main_recovery.push(hook);
    }

    pub fn run_window_destroyed(&self, window: &tauri::Window) {
        for hook in &self.window_destroyed {
            hook(window);
        }
    }

    pub fn run_main_recovery(&self, app: &tauri::AppHandle) {
        for hook in &self.main_recovery {
            hook(app);
        }
    }
}
