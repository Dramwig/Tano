// SPDX-License-Identifier: Apache-2.0
pub mod container;
pub mod process;
pub mod types;

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, State};

use self::container::{build_container_args, container_name, detect_container_engine};
use self::process::{
    collect_staged_artifacts, configure_isolated_env, now_iso, pump_stream, read_staged_artifact,
    resolve_safe_workdir, spawn_process_group, BoundedLogBuffer, ProcessTreeGuard,
};
use self::types::{
    NativeExecutionBackendDescriptor, NativeExecutionCapabilities, NativeExecutionLogPage,
    NativeExecutionReceipt, NativeExecutionStatusResponse, NativeExecutionSubmitRequest,
    NativeExecutionUsageReceipt,
};

struct NativeJobRecord {
    state: String,
    staging_dir: PathBuf,
    container_to_kill: Option<(String, String)>,
    guard: Option<Arc<ProcessTreeGuard>>,
    logs: Arc<Mutex<BoundedLogBuffer>>,
    receipt: Option<NativeExecutionReceipt>,
}

#[derive(Default)]
pub struct ExecutionState {
    jobs: Arc<Mutex<HashMap<String, Arc<Mutex<NativeJobRecord>>>>>,
}

impl ExecutionState {
    pub fn cancel_all(&self) {
        let ids: Vec<String> = self
            .jobs
            .lock()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        for id in ids {
            let _ = self.cancel_job(&id, Some("Host shutting down".to_string()));
        }
    }

    pub fn list_backends() -> Vec<NativeExecutionBackendDescriptor> {
        let mut list = Vec::new();
        if let Some(engine) = detect_container_engine() {
            list.push(NativeExecutionBackendDescriptor {
                id: format!("local-container-{}", engine.binary()),
                kind: "local-container".to_string(),
                label: engine.label().to_string(),
                available: true,
                unavailable_reason: None,
                platforms: vec!["desktop".to_string()],
                capabilities: NativeExecutionCapabilities {
                    gpu: false,
                    network_policies: vec![
                        "none".to_string(),
                        "restricted".to_string(),
                        "full".to_string(),
                    ],
                    workspace_access_modes: vec!["none".to_string(), "read-only-mount".to_string()],
                    supports_reconnect: true,
                    max_timeout_ms: Some(3_600_000),
                },
            });
        } else {
            list.push(NativeExecutionBackendDescriptor {
                id: "local-container".to_string(),
                kind: "local-container".to_string(),
                label: "Local Container (Docker/Podman)".to_string(),
                available: false,
                unavailable_reason: Some("Docker or Podman CLI not detected on PATH".to_string()),
                platforms: vec!["desktop".to_string()],
                capabilities: NativeExecutionCapabilities {
                    gpu: false,
                    network_policies: vec!["none".to_string(), "restricted".to_string()],
                    workspace_access_modes: vec!["none".to_string(), "read-only-mount".to_string()],
                    supports_reconnect: true,
                    max_timeout_ms: Some(3_600_000),
                },
            });
        }

        list.push(NativeExecutionBackendDescriptor {
            id: "local-process".to_string(),
            kind: "local-process".to_string(),
            label: "Local Restricted Process".to_string(),
            available: true,
            unavailable_reason: None,
            platforms: vec!["desktop".to_string()],
            capabilities: NativeExecutionCapabilities {
                gpu: false,
                network_policies: vec!["full".to_string()],
                workspace_access_modes: vec!["none".to_string(), "read-only-mount".to_string()],
                supports_reconnect: true,
                max_timeout_ms: Some(3_600_000),
            },
        });

        list
    }

