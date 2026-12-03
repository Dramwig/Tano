// SPDX-License-Identifier: Apache-2.0
use serde::{Deserialize, Serialize};
use std::{
    fs::OpenOptions,
    io::Write,
    sync::{mpsc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    utils::config::WindowConfig, webview::PageLoadEvent, AppHandle, Manager, RunEvent, State,
    WebviewWindow, Wry,
};
use uuid::Uuid;

const MAIN: &str = "main";
const INTERVAL: Duration = Duration::from_secs(1);
const TIMEOUT: Duration = Duration::from_secs(10);
const RESUME_GAP: Duration = Duration::from_secs(3);
const RELOAD_GRACE: Duration = Duration::from_secs(3);

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Heartbeat {
    page_id: Uuid,
    takeover: bool,
    root: Option<String>,
}

struct Received {
    at: Instant,
    unix_ms: u64,
    value: Heartbeat,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Failure {
    detected_at_ms: u64,
    last_heartbeat_at_ms: u64,
    takeover: bool,
    root: Option<String>,
}

#[derive(Clone, Copy, PartialEq)]
enum RebuildPhase {
    Closing,
    Opening,
}

#[derive(Default)]
pub(crate) struct Watchdog {
    recent: Option<Received>,
    previous_page: Option<Uuid>,
    eligible_since: Option<Instant>,
    previous_poll: Option<(Instant, SystemTime)>,
    recovering: bool,
    rebuilding: Option<RebuildPhase>,
    main_config: Option<WindowConfig>,
}

impl Watchdog {
    fn heartbeat(&mut self, value: Heartbeat, now: Instant, wall: SystemTime) -> bool {
        // Navigation may race with delivery of a pulse from the preceding page.
        if self.previous_page == Some(value.page_id)
            || self.rebuilding == Some(RebuildPhase::Closing)
        {
            return false;
        }
        let recovered = std::mem::take(&mut self.recovering);
        self.recent = Some(Received {
            at: now,
            unix_ms: unix_ms(wall),
            value,
        });
        recovered
    }

    fn navigation_started(&mut self) {
        if let Some(beat) = self.recent.take() {
            self.previous_page = Some(beat.value.page_id);
        }
        self.eligible_since = None;
    }

    fn poll(&mut self, eligible: bool, now: Instant, wall: SystemTime) -> Option<Failure> {
        let resumed = self
            .previous_poll
            .replace((now, wall))
            .is_some_and(|(last, clock)| {
                now.saturating_duration_since(last) >= RESUME_GAP
                    || wall
                        .duration_since(clock)
                        .map_or(true, |gap| gap >= RESUME_GAP)
            });
        if !eligible {
            self.eligible_since = None;
            return None;
        }
        if resumed {
            self.eligible_since = Some(now);
        }
        let since = *self.eligible_since.get_or_insert(now);
        let beat = self.recent.as_ref()?;
        if self.recovering || now.saturating_duration_since(beat.at.max(since)) < TIMEOUT {
            return None;
        }
        self.recovering = true;
        self.previous_page = Some(beat.value.page_id);
        Some(Failure {
            detected_at_ms: unix_ms(wall),
            last_heartbeat_at_ms: beat.unix_ms,
            takeover: beat.value.takeover,
            root: beat.value.root.clone(),
        })
    }
}

pub(crate) fn remember_main_config(app: &AppHandle, config: &WindowConfig) {
    if let Some(state) = app.try_state::<Mutex<Watchdog>>() {
        if let Ok(mut watchdog) = state.lock() {
            watchdog.main_config = Some(config.clone());
        }
    }
}

fn unix_ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn log_failure(app: &AppHandle, failure: &Failure) -> Result<(), String> {
    let directory = crate::app_data(app)?.join("logs");
    std::fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let file = directory.join("main-webview-watchdog.jsonl");
    let mut line = serde_json::to_vec(failure).map_err(|error| error.to_string())?;
    line.push(b'\n');
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)
        .and_then(|mut log| log.write_all(&line))
        .map_err(|error| error.to_string())
}

fn recover(app: &AppHandle, main: &WebviewWindow, failure: &Failure) {
    if let Err(error) = log_failure(app, failure) {
        eprintln!("Unable to record main WebView watchdog recovery: {error}");
    }
    crate::window::auxiliary::close_shared_windows(app);
    app.state::<crate::assistant::AssistantState>()
        .stop_window(MAIN);
    app.state::<crate::plugin_native::PluginNativeState>()
        .stop_window(MAIN);
    if let Err(error) = main.reload() {
        eprintln!("Unable to reload the main WebView: {error}");
    }
}

enum Attempt {
    Reload(Instant),
    Rebuild(WindowConfig),
}

fn supervise(app: AppHandle, stop: mpsc::Receiver<()>) {
    let state = app.state::<Mutex<Watchdog>>();
    let mut attempt = None;
    while stop.recv_timeout(INTERVAL) == Err(mpsc::RecvTimeoutError::Timeout) {
        let main = app.get_webview_window(MAIN);
        let now = Instant::now();
        if let Some(recovery) = attempt.take() {
            let (recovering, config) = state
                .lock()
                .map(|watchdog| (watchdog.recovering, watchdog.main_config.clone()))
                .unwrap_or_default();
            if !recovering {
                continue;
            }
            match recovery {
                Attempt::Reload(started) if now.duration_since(started) >= RELOAD_GRACE => {
                    if let (Some(window), Some(mut config)) = (main, config) {
                        config.visible = false;
                        if let Ok(mut watchdog) = state.lock() {
                            // A new page may have answered between polling and closing.
                            if !watchdog.recovering {
                                continue;
                            }
                            watchdog.rebuilding = Some(RebuildPhase::Closing);
                        }
                        if let Err(error) = window.destroy() {
                            eprintln!("Unable to close the unresponsive main WebView: {error}");
                            if let Ok(mut watchdog) = state.lock() {
                                watchdog.rebuilding = None;
                            }
                        } else {
                            attempt = Some(Attempt::Rebuild(config));
                        }
                    }
                }
                Attempt::Rebuild(config) if main.is_none() => {
                    if let Ok(mut watchdog) = state.lock() {
                        watchdog.rebuilding = Some(RebuildPhase::Opening);
                    }
                    eprintln!("Rebuilding the main WebView after an unanswered native reload");
                    if let Err(error) = crate::window::auxiliary::create_main(&app, &config) {
                        eprintln!("Unable to rebuild the main WebView: {error}");
                    }
                    if let Ok(mut watchdog) = state.lock() {
                        watchdog.rebuilding = None;
                    }
                }
                pending => attempt = Some(pending),
            }
            continue;
        }
        let eligible = main.as_ref().is_some_and(|window| {
            matches!(window.is_visible(), Ok(true)) && matches!(window.is_minimized(), Ok(false))
        });
        let failure = state
            .lock()
            .ok()
            .and_then(|mut watchdog| watchdog.poll(eligible, now, SystemTime::now()));
        if let (Some(main), Some(failure)) = (main, failure) {
            recover(&app, &main, &failure);
            attempt = Some(Attempt::Reload(now));
        }
    }
}

pub(crate) fn plugin() -> tauri::plugin::TauriPlugin<Wry> {
    let (stop, stopped) = mpsc::channel();
    tauri::plugin::Builder::new("tano-webview-watchdog")
        .setup(move |app, _| {
            app.manage(Mutex::new(Watchdog::default()));
            #[cfg(debug_assertions)]
            if std::env::var("TANO_DISABLE_WEBVIEW_WATCHDOG").as_deref() == Ok("1") {
                return Ok(());
            }
            let app = app.clone();
            std::thread::Builder::new()
                .name("tano-webview-watchdog".into())
                .spawn(move || supervise(app, stopped))?;
            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == MAIN && payload.event() == PageLoadEvent::Started {
                let state = webview.state::<Mutex<Watchdog>>();
                if let Ok(mut watchdog) = state.lock() {
                    watchdog.navigation_started();
                };
            }
        })
        .on_event(move |app, event| {
            match event {
                RunEvent::ExitRequested {
                    code: None, api, ..
                } => {
                    if app
                        .state::<Mutex<Watchdog>>()
                        .lock()
                        .is_ok_and(|watchdog| watchdog.rebuilding.is_some())
                    {
                        // Destroying the last window during recovery must keep the host alive.
                        api.prevent_exit();
                    }
                }
                RunEvent::Exit => {
                    let _ = stop.send(());
                }
                _ => {}
            }
        })
        .build()
}

#[tauri::command]
pub(crate) fn main_webview_heartbeat(
    window: WebviewWindow,
    state: State<'_, Mutex<Watchdog>>,
    pulse: Heartbeat,
) -> Result<bool, String> {
    if window.label() != MAIN
        || pulse.root.as_ref().is_some_and(|id| {
            id.len() > 128
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b".-".contains(&byte))
        })
    {
        return Err("Invalid main WebView heartbeat".into());
    }
    Ok(state.lock().map_err(|error| error.to_string())?.heartbeat(
        pulse,
        Instant::now(),
        SystemTime::now(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Clock {
        start: Instant,
        page: Uuid,
    }

    impl Clock {
        fn new() -> Self {
            Self {
                start: Instant::now(),
                page: Uuid::new_v4(),
            }
        }

        fn tick(&self, watchdog: &mut Watchdog, elapsed: u64, eligible: bool) -> Option<Failure> {
            let time = Duration::from_secs(elapsed);
            watchdog.poll(eligible, self.start + time, UNIX_EPOCH + time)
        }

        fn beat(&self, watchdog: &mut Watchdog, elapsed: u64, page_id: Uuid) -> bool {
            let time = Duration::from_secs(elapsed);
            watchdog.heartbeat(
                Heartbeat {
                    page_id,
                    takeover: true,
                    root: Some("test.board".into()),
                },
                self.start + time,
                UNIX_EPOCH + time,
            )
        }
    }

    #[test]
    fn recovers_once_after_the_threshold_and_ignores_the_old_page() {
        let mut watchdog = Watchdog::default();
        let clock = Clock::new();
        for tick in 0..20 {
            assert!(clock.tick(&mut watchdog, tick, true).is_none());
        }
        assert!(!clock.beat(&mut watchdog, 20, clock.page));
        for tick in 20..30 {
            assert!(clock.tick(&mut watchdog, tick, true).is_none());
        }
        let failed = clock.tick(&mut watchdog, 30, true).unwrap();
        assert_eq!(failed.last_heartbeat_at_ms, 20_000);
        assert_eq!(failed.detected_at_ms, 30_000);
        assert!(failed.takeover);
        assert_eq!(failed.root.as_deref(), Some("test.board"));
        assert!(clock.tick(&mut watchdog, 31, true).is_none());
        watchdog.navigation_started();
        assert!(!clock.beat(&mut watchdog, 32, clock.page));
        let replacement = Uuid::new_v4();
        assert!(clock.beat(&mut watchdog, 33, replacement));
        assert!(!clock.beat(&mut watchdog, 34, replacement));
    }

    #[test]
    fn visibility_and_system_resume_restart_the_grace_period() {
        let mut watchdog = Watchdog::default();
        let clock = Clock::new();
        clock.beat(&mut watchdog, 0, clock.page);
        for tick in 0..600 {
            assert!(clock.tick(&mut watchdog, tick, false).is_none());
        }
        for tick in 600..609 {
            assert!(clock.tick(&mut watchdog, tick, true).is_none());
        }
        for tick in 1800..1810 {
            assert!(clock.tick(&mut watchdog, tick, true).is_none());
        }
        assert!(clock.tick(&mut watchdog, 1810, true).is_some());
    }

    #[test]
    fn a_late_reload_cannot_acknowledge_an_in_progress_window_rebuild() {
        let mut watchdog = Watchdog::default();
        let clock = Clock::new();
        clock.tick(&mut watchdog, 0, true);
        clock.beat(&mut watchdog, 0, clock.page);
        for tick in 1..10 {
            clock.tick(&mut watchdog, tick, true);
        }
        assert!(clock.tick(&mut watchdog, 10, true).is_some());
        watchdog.rebuilding = Some(RebuildPhase::Closing);
        watchdog.navigation_started();
        assert!(!clock.beat(&mut watchdog, 13, Uuid::new_v4()));
        assert!(watchdog.recovering);
        watchdog.rebuilding = Some(RebuildPhase::Opening);
        assert!(clock.beat(&mut watchdog, 14, Uuid::new_v4()));
    }
}
