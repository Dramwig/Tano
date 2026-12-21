use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{Emitter, State};

use crate::{with_workspace_session, AppState};

const MAX_PTY_SESSIONS: usize = 4;
const MAX_PTY_LOG_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySessionSummary {
    pub task_id: String,
    pub command: String,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    pub running: bool,
    pub exit_code: Option<u32>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyReadResult {
    pub task: PtySessionSummary,
    pub output: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyOutputEvent {
    task_id: String,
    chunk: String,
}

struct PtyLogState {
    buf: Vec<u8>,
    running: bool,
    exit_code: Option<u32>,
}

impl PtyLogState {
    fn append(&mut self, bytes: &[u8]) {
        self.buf.extend_from_slice(bytes);
        if self.buf.len() > MAX_PTY_LOG_BYTES {
            let excess = self.buf.len() - MAX_PTY_LOG_BYTES;
            self.buf.drain(..excess);
        }
    }
}

struct PtyEntry {
    workspace_id: String,
    command: String,
    cwd: String,
    cols: Mutex<u16>,
    rows: Mutex<u16>,
    started: Instant,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Mutex<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
    log: Arc<Mutex<PtyLogState>>,
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Mutex<HashMap<String, PtyEntry>>,
}

impl PtyManager {
    pub fn kill_all(&self) {
        let entries: Vec<PtyEntry> = match self.sessions.lock() {
            Ok(mut map) => map.drain().map(|(_, v)| v).collect(),
            Err(_) => return,
        };
        for entry in entries {
            if let Ok(mut k) = entry.killer.lock() {
                let _ = k.kill();
            }
        }
    }

    pub fn spawn(
        &self,
        app: Option<tauri::AppHandle>,
        workspace_id: &str,
        work_dir: &Path,
        rel_cwd: String,
        command: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> Result<PtySessionSummary, String> {
        {
            let mut map = self.sessions.lock().map_err(|_| "PTY 管理器锁异常")?;
            let active = map
                .values()
                .filter(|e| e.log.lock().map(|l| l.running).unwrap_or(false))
                .count();
            if active >= MAX_PTY_SESSIONS {
                return Err(format!(
                    "同时运行的 PTY 终端已达上限（{MAX_PTY_SESSIONS} 个）"
                ));
            }
            if map.len() >= MAX_PTY_SESSIONS * 3 {
                map.retain(|_, e| e.log.lock().map(|l| l.running).unwrap_or(false));
            }
        }

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: rows.clamp(10, 200),
                cols: cols.clamp(40, 300),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("无法创建 PTY 伪终端：{e}"))?;

        let cmd_label;
        let mut cmd = if cfg!(windows) {
            if let Some(script) = command.map(str::trim).filter(|s| !s.is_empty()) {
                cmd_label = script.to_owned();
                let mut c = CommandBuilder::new("cmd.exe");
                c.args(["/C", script]);
                c
            } else {
                cmd_label = "cmd.exe".to_owned();
                CommandBuilder::new("cmd.exe")
            }
        } else {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
            let mut c = CommandBuilder::new(&shell);
            if let Some(script) = command.map(str::trim).filter(|s| !s.is_empty()) {
                cmd_label = script.to_owned();
                c.args(["-c", script]);
            } else {
                cmd_label = shell;
            }
            c
        };
        let clean_cwd = work_dir
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .map(PathBuf::from)
            .unwrap_or_else(|| work_dir.to_path_buf());
        cmd.cwd(clean_cwd);

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("PTY 启动命令失败：{e}"))?;
        drop(pair.slave);
        let killer = child.clone_killer();
        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("无法克隆 PTY 读取器：{e}"))?;
        let writer = Arc::new(Mutex::new(
            pair.master
                .take_writer()
                .map_err(|e| format!("无法获取 PTY 写入器：{e}"))?,
        ));

        let task_id = uuid::Uuid::new_v4().to_string();
        let log = Arc::new(Mutex::new(PtyLogState {
            buf: Vec::new(),
            running: true,
            exit_code: None,
        }));

        let log_reader = log.clone();
        let writer_reader = writer.clone();
        let event_task_id = task_id.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let slice = &buf[..n];
                        // Windows ConPTY sends DSR (\x1b[6n) and blocks until it receives CPR (\x1b[1;1R).
                        if slice.windows(4).any(|w| w == b"\x1b[6n") {
                            if let Ok(mut w) = writer_reader.lock() {
                                let _ = w.write_all(b"\x1b[1;1R");
                                let _ = w.flush();
                            }
                        }
                        if let Ok(mut l) = log_reader.lock() {
                            l.append(slice);
                        }
                        if let Some(ref handle) = app {
                            let chunk = String::from_utf8_lossy(slice).into_owned();
                            let _ = handle.emit(
                                "assistant:pty-output",
                                PtyOutputEvent {
                                    task_id: event_task_id.clone(),
                                    chunk,
                                },
                            );
                        }
                    }
                }
            }
        });

        let log_wait = log.clone();
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code());
            if let Ok(mut l) = log_wait.lock() {
                l.running = false;
                l.exit_code = code;
            }
        });

        let cwd_label = if rel_cwd.is_empty() {
            ".".to_owned()
        } else {
            rel_cwd
        };
        let summary = PtySessionSummary {
            task_id: task_id.clone(),
            command: cmd_label.clone(),
            cwd: cwd_label.clone(),
            cols,
            rows,
            running: true,
            exit_code: None,
            duration_ms: 0,
        };

        if let Ok(mut map) = self.sessions.lock() {
            map.insert(
                task_id,
                PtyEntry {
                    workspace_id: workspace_id.to_owned(),
                    command: cmd_label,
                    cwd: cwd_label,
                    cols: Mutex::new(cols),
                    rows: Mutex::new(rows),
                    started: Instant::now(),
                    master: Mutex::new(pair.master),
                    writer,
                    killer: Mutex::new(killer),
                    log,
                },
            );
        }

        Ok(summary)
    }

    pub fn write_input(
        &self,
        workspace_id: &str,
        task_id: &str,
        input: &str,
    ) -> Result<(), String> {
        let map = self.sessions.lock().map_err(|_| "PTY 锁异常")?;
        let entry = map
            .get(task_id)
            .filter(|e| e.workspace_id == workspace_id)
            .ok_or("未找到指定 PTY 会话")?;
        let mut writer = entry.writer.lock().map_err(|_| "PTY 写入锁异常")?;
        writer
            .write_all(input.as_bytes())
            .map_err(|e| format!("向 PTY 写入输入失败：{e}"))?;
        writer.flush().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn resize(
        &self,
        workspace_id: &str,
        task_id: &str,
        cols: u16,
        rows: u16,
    ) -> Result<(), String> {
        let map = self.sessions.lock().map_err(|_| "PTY 锁异常")?;
        let entry = map
            .get(task_id)
            .filter(|e| e.workspace_id == workspace_id)
            .ok_or("未找到指定 PTY 会话")?;
        let c = cols.clamp(40, 300);
        let r = rows.clamp(10, 200);
        let master = entry.master.lock().map_err(|_| "PTY 锁异常")?;
        master
            .resize(PtySize {
                rows: r,
                cols: c,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("调整 PTY 尺寸失败：{e}"))?;
        if let Ok(mut g) = entry.cols.lock() {
            *g = c;
        }
        if let Ok(mut g) = entry.rows.lock() {
            *g = r;
        }
        Ok(())
    }

    pub fn read_output(
        &self,
        workspace_id: &str,
        task_id: &str,
        strip_ansi: bool,
    ) -> Result<PtyReadResult, String> {
        let map = self.sessions.lock().map_err(|_| "PTY 锁异常")?;
        let entry = map
            .get(task_id)
            .filter(|e| e.workspace_id == workspace_id)
            .ok_or("未找到指定 PTY 会话")?;
        let guard = entry.log.lock().map_err(|_| "PTY 日志锁异常")?;
        let raw = String::from_utf8_lossy(&guard.buf);
        let output = if strip_ansi {
            strip_ansi_sequences(&raw)
        } else {
            raw.into_owned()
        };
        Ok(PtyReadResult {
            task: PtySessionSummary {
                task_id: task_id.to_owned(),
                command: entry.command.clone(),
                cwd: entry.cwd.clone(),
                cols: entry.cols.lock().map(|g| *g).unwrap_or(120),
                rows: entry.rows.lock().map(|g| *g).unwrap_or(32),
                running: guard.running,
                exit_code: guard.exit_code,
                duration_ms: entry.started.elapsed().as_millis() as u64,
            },
            output,
        })
    }

    pub fn list(&self, workspace_id: &str) -> Vec<PtySessionSummary> {
        let Ok(map) = self.sessions.lock() else {
            return Vec::new();
        };
        map.iter()
            .filter(|(_, e)| e.workspace_id == workspace_id)
            .map(|(id, e)| {
                let (running, exit_code) = e
                    .log
                    .lock()
                    .map(|l| (l.running, l.exit_code))
                    .unwrap_or((false, None));
                PtySessionSummary {
                    task_id: id.clone(),
                    command: e.command.clone(),
                    cwd: e.cwd.clone(),
                    cols: e.cols.lock().map(|g| *g).unwrap_or(120),
                    rows: e.rows.lock().map(|g| *g).unwrap_or(32),
                    running,
                    exit_code,
                    duration_ms: e.started.elapsed().as_millis() as u64,
                }
            })
            .collect()
    }

    pub fn kill(&self, workspace_id: &str, task_id: &str) -> Result<PtySessionSummary, String> {
        let map = self.sessions.lock().map_err(|_| "PTY 锁异常")?;
        let entry = map
            .get(task_id)
            .filter(|e| e.workspace_id == workspace_id)
            .ok_or("未找到指定 PTY 会话")?;
        if let Ok(mut k) = entry.killer.lock() {
            let _ = k.kill();
        }
        let exit_code = if let Ok(mut l) = entry.log.lock() {
            l.running = false;
            l.exit_code
        } else {
            None
        };
        Ok(PtySessionSummary {
            task_id: task_id.to_owned(),
            command: entry.command.clone(),
            cwd: entry.cwd.clone(),
            cols: entry.cols.lock().map(|g| *g).unwrap_or(120),
            rows: entry.rows.lock().map(|g| *g).unwrap_or(32),
            running: false,
            exit_code,
            duration_ms: entry.started.elapsed().as_millis() as u64,
        })
    }
}

pub(crate) fn strip_ansi_sequences(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    while let Some(c) = chars.next() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        if ch == '\r' {
            continue;
        }
        out.push(ch);
    }
    out
}