    pub fn submit_with_base_dir(
        &self,
        base_dir: PathBuf,
        request: NativeExecutionSubmitRequest,
    ) -> Result<(), String> {
        if request.command.trim().is_empty() {
            return Err("command must be non-empty".to_string());
        }
        let job_dir = base_dir
            .join("execution")
            .join("jobs")
            .join(&request.job_id);
        let staging_dir = job_dir.join("staging");
        std::fs::create_dir_all(&staging_dir)
            .map_err(|e| format!("Failed to create staging directory: {e}"))?;

        let (mut cmd, container_to_kill) = match request.backend_kind.as_str() {
            "local-container" => {
                let engine = detect_container_engine()
                    .ok_or_else(|| "No container engine (docker/podman) available".to_string())?;
                let args = build_container_args(&request, &staging_dir)?;
                let mut c = Command::new(engine.binary());
                c.args(args);
                (
                    c,
                    Some((engine.binary().to_string(), container_name(&request.job_id))),
                )
            }
            "local-process" => {
                let workdir = resolve_safe_workdir(&staging_dir, request.workdir.as_deref())?;
                let mut c = Command::new(&request.command);
                c.args(&request.args);
                c.current_dir(workdir);
                configure_isolated_env(&mut c, &staging_dir, request.env_allowlist.as_deref());
                (c, None)
            }
            other => return Err(format!("Unsupported native execution backend: {other}")),
        };

        let mut child = spawn_process_group(&mut cmd)?;
        let guard = Arc::new(ProcessTreeGuard::attach(&child));
        let logs = Arc::new(Mutex::new(BoundedLogBuffer::new(
            request.job_id.clone(),
            request.limits.max_log_bytes,
        )));

        let stdout_handle = child
            .stdout
            .take()
            .map(|r| pump_stream(r, "stdout", Arc::clone(&logs)));
        let stderr_handle = child
            .stderr
            .take()
            .map(|r| pump_stream(r, "stderr", Arc::clone(&logs)));

        let record = Arc::new(Mutex::new(NativeJobRecord {
            state: "running".to_string(),
            staging_dir: staging_dir.clone(),
            container_to_kill: container_to_kill.clone(),
            guard: Some(Arc::clone(&guard)),
            logs: Arc::clone(&logs),
            receipt: None,
        }));

        self.jobs
            .lock()
            .map_err(|_| "ExecutionState poisoned".to_string())?
            .insert(request.job_id.clone(), Arc::clone(&record));

        let started_at = now_iso();
        let started = Instant::now();
        let timeout = Duration::from_millis(request.limits.timeout_ms.max(10));

        std::thread::spawn(move || {
            let mut timed_out = false;
            let exit_code: Option<i32> = loop {
                match child.try_wait() {
                    Ok(Some(status)) => break status.code(),
                    Ok(None) => {
                        let already_cancelled = record
                            .lock()
                            .map(|r| r.state == "cancelled")
                            .unwrap_or(false);
                        if already_cancelled {
                            guard.terminate_tree();
                            let _ = child.kill();
                            let _ = child.wait();
                            break None;
                        }
                        if started.elapsed() >= timeout {
                            timed_out = true;
                            guard.terminate_tree();
                            let _ = child.kill();
                            if let Some((bin, cname)) = &container_to_kill {
                                let _ = Command::new(bin).args(["kill", cname]).output();
                            }
                            let _ = child.wait();
                            break None;
                        }
                        std::thread::sleep(Duration::from_millis(15));
                    }
                    Err(_) => break None,
                }
            };

            if let Some(h) = stdout_handle {
                let _ = h.join();
            }
            if let Some(h) = stderr_handle {
                let _ = h.join();
            }

            let artifacts =
                collect_staged_artifacts(&staging_dir, request.limits.max_artifact_bytes);
            let duration_ms = started.elapsed().as_millis() as u64;
            let finished_at = now_iso();

            if let Ok(mut rec) = record.lock() {
                if rec.state == "running" {
                    rec.state = if timed_out {
                        "timed_out".to_string()
                    } else if exit_code == Some(0) {
                        "succeeded".to_string()
                    } else {
                        "failed".to_string()
                    };
                }
                rec.guard = None;
                rec.receipt = Some(NativeExecutionReceipt {
                    job_id: request.job_id.clone(),
                    backend_id: request.backend_id.clone(),
                    backend_kind: request.backend_kind.clone(),
                    runtime_digest: request.image.clone(),
                    workdir: request.workdir.clone(),
                    command: request.command.clone(),
                    args: request.args.clone(),
                    exit_code,
                    started_at,
                    finished_at,
                    inputs: request.inputs.clone(),
                    artifacts,
                    usage: NativeExecutionUsageReceipt {
                        cpu_seconds: duration_ms as f64 / 1000.0,
                        duration_ms,
                    },
                    error: if timed_out {
                        Some(format!("Timed out after {}ms", request.limits.timeout_ms))
                    } else {
                        None
                    },
                });
            }
        });

        Ok(())
    }

    pub fn job_status(&self, job_id: &str) -> Result<NativeExecutionStatusResponse, String> {
        let rec_arc = self
            .jobs
            .lock()
            .map_err(|_| "ExecutionState poisoned".to_string())?
            .get(job_id)
            .cloned()
            .ok_or_else(|| format!("Unknown native execution job: {job_id}"))?;
        let rec = rec_arc
            .lock()
            .map_err(|_| "Job record poisoned".to_string())?;
        Ok(NativeExecutionStatusResponse {
            state: rec.state.clone(),
            receipt: rec.receipt.clone(),
        })
    }

