use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    path::Path,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::{Child, Command},
};

use crate::{with_workspace_session, AppState};

const MAX_BG_TASKS: usize = 4;
const MAX_BG_LOG_BYTES: usize = 64 * 1024;
const MAX_CHECKPOINT_RUNS: usize = 10;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellTaskSummary {
    pub task_id: String,
    pub command: String,
    pub cwd: String,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellTaskActionResult {
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tasks: Option<Vec<ShellTaskSummary>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<ShellTaskSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
}

struct BgTaskLog {
    buf: Vec<u8>,
    running: bool,
    exit_code: Option<i32>,
}

impl BgTaskLog {
    fn append(&mut self, data: &[u8]) {
        self.buf.extend_from_slice(data);
        if self.buf.len() > MAX_BG_LOG_BYTES {
            let excess = self.buf.len() - MAX_BG_LOG_BYTES;
            self.buf.drain(..excess);
        }
    }
}

struct BgTaskEntry {
    workspace_id: String,
    command: String,
    cwd: String,
    started: Instant,
    log: Arc<Mutex<BgTaskLog>>,
    child: Arc<tokio::sync::Mutex<Option<Child>>>,
    #[cfg(windows)]
    tree: Arc<Mutex<Option<crate::assistant::cli::ProcessTree>>>,
}

#[derive(Default)]
pub struct BackgroundProcessManager {
    tasks: Mutex<HashMap<String, BgTaskEntry>>,
}

impl BackgroundProcessManager {
    pub fn kill_all(&self) {
        let entries: Vec<BgTaskEntry> = match self.tasks.lock() {
            Ok(mut map) => map.drain().map(|(_, v)| v).collect(),
            Err(_) => return,
        };
        for entry in entries {
            #[cfg(windows)]
            if let Ok(mut guard) = entry.tree.lock() {
                let _ = guard.take(); // Drop closes Job Object with KILL_ON_JOB_CLOSE
            }
            if let Ok(mut child_guard) = entry.child.try_lock() {
                if let Some(mut c) = child_guard.take() {
                    let _ = c.start_kill();
                }
            }
        }
    }

    pub fn spawn_background(
        &self,
        workspace_id: &str,
        work_dir: &Path,
        rel_cwd: String,
        command: &str,
    ) -> Result<ShellTaskSummary, String> {
        {
            let mut map = self.tasks.lock().map_err(|_| "后台任务锁异常")?;
            // Clean up exited tasks if at capacity.
            let active_count = map
                .values()
                .filter(|e| e.log.lock().map(|l| l.running).unwrap_or(false))
                .count();
            if active_count >= MAX_BG_TASKS {
                return Err(format!(
                    "同时运行的后台任务已达上限（{MAX_BG_TASKS} 个），请先停止旧任务"
                ));
            }
            if map.len() >= MAX_BG_TASKS * 3 {
                map.retain(|_, e| e.log.lock().map(|l| l.running).unwrap_or(false));
            }
        }

        let mut proc = if cfg!(windows) {
            let mut c = Command::new("powershell");
            c.args(["-NoProfile", "-NonInteractive", "-Command", command]);
            #[cfg(windows)]
            c.creation_flags(0x08000000);
            c
        } else {
            let mut c = Command::new("sh");
            c.args(["-c", command]);
            c
        };
        proc.current_dir(work_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = proc.spawn().map_err(|e| format!("无法启动后台进程：{e}"))?;

        #[cfg(windows)]
        let tree =
            Arc::new(Mutex::new(child.id().and_then(|pid| {
                crate::assistant::cli::ProcessTree::attach(pid).ok()
            })));

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let log = Arc::new(Mutex::new(BgTaskLog {
            buf: Vec::new(),
            running: true,
            exit_code: None,
        }));
        let child_arc = Arc::new(tokio::sync::Mutex::new(Some(child)));
        let task_id = uuid::Uuid::new_v4().to_string();

        let log_out = log.clone();
        if let Some(r) = stdout {
            tokio::spawn(async move { drain_into_log(r, log_out).await });
        }
        let log_err = log.clone();
        if let Some(r) = stderr {
            tokio::spawn(async move { drain_into_log(r, log_err).await });
        }

        let child_wait = child_arc.clone();
        let log_wait = log.clone();
        tokio::spawn(async move {
            loop {
                let status = {
                    let mut guard = child_wait.lock().await;
                    match guard.as_mut() {
                        Some(c) => match c.try_wait() {
                            Ok(Some(st)) => {
                                guard.take();
                                Some(st.code())
                            }
                            Ok(None) => None,
                            Err(_) => {
                                guard.take();
                                Some(None)
                            }
                        },
                        None => break,
                    }
                };
                if let Some(code) = status {
                    if let Ok(mut l) = log_wait.lock() {
                        l.running = false;
                        l.exit_code = code;
                    }
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(120)).await;
            }
        });

        let cwd_label = if rel_cwd.is_empty() {
            ".".to_owned()
        } else {
            rel_cwd
        };
        let summary = ShellTaskSummary {
            task_id: task_id.clone(),
            command: command.to_owned(),
            cwd: cwd_label.clone(),
            running: true,
            exit_code: None,
            duration_ms: 0,
        };

        if let Ok(mut map) = self.tasks.lock() {
            map.insert(
                task_id,
                BgTaskEntry {
                    workspace_id: workspace_id.to_owned(),
                    command: command.to_owned(),
                    cwd: cwd_label,
                    started: Instant::now(),
                    log,
                    child: child_arc,
                    #[cfg(windows)]
                    tree,
                },
            );
        }

        Ok(summary)
    }

    pub fn list(&self, workspace_id: &str) -> Vec<ShellTaskSummary> {
        let Ok(map) = self.tasks.lock() else {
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
                ShellTaskSummary {
                    task_id: id.clone(),
                    command: e.command.clone(),
                    cwd: e.cwd.clone(),
                    running,
                    exit_code,
                    duration_ms: e.started.elapsed().as_millis() as u64,
                }
            })
            .collect()
    }

    pub fn logs(
        &self,
        workspace_id: &str,
        task_id: &str,
    ) -> Result<(ShellTaskSummary, String), String> {
        let map = self.tasks.lock().map_err(|_| "后台任务锁异常")?;
        let entry = map
            .get(task_id)
            .filter(|e| e.workspace_id == workspace_id)
            .ok_or("未找到指定后台任务")?;
        let guard = entry.log.lock().map_err(|_| "日志锁异常")?;
        let summary = ShellTaskSummary {
            task_id: task_id.to_owned(),
            command: entry.command.clone(),
            cwd: entry.cwd.clone(),
            running: guard.running,
            exit_code: guard.exit_code,
            duration_ms: entry.started.elapsed().as_millis() as u64,
        };
        let text = String::from_utf8_lossy(&guard.buf).into_owned();
        Ok((summary, text))
    }

    pub async fn kill(
        &self,
        workspace_id: &str,
        task_id: &str,
    ) -> Result<ShellTaskSummary, String> {
        let (child_arc, log_arc, command, cwd, started) = {
            let map = self.tasks.lock().map_err(|_| "后台任务锁异常")?;
            let entry = map
                .get(task_id)
                .filter(|e| e.workspace_id == workspace_id)
                .ok_or("未找到指定后台任务")?;
            #[cfg(windows)]
            if let Ok(mut tree_guard) = entry.tree.lock() {
                let _ = tree_guard.take();
            }
            (
                entry.child.clone(),
                entry.log.clone(),
                entry.command.clone(),
                entry.cwd.clone(),
                entry.started,
            )
        };
        {
            let mut guard = child_arc.lock().await;
            if let Some(mut c) = guard.take() {
                let _ = c.kill().await;
                let _ = c.wait().await;
            }
        }
        let exit_code = if let Ok(mut l) = log_arc.lock() {
            l.running = false;
            l.exit_code
        } else {
            None
        };
        Ok(ShellTaskSummary {
            task_id: task_id.to_owned(),
            command,
            cwd,
            running: false,
            exit_code,
            duration_ms: started.elapsed().as_millis() as u64,
        })
    }
}

async fn drain_into_log(mut reader: impl AsyncRead + Unpin, log: Arc<Mutex<BgTaskLog>>) {
    let mut chunk = [0u8; 4096];
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if let Ok(mut l) = log.lock() {
                    l.append(&chunk[..n]);
                }
            }
        }
    }
}