fn resolve_pty_dir(root: &Path, cwd: Option<&str>) -> Result<(PathBuf, String), String> {
    let canon_root = std::fs::canonicalize(root).map_err(|_| "无法解析工作区根目录")?;
    let trimmed = cwd.unwrap_or("").trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed == "." {
        return Ok((canon_root, String::new()));
    }
    if trimmed.starts_with('/') || trimmed.contains('\0') {
        return Err("cwd 必须是工作区内相对目录".into());
    }
    let mut rel = PathBuf::new();
    for comp in Path::new(&trimmed).components() {
        match comp {
            Component::Normal(p) => rel.push(p),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("cwd 不能超出当前工作区目录".into());
            }
        }
    }
    let canon = std::fs::canonicalize(canon_root.join(&rel)).map_err(|_| "cwd 目录不存在")?;
    if !canon.starts_with(&canon_root) || !canon.is_dir() {
        return Err("cwd 无效或超出工作区范围".into());
    }
    Ok((canon, trimmed))
}

#[tauri::command]
pub async fn assistant_pty_spawn(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    workspace_id: String,
    command: Option<String>,
    cwd: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<PtySessionSummary, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_pty_spawn");
    crate::activation::while_active(&check, async {
        let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
        let (work_dir, rel_cwd) = resolve_pty_dir(&root, cwd.as_deref())?;
        let _gate = assistant_state
            .admission
            .lock()
            .map_err(|_| "任务注册失败")?;
        check()?;
        assistant_state.pty.spawn(
            Some(app),
            &workspace_id,
            &work_dir,
            rel_cwd,
            command.as_deref(),
            cols.unwrap_or(120),
            rows.unwrap_or(32),
        )
    })
    .await
}

