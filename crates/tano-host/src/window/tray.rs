// SPDX-License-Identifier: Apache-2.0
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow,
};

pub(crate) const TRAY_ID: &str = "tano-tray";
const MENU_SHOW_ID: &str = "tano-tray-show";
const MENU_QUIT_ID: &str = "tano-tray-quit";
const DEFAULT_SHOW_LABEL: &str = "显示主窗口";
const DEFAULT_QUIT_LABEL: &str = "退出同页";
const DEFAULT_TOOLTIP: &str = "Tano / 同页";

#[derive(Debug, Default)]
struct TrayInner {
    enabled: bool,
    hidden_to_tray: bool,
    show_label: String,
    quit_label: String,
}

impl TrayInner {
    fn normalized_label(label: Option<String>, fallback: &str) -> String {
        match label {
            Some(value) if !value.trim().is_empty() => value.trim().chars().take(64).collect(),
            _ => fallback.to_owned(),
        }
    }

    fn configure(
        &mut self,
        enabled: bool,
        show_label: Option<String>,
        quit_label: Option<String>,
    ) -> (String, String, bool) {
        self.enabled = enabled;
        self.show_label = Self::normalized_label(
            show_label.or_else(|| (!self.show_label.is_empty()).then(|| self.show_label.clone())),
            DEFAULT_SHOW_LABEL,
        );
        self.quit_label = Self::normalized_label(
            quit_label.or_else(|| (!self.quit_label.is_empty()).then(|| self.quit_label.clone())),
            DEFAULT_QUIT_LABEL,
        );
        let should_restore = !enabled && self.hidden_to_tray;
        if should_restore {
            self.hidden_to_tray = false;
        }
        (
            self.show_label.clone(),
            self.quit_label.clone(),
            should_restore,
        )
    }

    fn labels(&self) -> (String, String) {
        (
            if self.show_label.is_empty() {
                DEFAULT_SHOW_LABEL.to_owned()
            } else {
                self.show_label.clone()
            },
            if self.quit_label.is_empty() {
                DEFAULT_QUIT_LABEL.to_owned()
            } else {
                self.quit_label.clone()
            },
        )
    }
}

#[derive(Default)]
pub(crate) struct TrayState {
    inner: Mutex<TrayInner>,
}

pub fn is_hidden_to_tray(app: &AppHandle) -> bool {
    app.try_state::<TrayState>()
        .and_then(|state| state.inner.lock().ok().map(|guard| guard.hidden_to_tray))
        .unwrap_or(false)
}

pub fn restore_main(app: &AppHandle) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.hidden_to_tray = false;
        }
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub(crate) fn remove_tray(app: &AppHandle) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.hidden_to_tray = false;
        }
    }
    let _ = app.remove_tray_by_id(TRAY_ID);
}

fn ensure_tray(app: &AppHandle, show_label: &str, quit_label: &str) -> Result<(), String> {
    let show_item = MenuItem::with_id(app, MENU_SHOW_ID, show_label, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, quit_label, true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let menu =
        Menu::with_items(app, &[&show_item, &quit_item]).map_err(|error| error.to_string())?;

    if let Some(existing) = app.tray_by_id(TRAY_ID) {
        existing
            .set_menu(Some(menu))
            .map_err(|error| error.to_string())?;
        return Ok(());
    }

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip(DEFAULT_TOOLTIP)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_SHOW_ID => restore_main(app),
            MENU_QUIT_ID => {
                if let Some(state) = app.try_state::<TrayState>() {
                    if let Ok(mut guard) = state.inner.lock() {
                        guard.hidden_to_tray = false;
                    }
                }
                if app.get_webview_window("main").is_some() {
                    let _ = app.emit_to("main", "tano:tray-quit", ());
                } else {
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => restore_main(tray.app_handle()),
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app).map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn window_set_minimize_to_tray(
    app: AppHandle,
    enabled: bool,
    show_label: Option<String>,
    quit_label: Option<String>,
) -> Result<(), String> {
    let (show_text, quit_text, should_restore) = {
        let state = app.state::<TrayState>();
        let mut guard = state.inner.lock().map_err(|error| error.to_string())?;
        guard.configure(enabled, show_label, quit_label)
    };
    if enabled {
        ensure_tray(&app, &show_text, &quit_text)?;
    } else {
        let _ = app.remove_tray_by_id(TRAY_ID);
        if should_restore {
            restore_main(&app);
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn window_hide_to_tray(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口支持最小化到系统托盘".into());
    }
    let (show_text, quit_text) = {
        let state = app.state::<TrayState>();
        let guard = state.inner.lock().map_err(|error| error.to_string())?;
        guard.labels()
    };
    ensure_tray(&app, &show_text, &quit_text)?;
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.inner.lock() {
            guard.hidden_to_tray = true;
        }
    }
    window.hide().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_inner_normalizes_labels_and_restores_when_disabled() {
        let mut inner = TrayInner::default();
        let (show, quit, restore) = inner.configure(true, Some("  Show Tano  ".into()), None);
        assert_eq!(show, "Show Tano");
        assert_eq!(quit, DEFAULT_QUIT_LABEL);
        assert!(!restore);

        inner.hidden_to_tray = true;
        let (show, quit, restore) = inner.configure(false, None, Some("Quit Tano".into()));
        assert_eq!(show, "Show Tano");
        assert_eq!(quit, "Quit Tano");
        assert!(restore);
        assert!(!inner.hidden_to_tray);
    }

    #[test]
    fn tray_inner_falls_back_on_blank_labels() {
        let mut inner = TrayInner::default();
        let (show, quit, restore) = inner.configure(true, Some("   ".into()), Some("".into()));
        assert_eq!(show, DEFAULT_SHOW_LABEL);
        assert_eq!(quit, DEFAULT_QUIT_LABEL);
        assert!(!restore);
    }
}
