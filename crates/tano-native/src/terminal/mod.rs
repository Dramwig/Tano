// SPDX-License-Identifier: Apache-2.0
use base64::Engine as _;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
#[cfg(not(windows))]
use std::path::Path;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Condvar, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, State};

const MAX_TERMINAL_SESSIONS: usize = 16;
const DEFAULT_COLS: u16 = 80;
const DEFAULT_ROWS: u16 = 24;
const MIN_COLS: u16 = 10;
const MAX_COLS: u16 = 500;
const MIN_ROWS: u16 = 4;
const MAX_ROWS: u16 = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSessionSummary {
    pub id: String,
    pub shell: String,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    pub running: bool,
    pub exit_code: Option<u32>,
    pub started_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalEvent {
    Output {
        id: String,
        #[serde(rename = "dataBase64")]
        data_base64: String,
    },
    Exit {
        id: String,
        #[serde(rename = "exitCode")]
        exit_code: Option<u32>,
    },
}

struct SessionRuntime {
    running: bool,
    exit_code: Option<u32>,
}

struct TerminalEntry {
    id: String,
    shell: String,
    cwd: String,
    cols: Mutex<u16>,
    rows: Mutex<u16>,
    started_at: u64,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    runtime: Arc<Mutex<SessionRuntime>>,
    exited: Arc<Condvar>,
}

impl TerminalEntry {
    fn request_stop(&self) {
        if self
            .runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .running
        {
            // portable-pty 0.9 on Windows can return an error on successful
            // TerminateProcess. Only child.wait() confirms process exit.
            let _ = self.killer.lock().unwrap_or_else(|e| e.into_inner()).kill();
        }
    }

    fn stopped(&self, timeout: std::time::Duration) -> bool {
        let rt = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        let (rt, _) = self
            .exited
            .wait_timeout_while(rt, timeout, |rt| rt.running)
            .unwrap_or_else(|e| e.into_inner());
        !rt.running && rt.exit_code.is_some()
    }

    fn summary(&self) -> TerminalSessionSummary {
        let (running, exit_code) = self
            .runtime
            .lock()
            .map(|r| (r.running, r.exit_code))
            .unwrap_or((false, None));
        let cols = self.cols.lock().map(|v| *v).unwrap_or(DEFAULT_COLS);
        let rows = self.rows.lock().map(|v| *v).unwrap_or(DEFAULT_ROWS);
        TerminalSessionSummary {
            id: self.id.clone(),
            shell: self.shell.clone(),
            cwd: self.cwd.clone(),
            cols,
            rows,
            running,
            exit_code,
            started_at: self.started_at,
        }
    }
}

#[derive(Default)]
pub struct TerminalState {
    sessions: Mutex<HashMap<String, TerminalEntry>>,
}

impl TerminalState {
    pub fn kill_all(&self) {
        let entries: Vec<TerminalEntry> = match self.sessions.lock() {
            Ok(mut map) => map.drain().map(|(_, entry)| entry).collect(),
            Err(poisoned) => poisoned
                .into_inner()
                .drain()
                .map(|(_, entry)| entry)
                .collect(),
        };
        for entry in &entries {
            entry.request_stop();
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        for entry in &entries {
            if !entry.stopped(deadline.saturating_duration_since(std::time::Instant::now())) {
                eprintln!("tano.terminal: process termination unconfirmed during retirement");
            }
        }
    }

    fn spawn_internal(
        &self,
        check: impl Fn() -> Result<(), String>,
        id: Option<String>,
        cwd: Option<String>,
        shell: Option<String>,
        cols: Option<u16>,
        rows: Option<u16>,
        on_output: Arc<dyn Fn(Vec<u8>) + Send + Sync>,
        on_exit: Arc<dyn Fn(Option<u32>) + Send + Sync>,
    ) -> Result<TerminalSessionSummary, String> {
        let session_id = match id {
            Some(value) if !value.trim().is_empty() => value.trim().to_string(),
            _ => uuid::Uuid::new_v4().to_string(),
        };

        check()?;
        let cols = cols.unwrap_or(DEFAULT_COLS).clamp(MIN_COLS, MAX_COLS);
        let rows = rows.unwrap_or(DEFAULT_ROWS).clamp(MIN_ROWS, MAX_ROWS);
        let resolved_cwd = resolve_cwd(cwd.as_deref());
        let clean_cwd = resolved_cwd
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .map(PathBuf::from)
            .unwrap_or(resolved_cwd);
        let resolved_shell = resolve_default_shell(shell.as_deref());

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("无法创建伪终端：{e}"))?;

        let mut cmd = CommandBuilder::new(&resolved_shell);
        cmd.cwd(&clean_cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("无法读取终端输出流：{e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("无法打开终端输入流：{e}"))?;

        // Serialize the final lease check, process creation and registration
        // with kill_all. No fallible PTY setup remains after spawn.
        let mut map = self.sessions.lock().map_err(|e| e.to_string())?;
        if map.contains_key(&session_id) {
            return Err(format!("终端会话已存在：{session_id}"));
        }
        let active_count = map
            .values()
            .filter(|entry| entry.runtime.lock().map(|r| r.running).unwrap_or(false))
            .count();
        if active_count >= MAX_TERMINAL_SESSIONS {
            return Err(format!(
                "同时运行的终端会话已达上限（{MAX_TERMINAL_SESSIONS}），请先关闭部分终端。"
            ));
        }
        check()?;
        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("无法启动终端进程（{resolved_shell}）：{e}"))?;
        drop(pair.slave);

        let killer = child.clone_killer();
        let runtime = Arc::new(Mutex::new(SessionRuntime {
            running: true,
            exit_code: None,
        }));
        let started_at = now_ms();
        let exited = Arc::new(Condvar::new());
        let entry = TerminalEntry {
            id: session_id.clone(),
            shell: resolved_shell,
            cwd: clean_cwd.to_string_lossy().to_string(),
            cols: Mutex::new(cols),
            rows: Mutex::new(rows),
            started_at,
            master: Mutex::new(pair.master),
            writer: Arc::new(Mutex::new(writer)),
            killer: Mutex::new(killer),
            runtime: runtime.clone(),
            exited: exited.clone(),
        };
        let summary = entry.summary();

        map.insert(session_id.clone(), entry);
        drop(map);

        // Pump PTY output bytes on a dedicated OS thread.
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        on_output(buf[..n].to_vec());
                    }
                    Err(_) => break,
                }
            }
        });

        // Wait for child process exit and notify the frontend.
        let wait_runtime = runtime;
        std::thread::spawn(move || {
            let exit_code = child.wait().ok().map(|status| status.exit_code());
            if let Ok(mut rt) = wait_runtime.lock() {
                rt.running = false;
                rt.exit_code = exit_code;
            }
            exited.notify_all();
            on_exit(exit_code);
        });

        Ok(summary)
    }

    pub fn write(&self, id: &str, data: &str) -> Result<(), String> {
        self.write_checked(id, data, || Ok(()))
    }

    fn write_checked(
        &self,
        id: &str,
        data: &str,
        check: impl Fn() -> Result<(), String>,
    ) -> Result<(), String> {
        let writer = {
            let map = self.sessions.lock().map_err(|e| e.to_string())?;
            check()?;
            let entry = map.get(id).ok_or_else(|| format!("未找到终端会话：{id}"))?;
            entry.writer.clone()
        };
        let mut guard = writer.lock().map_err(|e| e.to_string())?;
        check()?;
        guard
            .write_all(data.as_bytes())
            .and_then(|_| guard.flush())
            .map_err(|e| format!("写入终端失败：{e}"))
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        self.resize_checked(id, cols, rows, || Ok(()))
    }

    fn resize_checked(
        &self,
        id: &str,
        cols: u16,
        rows: u16,
        check: impl Fn() -> Result<(), String>,
    ) -> Result<(), String> {
        let cols = cols.clamp(MIN_COLS, MAX_COLS);
        let rows = rows.clamp(MIN_ROWS, MAX_ROWS);
        let map = self.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        let entry = map.get(id).ok_or_else(|| format!("未找到终端会话：{id}"))?;
        let master = entry.master.lock().map_err(|e| e.to_string())?;
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("调整终端尺寸失败：{e}"))?;
        if let Ok(mut c) = entry.cols.lock() {
            *c = cols;
        }
        if let Ok(mut r) = entry.rows.lock() {
            *r = rows;
        }
        Ok(())
    }

    pub fn kill(&self, id: &str) -> Result<(), String> {
        self.kill_checked(id, || Ok(()))
    }

    fn kill_checked(&self, id: &str, check: impl Fn() -> Result<(), String>) -> Result<(), String> {
        let mut map = self.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        if let Some(entry) = map.get(id) {
            entry.request_stop();
            if !entry.stopped(std::time::Duration::from_secs(2)) {
                return Err("无法确认终端进程已退出".into());
            }
        }
        map.remove(id);
        Ok(())
    }

    pub fn list(&self) -> Result<Vec<TerminalSessionSummary>, String> {
        let map = self.sessions.lock().map_err(|e| e.to_string())?;
        let mut items: Vec<TerminalSessionSummary> =
            map.values().map(TerminalEntry::summary).collect();
        items.sort_by_key(|item| item.started_at);
        Ok(items)
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn resolve_cwd(requested: Option<&str>) -> PathBuf {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if candidate.is_dir() {
                return candidate;
            }
        }
    }
    #[cfg(windows)]
    if let Ok(home) = std::env::var("USERPROFILE") {
        let path = PathBuf::from(home);
        if path.is_dir() {
            return path;
        }
    }
    #[cfg(not(windows))]
    if let Ok(home) = std::env::var("HOME") {
        let path = PathBuf::from(home);
        if path.is_dir() {
            return path;
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

pub(crate) fn resolve_default_shell(requested: Option<&str>) -> String {
    if let Some(raw) = requested {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    #[cfg(windows)]
    {
        if find_on_path("pwsh.exe").is_some() {
            return "pwsh.exe".to_string();
        }
        if find_on_path("powershell.exe").is_some() {
            return "powershell.exe".to_string();
        }
        if let Ok(comspec) = std::env::var("COMSPEC") {
            if !comspec.trim().is_empty() {
                return comspec;
            }
        }
        "cmd.exe".to_string()
    }
    #[cfg(not(windows))]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            if !shell.trim().is_empty() && Path::new(&shell).exists() {
                return shell;
            }
        }
        for candidate in ["/bin/zsh", "/bin/bash", "/bin/sh"] {
            if Path::new(candidate).exists() {
                return candidate.to_string();
            }
        }
        "/bin/sh".to_string()
    }
}