#[tauri::command]
pub async fn assistant_pty_write(
    workspace_id: String,
    task_id: String,
    input: String,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<(), String> {
    let _ = with_workspace_session(&workspace_id, state, |_| Ok(()))?;
    assistant_state
        .pty
        .write_input(&workspace_id, &task_id, &input)
}

#[tauri::command]
pub async fn assistant_pty_resize(
    workspace_id: String,
    task_id: String,
    cols: u16,
    rows: u16,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<(), String> {
    let _ = with_workspace_session(&workspace_id, state, |_| Ok(()))?;
    assistant_state
        .pty
        .resize(&workspace_id, &task_id, cols, rows)
}

#[tauri::command]
pub async fn assistant_pty_read(
    workspace_id: String,
    task_id: String,
    strip_ansi: Option<bool>,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<PtyReadResult, String> {
    let _ = with_workspace_session(&workspace_id, state, |_| Ok(()))?;
    assistant_state
        .pty
        .read_output(&workspace_id, &task_id, strip_ansi.unwrap_or(true))
}

#[tauri::command]
pub async fn assistant_pty_list(
    workspace_id: String,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<Vec<PtySessionSummary>, String> {
    let _ = with_workspace_session(&workspace_id, state, |_| Ok(()))?;
    Ok(assistant_state.pty.list(&workspace_id))
}

#[tauri::command]
pub async fn assistant_pty_kill(
    workspace_id: String,
    task_id: String,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<PtySessionSummary, String> {
    let _ = with_workspace_session(&workspace_id, state, |_| Ok(()))?;
    assistant_state.pty.kill(&workspace_id, &task_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_csi_and_osc_ansi_escape_sequences() {
        let raw = "\x1b[32mPASS\x1b[0m \x1b]0;Window Title\x07hello\r\n";
        assert_eq!(strip_ansi_sequences(raw), "PASS hello\n");
    }

    #[test]
    fn spawns_real_pty_and_reads_clean_output() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = PtyManager::default();
        let summary = mgr
            .spawn(
                None,
                "ws1",
                dir.path(),
                String::new(),
                Some("echo pty-works-ok"),
                100,
                30,
            )
            .expect("spawn pty");
        let mut out = String::new();
        let mut raw = String::new();
        let mut task_info = summary.clone();
        for _ in 0..30 {
            let res = mgr
                .read_output("ws1", &summary.task_id, true)
                .expect("read pty");
            let raw_res = mgr
                .read_output("ws1", &summary.task_id, false)
                .expect("read raw pty");
            out = res.output;
            raw = raw_res.output;
            task_info = res.task;
            if out.contains("pty-works-ok") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert!(
            out.contains("pty-works-ok"),
            "task={task_info:?}, raw_len={}, raw={raw:?}, clean={out:?}",
            raw.len()
        );
        let _ = mgr.kill("ws1", &summary.task_id);
    }
}