    pub fn job_logs(
        &self,
        job_id: &str,
        after_cursor: u64,
        max_bytes: Option<usize>,
    ) -> Result<NativeExecutionLogPage, String> {
        let rec_arc = self
            .jobs
            .lock()
            .map_err(|_| "ExecutionState poisoned".to_string())?
            .get(job_id)
            .cloned()
            .ok_or_else(|| format!("Unknown native execution job: {job_id}"))?;
        let (done, logs) = {
            let rec = rec_arc
                .lock()
                .map_err(|_| "Job record poisoned".to_string())?;
            (rec.state != "running", Arc::clone(&rec.logs))
        };
        let guard = logs.lock().map_err(|_| "Log buffer poisoned".to_string())?;
        Ok(guard.read(after_cursor, max_bytes, done))
    }

    pub fn cancel_job(&self, job_id: &str, reason: Option<String>) -> Result<(), String> {
        let rec_arc = self
            .jobs
            .lock()
            .map_err(|_| "ExecutionState poisoned".to_string())?
            .get(job_id)
            .cloned()
            .ok_or_else(|| format!("Unknown native execution job: {job_id}"))?;
        let (guard, container_kill, logs) = {
            let mut rec = rec_arc
                .lock()
                .map_err(|_| "Job record poisoned".to_string())?;
            if rec.state != "running" {
                return Ok(());
            }
            rec.state = "cancelled".to_string();
            (
                rec.guard.clone(),
                rec.container_to_kill.clone(),
                Arc::clone(&rec.logs),
            )
        };
        if let Ok(mut buf) = logs.lock() {
            buf.append(
                "system",
                format!("Cancelled: {}\n", reason.unwrap_or_else(|| "user".into())),
                now_iso(),
            );
        }
        if let Some(g) = guard {
            g.terminate_tree();
        }
        if let Some((bin, cname)) = container_kill {
            let _ = Command::new(bin).args(["kill", &cname]).output();
        }
        Ok(())
    }

    pub fn read_artifact(&self, job_id: &str, relative_path: &str) -> Result<Vec<u8>, String> {
        let rec_arc = self
            .jobs
            .lock()
            .map_err(|_| "ExecutionState poisoned".to_string())?
            .get(job_id)
            .cloned()
            .ok_or_else(|| format!("Unknown native execution job: {job_id}"))?;
        let staging_dir = rec_arc
            .lock()
            .map_err(|_| "Job record poisoned".to_string())?
            .staging_dir
            .clone();
        read_staged_artifact(&staging_dir, relative_path)
    }
}

#[tauri::command]
pub fn execution_list_backends() -> Vec<NativeExecutionBackendDescriptor> {
    ExecutionState::list_backends()
}

#[tauri::command]
pub fn execution_submit(
    app: AppHandle,
    state: State<'_, ExecutionState>,
    request: NativeExecutionSubmitRequest,
) -> Result<(), String> {
    let base_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    state.submit_with_base_dir(base_dir, request)
}

#[tauri::command]
pub fn execution_status(
    state: State<'_, ExecutionState>,
    job_id: String,
) -> Result<NativeExecutionStatusResponse, String> {
    state.job_status(&job_id)
}

#[tauri::command]
pub fn execution_logs(
    state: State<'_, ExecutionState>,
    job_id: String,
    after_cursor: u64,
    max_bytes: Option<usize>,
) -> Result<NativeExecutionLogPage, String> {
    state.job_logs(&job_id, after_cursor, max_bytes)
}

#[tauri::command]
pub fn execution_cancel(
    state: State<'_, ExecutionState>,
    job_id: String,
    reason: Option<String>,
) -> Result<(), String> {
    state.cancel_job(&job_id, reason)
}

