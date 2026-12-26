use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    Manager, WebviewUrl, WebviewWindowBuilder,
};

const AUXILIARY_PREFIX: &str = "aux-";

pub(crate) fn close_shared_windows(app: &tauri::AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(AUXILIARY_PREFIX) {
            if let Err(error) = window.destroy() {
                eprintln!("Unable to destroy auxiliary window {label} on main navigation: {error}");
            }
        }
    }
}

#[derive(Debug, PartialEq)]
enum Kind {
    Tab,
    Settings,
    Assistant,
    Devtools,
}

fn request(opener: &str, url: &str) -> Option<(String, Kind)> {
    if opener != "main" {
        return None;
    }
    let fragment = url.strip_prefix("about:blank#tano-aux=")?;
    let (id, kind) = fragment.split_once("&kind=")?;
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return None;
    }
    let kind = match kind {
        "tab" => Kind::Tab,
        "settings" => Kind::Settings,
        "assistant" => Kind::Assistant,
        "devtools" => Kind::Devtools,
        _ => return None,
    };
    Some((format!("{AUXILIARY_PREFIX}{id}"), kind))
}

pub fn create_main(
    app: &tauri::AppHandle,
    config: &tauri::utils::config::WindowConfig,
) -> tauri::Result<tauri::WebviewWindow> {
    super::watchdog::remember_main_config(app, config);
    let handle = app.clone();
    WebviewWindowBuilder::from_config(app, config)?
        .on_page_load(|main, payload| {
            if payload.event() != PageLoadEvent::Started {
                return;
            }
            // These popups render from the old main document's Vue tree. On
            // reload, window.close() can leave the native WebView2 host alive.
            close_shared_windows(main.app_handle());
        })
        .on_new_window(move |url, features| {
            let Some((label, kind)) = request("main", url.as_str()) else {
                return NewWindowResponse::Deny;
            };
            // WebView2 requires an unnavigated WebView for SetNewWindow.
            // Tauri skips initial navigation only for the exact about:blank URL.
            let blank = WebviewUrl::External("about:blank".parse().expect("valid blank URL"));
            let mut builder = WebviewWindowBuilder::new(&handle, label, blank)
                .window_features(features)
                .visible(false)
                .decorations(false)
                .disable_drag_drop_handler()
                .background_color(tauri::window::Color(247, 247, 242, 255))
                .on_new_window(|_, _| NewWindowResponse::Deny);
            builder = match kind {
                Kind::Tab => builder.min_inner_size(800.0, 580.0),
                Kind::Devtools => builder.min_inner_size(680.0, 480.0),
                Kind::Assistant => {
                    let builder = builder.min_inner_size(360.0, 440.0);
                    // macOS keeps the system traffic lights, overlaid on the
                    // assistant heading (44px tall, see AssistantPanel.vue).
                    #[cfg(target_os = "macos")]
                    let builder = builder
                        .decorations(true)
                        .title_bar_style(tauri::TitleBarStyle::Overlay)
                        .hidden_title(true)
                        .traffic_light_position(tauri::LogicalPosition::new(16.0, 15.0));
                    builder
                }
                Kind::Settings => {
                    let builder = builder.min_inner_size(700.0, 500.0);
                    if let Some(parent) = handle.get_webview_window("main") {
                        let Ok(owned) = builder.parent(&parent) else {
                            return NewWindowResponse::Deny;
                        };
                        owned
                    } else if let Some(parent) = handle.get_window("main") {
                        #[cfg(windows)]
                        {
                            let Ok(hwnd) = parent.hwnd() else {
                                return NewWindowResponse::Deny;
                            };
                            builder.owner_raw(hwnd)
                        }
                        #[cfg(target_os = "macos")]
                        {
                            let Ok(ns_window) = parent.ns_window() else {
                                return NewWindowResponse::Deny;
                            };
                            builder.parent_raw(ns_window)
                        }
                        #[cfg(any(
                            target_os = "linux",
                            target_os = "dragonfly",
                            target_os = "freebsd",
                            target_os = "netbsd",
                            target_os = "openbsd"
                        ))]
                        {
                            let Ok(gtk_window) = parent.gtk_window() else {
                                return NewWindowResponse::Deny;
                            };
                            builder.transient_for_raw(&gtk_window)
                        }
                    } else {
                        return NewWindowResponse::Deny;
                    }
                }
            };
            match builder.build() {
                Ok(window) => NewWindowResponse::Create { window },
                Err(error) => {
                    eprintln!("Unable to create auxiliary window: {error}");
                    NewWindowResponse::Deny
                }
            }
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_scoped_auxiliary_requests() {
        assert_eq!(
            request("main", "about:blank#tano-aux=a-123&kind=tab"),
            Some(("aux-a-123".into(), Kind::Tab))
        );
        assert_eq!(
            request("main", "about:blank#tano-aux=settings&kind=settings"),
            Some(("aux-settings".into(), Kind::Settings))
        );
        assert_eq!(
            request("main", "about:blank#tano-aux=assistant&kind=assistant"),
            Some(("aux-assistant".into(), Kind::Assistant))
        );
        assert_eq!(
            request(
                "main",
                "about:blank#tano-aux=ui-tree-devtools&kind=devtools"
            ),
            Some(("aux-ui-tree-devtools".into(), Kind::Devtools))
        );
        for url in [
            "about:blank",
            "https://example.com/#tano-aux=a&kind=tab",
            "about:blank#tano-aux=&kind=tab",
            "about:blank#tano-aux=../a&kind=tab",
            "about:blank#tano-aux=a&kind=unknown",
            "about:blank#tano-aux=a&kind=tab&extra=1",
            "about:blank#tano-aux=%61&kind=tab",
        ] {
            assert_eq!(request("main", url), None, "{url}");
        }
        assert_eq!(request("aux-a", "about:blank#tano-aux=b&kind=tab"), None);
        assert_eq!(
            request(
                "main",
                &format!("about:blank#tano-aux={}&kind=tab", "a".repeat(65))
            ),
            None
        );
    }
}