// ── Code Checkpoint Store (per-run rollback for source edits) ──

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeRollbackResult {
    pub run_id: String,
    pub restored: Vec<String>,
    pub removed: Vec<String>,
}

struct RunCheckpoint {
    key: String, // "{workspace_id}:{run_id}"
    /// rel_path -> Some(original_bytes) for modified files, None for newly created files.
    files: HashMap<String, Option<Vec<u8>>>,
}

#[derive(Default)]
pub struct CodeCheckpointStore {
    runs: Mutex<VecDeque<RunCheckpoint>>,
}

impl CodeCheckpointStore {
    pub fn record_before_write(
        &self,
        workspace_id: &str,
        run_id: &str,
        rel_path: &str,
        original_bytes: Option<Vec<u8>>,
    ) {
        let key = format!("{workspace_id}:{run_id}");
        let Ok(mut runs) = self.runs.lock() else {
            return;
        };
        if let Some(existing) = runs.iter_mut().find(|r| r.key == key) {
            existing
                .files
                .entry(rel_path.to_owned())
                .or_insert(original_bytes);
            return;
        }
        let mut files = HashMap::new();
        files.insert(rel_path.to_owned(), original_bytes);
        runs.push_back(RunCheckpoint { key, files });
        while runs.len() > MAX_CHECKPOINT_RUNS {
            runs.pop_front();
        }
    }