#[tauri::command]
pub fn execution_read_artifact(
    state: State<'_, ExecutionState>,
    job_id: String,
    relative_path: String,
) -> Result<Vec<u8>, String> {
    state.read_artifact(&job_id, &relative_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::execution::types::NativeExecutionLimits;

    fn sample_limits(timeout_ms: u64, max_log_bytes: usize) -> NativeExecutionLimits {
        NativeExecutionLimits {
            timeout_ms,
            max_memory_mb: 256,
            max_cpu_cores: 1.0,
            gpu: None,
            network_policy: "none".to_string(),
            max_artifact_bytes: 1024 * 1024,
            max_log_bytes,
        }
    }

    #[test]
    fn builds_readonly_container_args_and_rejects_direct_write() {
        let tmp = tempfile::tempdir().unwrap();
        let req = NativeExecutionSubmitRequest {
            job_id: "job-1".to_string(),
            backend_id: "local-container-docker".to_string(),
            backend_kind: "local-container".to_string(),
            image: Some("python:3.12-slim".to_string()),
            command: "python3".to_string(),
            args: vec!["-c".to_string(), "print(1)".to_string()],
            workdir: None,
            workspace_root: Some("/tmp/ws".to_string()),
            env_allowlist: None,
            inputs: vec![],
            workspace_access: "read-only-mount".to_string(),
            limits: sample_limits(5_000, 1024),
        };
        let args = build_container_args(&req, tmp.path()).unwrap();
        assert!(args.contains(&"--network".to_string()));
        assert!(args.contains(&"none".to_string()));
        assert!(args.iter().any(|a| a == "/tmp/ws:/workspace:ro"));

        let mut bad = req;
        bad.workspace_access = "direct-write".to_string();
        assert!(build_container_args(&bad, tmp.path()).is_err());
    }

    #[test]
    fn isolates_environment_collects_artifacts_and_truncates_logs() {
        let tmp = tempfile::tempdir().unwrap();
        let state = ExecutionState::default();

        std::env::set_var("TANO_EXEC_TEST_SAFE", "visible");
        std::env::set_var("TANO_EXEC_TEST_SECRET_TOKEN", "must-hide");

        let (cmd, args) = if cfg!(windows) {
            (
                "cmd".to_string(),
                vec![
                    "/C".to_string(),
                    "echo SAFE=%TANO_EXEC_TEST_SAFE% SECRET=%TANO_EXEC_TEST_SECRET_TOKEN% & echo hello > out.txt".to_string(),
                ],
            )
        } else {
            (
                "sh".to_string(),
                vec![
                    "-c".to_string(),
                    "echo SAFE=$TANO_EXEC_TEST_SAFE SECRET=$TANO_EXEC_TEST_SECRET_TOKEN; echo hello > out.txt".to_string(),
                ],
            )
        };

        state
            .submit_with_base_dir(
                tmp.path().to_path_buf(),
                NativeExecutionSubmitRequest {
                    job_id: "job-env".to_string(),
                    backend_id: "local-process".to_string(),
                    backend_kind: "local-process".to_string(),
                    image: None,
                    command: cmd,
                    args,
                    workdir: None,
                    workspace_root: None,
                    env_allowlist: Some(vec![
                        "TANO_EXEC_TEST_SAFE".to_string(),
                        "TANO_EXEC_TEST_SECRET_TOKEN".to_string(),
                    ]),
                    inputs: vec![],
                    workspace_access: "none".to_string(),
                    limits: sample_limits(5_000, 4096),
                },
            )
            .unwrap();

        for _ in 0..100 {
            let status = state.job_status("job-env").unwrap();
            if status.state != "running" {
                assert_eq!(status.state, "succeeded");
                let receipt = status.receipt.unwrap();
                assert!(receipt
                    .artifacts
                    .iter()
                    .any(|a| a.relative_path == "out.txt"));
                let bytes = state.read_artifact("job-env", "out.txt").unwrap();
                assert!(String::from_utf8_lossy(&bytes).contains("hello"));
                assert!(state.read_artifact("job-env", "../escape.txt").is_err());
                let logs = state.job_logs("job-env", 0, None).unwrap();
                let combined: String = logs.chunks.iter().map(|c| c.text.as_str()).collect();
                assert!(combined.contains("SAFE=visible"));
                assert!(!combined.contains("must-hide"));
                return;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        panic!("job-env did not finish in time");
    }

    #[test]
    fn enforces_timeout_and_bounded_log_ring_buffer() {
        let mut buf = BoundedLogBuffer::new("j".into(), 64);
        for _ in 0..10 {
            buf.append("stdout", "0123456789abcdef".into(), "0Z".into());
        }
        assert!(buf.is_truncated());
        let page = buf.read(0, None, true);
        let total: usize = page.chunks.iter().map(|c| c.text.len()).sum();
        assert!(total <= 64);

        let tmp = tempfile::tempdir().unwrap();
        let state = ExecutionState::default();
        let (cmd, args) = if cfg!(windows) {
            (
                "powershell".to_string(),
                vec![
                    "-NoProfile".to_string(),
                    "-Command".to_string(),
                    "Start-Sleep -Seconds 5".to_string(),
                ],
            )
        } else {
            ("sleep".to_string(), vec!["5".to_string()])
        };
        state
            .submit_with_base_dir(
                tmp.path().to_path_buf(),
                NativeExecutionSubmitRequest {
                    job_id: "job-timeout".to_string(),
                    backend_id: "local-process".to_string(),
                    backend_kind: "local-process".to_string(),
                    image: None,
                    command: cmd,
                    args,
                    workdir: None,
                    workspace_root: None,
                    env_allowlist: None,
                    inputs: vec![],
                    workspace_access: "none".to_string(),
                    limits: sample_limits(150, 512),
                },
            )
            .unwrap();

        for _ in 0..100 {
            let status = state.job_status("job-timeout").unwrap();
            if status.state != "running" {
                assert_eq!(status.state, "timed_out");
                return;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        panic!("job-timeout did not time out as expected");
    }
}