#[cfg(windows)]
fn find_on_path(binary: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[tauri::command]
pub fn terminal_spawn(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: Option<String>,
    cwd: Option<String>,
    shell: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    on_event: Channel<TerminalEvent>,
    state: State<'_, TerminalState>,
) -> Result<TerminalSessionSummary, String> {
    let session_id = match id {
        Some(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => uuid::Uuid::new_v4().to_string(),
    };
    let check = crate::activation::operation_guard(&webview, &invocation, "terminal_spawn");
    let check_output = check.clone();
    let check_exit = check.clone();
    let output_id = session_id.clone();
    let output_channel = on_event.clone();
    let on_output: Arc<dyn Fn(Vec<u8>) + Send + Sync> = Arc::new(move |bytes| {
        if check_output().is_err() {
            return;
        }
        let data_base64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        let _ = output_channel.send(TerminalEvent::Output {
            id: output_id.clone(),
            data_base64,
        });
    });

    let exit_id = session_id.clone();
    let on_exit: Arc<dyn Fn(Option<u32>) + Send + Sync> = Arc::new(move |exit_code| {
        if check_exit().is_err() {
            return;
        }
        let _ = on_event.send(TerminalEvent::Exit {
            id: exit_id.clone(),
            exit_code,
        });
    });

    state.spawn_internal(
        check,
        Some(session_id),
        cwd,
        shell,
        cols,
        rows,
        on_output,
        on_exit,
    )
}

#[tauri::command]
pub fn terminal_write(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    data: String,
    state: State<'_, TerminalState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "terminal_write");
    state.write_checked(&id, &data, check)
}

#[tauri::command]
pub fn terminal_resize(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    cols: u16,
    rows: u16,
    state: State<'_, TerminalState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "terminal_resize");
    state.resize_checked(&id, cols, rows, check)
}

#[tauri::command]
pub fn terminal_kill(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    state: State<'_, TerminalState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "terminal_kill");
    state.kill_checked(&id, check)
}

#[tauri::command]
pub fn terminal_list(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, TerminalState>,
) -> Result<Vec<TerminalSessionSummary>, String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "terminal_list");
    let result = state.list()?;
    check()?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn retirement_during_pty_setup_prevents_spawn() {
        let state = TerminalState::default();
        let checks = std::cell::Cell::new(0);
        let result = state.spawn_internal(
            || {
                checks.set(checks.get() + 1);
                if checks.get() == 1 {
                    Ok(())
                } else {
                    Err("retired".into())
                }
            },
            None,
            None,
            Some("never-launched".into()),
            None,
            None,
            Arc::new(|_| {}),
            Arc::new(|_| {}),
        );
        assert_eq!(result.unwrap_err(), "retired");
        assert_eq!(checks.get(), 2);
        assert!(state.list().unwrap().is_empty());
    }

    #[test]
    fn resolves_default_shell_and_cwd() {
        let shell = resolve_default_shell(None);
        assert!(!shell.is_empty());
        assert_eq!(resolve_default_shell(Some("custom-shell")), "custom-shell");

        let temp = tempfile::tempdir().expect("tempdir");
        let resolved = resolve_cwd(Some(temp.path().to_str().unwrap()));
        assert_eq!(resolved, temp.path());

        let fallback = resolve_cwd(Some("/nonexistent/tano/path/that/does/not/exist"));
        assert!(fallback.is_dir());
    }

    #[test]
    fn retirement_stops_live_terminals_and_refuses_old_ids() {
        let state = TerminalState::default();
        let (tx, rx) = std::sync::mpsc::channel();
        #[cfg(windows)]
        let shell = "cmd.exe";
        #[cfg(not(windows))]
        let shell = "/bin/sh";
        for id in ["one", "two"] {
            let tx = tx.clone();
            state
                .spawn_internal(
                    || Ok(()),
                    Some(id.into()),
                    None,
                    Some(shell.into()),
                    None,
                    None,
                    Arc::new(|_| {}),
                    Arc::new(move |_| {
                        let _ = tx.send(id);
                    }),
                )
                .unwrap();
        }
        assert_eq!(state.list().unwrap().len(), 2);
        let expired = || Err("retired".to_string());
        assert!(state.kill_checked("one", expired).is_err());
        assert!(state.resize_checked("one", 100, 40, expired).is_err());
        let checked = std::cell::Cell::new(false);
        assert!(state
            .write_checked("one", "stale", || {
                if checked.replace(true) {
                    expired()
                } else {
                    Ok(())
                }
            })
            .is_err());
        assert!(checked.get());
        assert_eq!(state.list().unwrap().len(), 2);
        state.kill_all();
        state.kill_all();
        assert!(state.list().unwrap().is_empty());
        let mut exited = Vec::new();
        for id in ["one", "two"] {
            assert!(state.write(id, "echo stale").is_err());
            assert!(state.resize(id, 100, 40).is_err());
            exited.push(rx.recv_timeout(Duration::from_secs(5)).unwrap());
        }
        exited.sort_unstable();
        assert_eq!(exited, ["one", "two"]);
    }

    #[test]
    fn spawns_writes_resizes_and_kills_pty_session() {
        let state = Arc::new(TerminalState::default());
        let output = Arc::new(Mutex::new(Vec::<u8>::new()));
        let output_sink = output.clone();
        let state_for_cpr = state.clone();
        let exited = Arc::new(Mutex::new(false));
        let exit_sink = exited.clone();

        #[cfg(windows)]
        let test_shell = Some("cmd.exe".to_string());
        #[cfg(not(windows))]
        let test_shell = Some("/bin/sh".to_string());

        let summary = state
            .spawn_internal(
                || Ok(()),
                Some("test-term-1".to_string()),
                None,
                test_shell,
                Some(90),
                Some(30),
                Arc::new(move |bytes| {
                    // Simulate xterm responding to Windows ConPTY DSR (\x1b[6n) with CPR (\x1b[1;1R).
                    if bytes.windows(4).any(|w| w == b"\x1b[6n") {
                        let _ = state_for_cpr.write("test-term-1", "\x1b[1;1R");
                    }
                    if let Ok(mut buf) = output_sink.lock() {
                        buf.extend_from_slice(&bytes);
                    }
                }),
                Arc::new(move |_| {
                    if let Ok(mut flag) = exit_sink.lock() {
                        *flag = true;
                    }
                }),
            )
            .expect("spawn terminal");

        assert_eq!(summary.id, "test-term-1");
        assert_eq!(summary.cols, 90);
        assert_eq!(summary.rows, 30);
        assert!(summary.running);

        state.resize("test-term-1", 100, 32).expect("resize");
        let list = state.list().expect("list");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].cols, 100);
        assert_eq!(list[0].rows, 32);

        state
            .write("test-term-1", "echo TANO_PTY_OK\r\n")
            .expect("write");

        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let mut saw_marker = false;
        while std::time::Instant::now() < deadline {
            if let Ok(buf) = output.lock() {
                let text = String::from_utf8_lossy(&buf);
                if text.contains("TANO_PTY_OK") {
                    saw_marker = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(saw_marker, "expected PTY output to contain TANO_PTY_OK");

        state.kill("test-term-1").expect("kill");
        assert!(state.list().expect("list after kill").is_empty());
    }
}