    pub fn rollback(
        &self,
        workspace_id: &str,
        run_id: &str,
        workspace_root: &Path,
    ) -> Result<CodeRollbackResult, String> {
        let key = format!("{workspace_id}:{run_id}");
        let snapshot = {
            let mut runs = self.runs.lock().map_err(|_| "检查点锁异常")?;
            let pos = runs
                .iter()
                .position(|r| r.key == key)
                .ok_or("未找到该轮的代码修改检查点（可能已过期或本轮未修改源码）")?;
            runs.remove(pos).unwrap()
        };

        let canon_root =
            std::fs::canonicalize(workspace_root).map_err(|_| "无法解析工作区根目录")?;
        let mut restored = Vec::new();
        let mut removed = Vec::new();

        for (rel, orig) in snapshot.files {
            let target = canon_root.join(&rel);
            match orig {
                Some(bytes) => {
                    if let Some(parent) = target.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    std::fs::write(&target, &bytes)
                        .map_err(|e| format!("恢复文件 {rel} 失败：{e}"))?;
                    restored.push(rel);
                }
                None => {
                    if target.exists() {
                        let _ = std::fs::remove_file(&target);
                    }
                    removed.push(rel);
                }
            }
        }
        restored.sort();
        removed.sort();
        Ok(CodeRollbackResult {
            run_id: run_id.to_owned(),
            restored,
            removed,
        })
    }
}

#[tauri::command]
pub async fn assistant_shell_task(
    workspace_id: String,
    action: String,
    task_id: Option<String>,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<ShellTaskActionResult, String> {
    let _ = with_workspace_session(&workspace_id, state, |_| Ok(()))?;
    match action.as_str() {
        "list" => Ok(ShellTaskActionResult {
            action,
            tasks: Some(assistant_state.bg_processes.list(&workspace_id)),
            task: None,
            output: None,
        }),
        "logs" => {
            let id = task_id.as_deref().ok_or("查看日志缺少 taskId")?;
            let (task, output) = assistant_state.bg_processes.logs(&workspace_id, id)?;
            Ok(ShellTaskActionResult {
                action,
                tasks: None,
                task: Some(task),
                output: Some(output),
            })
        }
        "kill" => {
            let id = task_id.as_deref().ok_or("停止任务缺少 taskId")?;
            let task = assistant_state.bg_processes.kill(&workspace_id, id).await?;
            Ok(ShellTaskActionResult {
                action,
                tasks: None,
                task: Some(task),
                output: None,
            })
        }
        _ => Err("不支持的后台任务操作（支持 list / logs / kill）".into()),
    }
}

#[tauri::command]
pub async fn assistant_code_rollback(
    workspace_id: String,
    run_id: String,
    state: State<'_, AppState>,
    assistant_state: State<'_, crate::assistant::AssistantState>,
) -> Result<CodeRollbackResult, String> {
    let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
    assistant_state
        .checkpoints
        .rollback(&workspace_id, &run_id, &root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_records_first_snapshot_and_rolls_back_edits_and_creates() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("a.ts"), "v1").unwrap();

        let store = CodeCheckpointStore::default();
        store.record_before_write("ws1", "run1", "a.ts", Some(b"v1".to_vec()));
        std::fs::write(root.join("a.ts"), "v2").unwrap();
        // Second edit in same run must NOT overwrite original v1 snapshot
        store.record_before_write("ws1", "run1", "a.ts", Some(b"v2".to_vec()));
        std::fs::write(root.join("a.ts"), "v3").unwrap();

        // Newly created file
        store.record_before_write("ws1", "run1", "new.ts", None);
        std::fs::write(root.join("new.ts"), "hello").unwrap();

        let rolled = store.rollback("ws1", "run1", root).expect("rollback");
        assert_eq!(rolled.restored, vec!["a.ts"]);
        assert_eq!(rolled.removed, vec!["new.ts"]);
        assert_eq!(std::fs::read_to_string(root.join("a.ts")).unwrap(), "v1");
        assert!(!root.join("new.ts").exists());
    }

    #[tokio::test]
    async fn background_process_spawns_captures_logs_and_kills() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = BackgroundProcessManager::default();
        let started = mgr
            .spawn_background("ws1", dir.path(), String::new(), "echo bg-hello")
            .expect("spawn bg");
        let mut logs = String::new();
        for _ in 0..40 {
            let (_summary, current) = mgr.logs("ws1", &started.task_id).expect("logs");
            logs = current;
            if logs.contains("bg-hello") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        }
        assert!(logs.contains("bg-hello"));
        let _ = mgr.kill("ws1", &started.task_id).await;
    }
}
