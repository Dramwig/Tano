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
    // Only synchronous handle operations run under this lock.
    // Window teardown must be able to acquire it synchronously.
    child: Arc<Mutex<Option<Child>>>,
    exited: tokio::sync::watch::Receiver<Result<Option<i32>, String>>,
    #[cfg(windows)]
    tree: Arc<Mutex<BackgroundTree>>,
}

#[cfg(windows)]
enum BackgroundTree {
    Running(crate::assistant::cli::ProcessTree),
    Finished(Result<(), String>),
}

#[derive(Default)]
pub struct BackgroundProcessManager {
    tasks: Mutex<HashMap<String, BgTaskEntry>>,
}

// Keep the job lock until all termination checks finish. Window teardown
// must not mistake a job being reaped by the poller for a finished job.
#[cfg(windows)]
fn finish_background_tree(tree: &Mutex<BackgroundTree>, deadline: Instant) -> Result<(), String> {
    let mut guard = tree.lock().unwrap_or_else(|e| e.into_inner());
    let result = match &*guard {
        BackgroundTree::Finished(result) => return result.clone(),
        BackgroundTree::Running(job) => job.finish_shell_until(deadline),
    };
    *guard = BackgroundTree::Finished(result.clone());
    result
}

impl BackgroundProcessManager {
    pub fn kill_all(&self) {
        let entries: Vec<BgTaskEntry> = match self.tasks.lock() {
            Ok(mut map) => map.drain().map(|(_, v)| v).collect(),
            Err(_) => return,
        };
        #[cfg(windows)]
        let deadline = Instant::now() + std::time::Duration::from_secs(3);
        for entry in entries {
            #[cfg(windows)]
            if let Err(error) = finish_background_tree(&entry.tree, deadline) {
                eprintln!("后台终端退出未确认：{error}");
            }
            let child = entry.child.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some(mut c) = child {
                let _ = c.start_kill();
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
        let tree = Arc::new(Mutex::new(BackgroundTree::Running(super::shell_tree(
            &child,
        )?)));
        #[cfg(windows)]
        let tree_wait = Arc::downgrade(&tree);

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let log = Arc::new(Mutex::new(BgTaskLog {
            buf: Vec::new(),
            running: true,
            exit_code: None,
        }));
        let child_arc = Arc::new(Mutex::new(Some(child)));
        let task_id = uuid::Uuid::new_v4().to_string();

        let log_out = log.clone();
        if let Some(r) = stdout {
            tokio::spawn(async move { drain_into_log(r, log_out).await });
        }
        let log_err = log.clone();
        if let Some(r) = stderr {
            tokio::spawn(async move { drain_into_log(r, log_err).await });
        }

        let (exit, exited) = tokio::sync::watch::channel(Ok(None));
        let child_wait = child_arc.clone();
        let log_wait = log.clone();
        tokio::spawn(async move {
            loop {
                let status = {
                    let mut guard = child_wait.lock().unwrap_or_else(|e| e.into_inner());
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
                    // History retains the log, never a job keeping descendants alive.
                    #[cfg(not(windows))]
                    let result: Result<_, String> = Ok(code);
                    #[cfg(windows)]
                    let result = if let Some(tree) = tree_wait.upgrade() {
                        tokio::task::spawn_blocking(move || {
                            finish_background_tree(
                                &tree,
                                Instant::now() + std::time::Duration::from_secs(3),
                            )
                        })
                        .await
                        .unwrap_or_else(|_| Err("后台任务退出异常".into()))
                        .map(|_| code)
                    } else {
                        break;
                    };
                    if let Ok(mut l) = log_wait.lock() {
                        l.running = false;
                        l.exit_code = match &result {
                            Ok(code) => *code,
                            Err(error) => {
                                l.append(format!("\n{error}\n").as_bytes());
                                None
                            }
                        };
                    }
                    let _ = exit.send(result);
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
                    exited,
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
        let (child_arc, mut exited, command, cwd, started) = {
            let map = self.tasks.lock().map_err(|_| "后台任务锁异常")?;
            let entry = map
                .get(task_id)
                .filter(|e| e.workspace_id == workspace_id)
                .ok_or("未找到指定后台任务")?;
            (
                entry.child.clone(),
                entry.exited.clone(),
                entry.command.clone(),
                entry.cwd.clone(),
                entry.started,
            )
        };
        // The poller owns reaping and logs even if the caller drops the IPC
        // future while waiting. Window teardown can still take the child.
        {
            let mut guard = child_arc.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(c) = guard.as_mut() {
                if let Err(error) = c.start_kill() {
                    if !matches!(c.try_wait(), Ok(Some(_))) {
                        return Err(format!("无法停止后台进程：{error}"));
                    }
                }
            }
        }
        exited.changed().await.map_err(|_| "后台任务已释放")?;
        let exit_code = exited.borrow().clone()?;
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

    #[cfg(windows)]
    #[tokio::test]
    async fn completed_task_history_cannot_keep_descendants_running() {
        verify_shell_descendant(true, false, false).await;
        verify_shell_descendant(false, false, false).await;
        verify_shell_descendant(true, true, false).await;
    }

    #[cfg(windows)]
    #[test]
    fn background_cleanup_preserves_failure_for_later_observers() {
        let error = Err("无法确认终端子进程退出".to_owned());
        let tree = Mutex::new(BackgroundTree::Finished(error.clone()));
        for _ in 0..2 {
            assert_eq!(finish_background_tree(&tree, Instant::now()), error);
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn window_shutdown_reaps_running_descendants_before_return() {
        verify_shell_descendant(true, true, true).await;
    }

    #[cfg(windows)]
    async fn verify_shell_descendant(background: bool, stop: bool, shutdown: bool) {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::{
            Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
            System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
        };
        let dir = tempfile::tempdir().unwrap();
        let mgr = BackgroundProcessManager::default();
        let script = r#"
            $info = New-Object System.Diagnostics.ProcessStartInfo
            $info.FileName = (Get-Process -Id $PID).Path
            $info.Arguments = '-NoProfile -NonInteractive -Command Start-Sleep -Seconds 60'
            $info.UseShellExecute = $false
            $info.CreateNoWindow = $true
            $child = [System.Diagnostics.Process]::Start($info)
            [IO.File]::WriteAllText((Join-Path $PWD 'child.pid'), [string]$child.Id)
            for ($i = 0; $i -lt 900; $i++) {
                if (Test-Path 'release') { break }
                Start-Sleep -Milliseconds 50
            }
        "#;
        let (task, foreground) = if background {
            (
                Some(
                    mgr.spawn_background("ws", dir.path(), String::new(), script)
                        .unwrap(),
                ),
                None,
            )
        } else {
            let root = dir.path().to_owned();
            (
                None,
                Some(tokio::spawn(async move {
                    crate::assistant::coding::shell_exec_impl(&root, script, None, Some(45000))
                        .await
                })),
            )
        };
        let pid = tokio::time::timeout(std::time::Duration::from_secs(30), async {
            loop {
                if let Some(pid) = std::fs::read_to_string(dir.path().join("child.pid"))
                    .ok()
                    .and_then(|s| s.trim().parse::<u32>().ok())
                {
                    break pid;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        // Pin the process before letting its parent exit; never identify a later PID reuse.
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!handle.is_null());
        let process = unsafe { OwnedHandle::from_raw_handle(handle) };
        let wait = |ms| unsafe { WaitForSingleObject(process.as_raw_handle(), ms) };
        assert_eq!(wait(0), WAIT_TIMEOUT);
        if !stop {
            std::fs::write(dir.path().join("release"), b"ok").unwrap();
        }
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            if let Some(foreground) = foreground {
                let result = foreground.await.unwrap().unwrap();
                assert_eq!(result.exit_code, Some(0));
                assert!(!result.timed_out);
                return;
            }
            let task = task.unwrap();
            if shutdown {
                mgr.kill_all();
                assert!(mgr.logs("ws", &task.task_id).is_err());
                return;
            }
            if stop {
                assert!(!mgr.kill("ws", &task.task_id).await.unwrap().running);
                return;
            }
            loop {
                let task = mgr.logs("ws", &task.task_id).unwrap().0;
                if !task.running {
                    assert_eq!(task.exit_code, Some(0));
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        let status = wait(0);
        mgr.kill_all();
        assert_eq!(
            status, WAIT_OBJECT_0,
            "finished task retained a live descendant (background={background}, stop={stop})"
        );
    }

    #[tokio::test]
    async fn stop_window_takes_background_child_even_during_status_poll() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = Arc::new(BackgroundProcessManager::default());
        let command = if cfg!(windows) {
            "Start-Sleep -Seconds 30"
        } else {
            "exec sleep 30"
        };
        let started = mgr
            .spawn_background("ws1", dir.path(), String::new(), command)
            .unwrap();
        let child = mgr.tasks.lock().unwrap()[&started.task_id].child.clone();
        // Keep the status poll's handle lock until shutdown has drained the registry.
        let poll = child.try_lock().unwrap();
        assert!(poll.is_some());
        #[cfg(windows)]
        let process = {
            use std::os::windows::io::{FromRawHandle, OwnedHandle};
            use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
            let pid = poll.as_ref().unwrap().id().unwrap();
            // SAFETY: OpenProcess returns a new handle which we own until the check below.
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            assert!(!handle.is_null());
            unsafe { OwnedHandle::from_raw_handle(handle) }
        };
        let owner = mgr.clone();
        let stopping = std::thread::spawn(move || owner.kill_all());
        let start = Instant::now();
        while !mgr.tasks.lock().unwrap().is_empty() {
            assert!(start.elapsed() < std::time::Duration::from_secs(3));
            std::thread::yield_now();
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
        drop(poll);
        stopping.join().unwrap();
        let leftover = child.try_lock().unwrap().take();
        if let Some(mut orphan) = leftover {
            let _ = orphan.kill().await;
            panic!("shutdown skipped a busy background child");
        }
        assert!(mgr.logs("ws1", &started.task_id).is_err());
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::{
                Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject,
            };
            // SAFETY: the owned process handle remains valid throughout this wait.
            assert_eq!(
                unsafe { WaitForSingleObject(process.as_raw_handle(), 0) },
                WAIT_OBJECT_0
            );
        }
    }

    #[tokio::test]
    async fn dropping_stop_request_does_not_strand_running_task() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = BackgroundProcessManager::default();
        let command = if cfg!(windows) {
            "Start-Sleep -Seconds 30"
        } else {
            "exec sleep 30"
        };
        let task = mgr
            .spawn_background("ws1", dir.path(), String::new(), command)
            .unwrap();
        // Poll kill once before the single-threaded runtime can run the reaper.
        tokio::select! {
            biased;
            _ = mgr.kill("ws1", &task.task_id) => panic!("unexpected early reply"),
            _ = std::future::ready(()) => {}
        }
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            while mgr.logs("ws1", &task.task_id).unwrap().0.running {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
            let stopped = mgr.kill("ws1", &task.task_id).await.unwrap();
            assert!(!stopped.running);
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn background_process_spawns_captures_logs_and_kills() {
        let dir = tempfile::tempdir().unwrap();
        let mgr = BackgroundProcessManager::default();
        // Keep the shell alive so the stop assertion exercises a running process.
        let command = if cfg!(windows) {
            "[Console]::WriteLine('bg-hello'); Start-Sleep -Seconds 60"
        } else {
            "echo bg-hello; exec sleep 60"
        };
        let started = mgr
            .spawn_background("ws1", dir.path(), String::new(), command)
            .expect("spawn bg");
        tokio::time::timeout(std::time::Duration::from_secs(30), async {
            loop {
                let (task, logs) = mgr.logs("ws1", &started.task_id).expect("logs");
                assert!(task.running, "unexpected exit: {task:?}, logs: {logs}");
                if logs.contains("bg-hello") {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("background shell did not print bg-hello");
        let stopped = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            mgr.kill("ws1", &started.task_id),
        )
        .await
        .expect("timed out stopping background shell")
        .expect("stop background shell");
        assert!(!stopped.running);
        assert!(!mgr.logs("ws1", &started.task_id).unwrap().0.running);
    }
}
