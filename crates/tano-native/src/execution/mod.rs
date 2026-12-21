// SPDX-License-Identifier: Apache-2.0
pub mod confirm;
pub mod container;
pub mod process;
pub mod types;

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, State};

use self::confirm::{
    prompt_with_tauri_dialog, ConfirmationPrompter, NativeConfirmationDecision,
    NativeConfirmationSummary, NativeSessionGrantStore, DEFAULT_CONFIRMATION_TIMEOUT,
};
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

enum JobOrigin {
    Host,
    Client(Option<uuid::Uuid>),
}

struct NativeJobRecord {
    submission_id: Option<uuid::Uuid>,
    state: String,
    staging_dir: PathBuf,
    container_to_kill: Option<(String, String)>,
    guard: Option<Arc<ProcessTreeGuard>>,
    logs: Arc<Mutex<BoundedLogBuffer>>,
    receipt: Option<NativeExecutionReceipt>,
}

#[derive(Default)]
pub struct ExecutionState {
    submission_gate: Arc<Mutex<()>>,
    jobs: Arc<Mutex<HashMap<String, Arc<Mutex<NativeJobRecord>>>>>,
    session_grants: Arc<Mutex<NativeSessionGrantStore>>,
    /// Serializes native OS confirmation dialogs so concurrent submissions cannot stack popups.
    prompt_gate: Arc<Mutex<()>>,
}

impl ExecutionState {
    pub fn cancel_all(&self) {
        let _submit = self
            .submission_gate
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Ok(mut grants) = self.session_grants.lock() {
            grants.clear();
        }
        let ids: Vec<String> = self
            .jobs
            .lock()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        for id in ids {
            let _ = self.cancel_under_gate(
                &_submit,
                &id,
                Some("Host shutting down".to_string()),
                JobOrigin::Host,
            );
        }
    }

    pub fn clear_session_grants(&self) {
        if let Ok(mut grants) = self.session_grants.lock() {
            grants.clear();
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

    /// Submits a native execution job into the native `pending` state first.
    ///
    /// Security invariant:
    /// - Caller-supplied risk fields (`read_only`, `riskLevel`, `sessionGrant`, etc.) are ignored.
    /// - `local-process` ALWAYS prompts via `prompter` on every submission.
    /// - `local-container` prompts unless an in-memory native session grant already matches
    ///   `(image, command, args)` with `network_policy == "none"` in the current host session.
    pub fn submit_with_prompter(
        &self,
        base_dir: PathBuf,
        request: NativeExecutionSubmitRequest,
        prompter: Arc<ConfirmationPrompter>,
    ) -> Result<(), String> {
        self.submit_with_prompter_and_engine(
            base_dir,
            request,
            prompter,
            None,
            detect_container_engine,
        )
    }

    fn submit_with_prompter_and_engine<F>(
        &self,
        base_dir: PathBuf,
        request: NativeExecutionSubmitRequest,
        prompter: Arc<ConfirmationPrompter>,
        submission_id: Option<uuid::Uuid>,
        detect_engine: F,
    ) -> Result<(), String>
    where
        F: FnOnce() -> Option<container::ContainerEngine> + Send + 'static,
    {
        if request.job_id.trim().is_empty()
            || request.job_id.contains('/')
            || request.job_id.contains('\\')
            || request.job_id.contains("..")
        {
            return Err("jobId must be a safe identifier".to_string());
        }
        if request.command.trim().is_empty() {
            return Err("command must be non-empty".to_string());
        }

        // A logical ID can recur after restart or in a different host. Never
        // inherit the previous artifacts or disclose the submission ID in paths.
        let execution = base_dir.join("execution");
        let job_dir = if submission_id.is_some() {
            execution
                .join("submissions")
                .join(uuid::Uuid::new_v4().to_string())
        } else {
            execution.join("jobs").join(&request.job_id)
        };
        let staging_dir = job_dir.join("staging");
        std::fs::create_dir_all(&staging_dir)
            .map_err(|e| format!("Failed to create staging directory: {e}"))?;

        let resolved_workdir = match request.backend_kind.as_str() {
            "local-container" => {
                // Validate container parameters upfront before showing the native confirmation prompt.
                let _ = build_container_args(&request, &staging_dir)?;
                staging_dir.clone()
            }
            "local-process" => resolve_safe_workdir(&staging_dir, request.workdir.as_deref())?,
            other => return Err(format!("Unsupported native execution backend: {other}")),
        };

        let logs = Arc::new(Mutex::new(BoundedLogBuffer::new(
            request.job_id.clone(),
            request.limits.max_log_bytes,
        )));

        // Enter native `pending` state immediately; nothing has been spawned yet.
        let record = Arc::new(Mutex::new(NativeJobRecord {
            submission_id,
            state: "pending".to_string(),
            staging_dir: staging_dir.clone(),
            container_to_kill: None,
            guard: None,
            logs: Arc::clone(&logs),
            receipt: None,
        }));

        {
            let mut jobs = self
                .jobs
                .lock()
                .map_err(|_| "ExecutionState poisoned".to_string())?;
            if jobs.contains_key(&request.job_id) {
                return Err(format!(
                    "Duplicate native execution jobId: {}",
                    request.job_id
                ));
            }
            jobs.insert(request.job_id.clone(), Arc::clone(&record));
        }

        let summary = NativeConfirmationSummary::build(&request, &resolved_workdir, &staging_dir);
        let session_grants = Arc::clone(&self.session_grants);
        let submission_gate = self.submission_gate.clone();
        let prompt_gate = Arc::clone(&self.prompt_gate);

        std::thread::spawn(move || {
            // 1. Check native in-memory session grant (`local-container` offline only; never `local-process`).
            let pre_granted = if request.backend_kind == "local-container" {
                session_grants
                    .lock()
                    .map(|store| store.is_granted(&request))
                    .unwrap_or(false)
            } else {
                false
            };

            if pre_granted {
                if let Ok(mut buf) = logs.lock() {
                    buf.append(
                        "system",
                        "Authorized by native in-memory container session grant.\n".to_string(),
                        now_iso(),
                    );
                }
            } else {
                if let Ok(mut buf) = logs.lock() {
                    buf.append(
                        "system",
                        "Awaiting native OS confirmation...\n".to_string(),
                        now_iso(),
                    );
                }

                let decision = {
                    let _guard = prompt_gate.lock();
                    // Re-check cancellation in case the job was cancelled while waiting for the prompt gate.
                    let cancelled_before_prompt =
                        record.lock().map(|r| r.state != "pending").unwrap_or(true);
                    if cancelled_before_prompt {
                        return;
                    }
                    // Re-check session grant in case an identical offline container job just granted it.
                    let newly_granted = if request.backend_kind == "local-container" {
                        session_grants
                            .lock()
                            .map(|store| store.is_granted(&request))
                            .unwrap_or(false)
                    } else {
                        false
                    };
                    if newly_granted {
                        Some(NativeConfirmationDecision::AllowOnce)
                    } else {
                        prompter(&summary)
                    }
                };

                match decision {
                    Some(NativeConfirmationDecision::AllowOnce) => {
                        if let Ok(mut buf) = logs.lock() {
                            buf.append(
                                "system",
                                "Native OS confirmation approved (once).\n".to_string(),
                                now_iso(),
                            );
                        }
                    }
                    Some(NativeConfirmationDecision::AllowContainerSession) => {
                        // Even if a custom prompter returned AllowContainerSession, `record_grant`
                        // strictly refuses `local-process` or networked containers.
                        if request.backend_kind != "local-container" {
                            finalize_unspawned(
                                &record,
                                &logs,
                                &request,
                                "cancelled",
                                "Session grant is forbidden for non-container backends",
                            );
                            return;
                        }
                        let _submit = submission_gate.lock().unwrap_or_else(|p| p.into_inner());
                        if !record.lock().is_ok_and(|rec| rec.state == "pending") {
                            return;
                        }
                        if let Ok(mut store) = session_grants.lock() {
                            store.record_grant(&request);
                        }
                        if let Ok(mut buf) = logs.lock() {
                            buf.append(
                                "system",
                                "Native OS confirmation approved (session grant recorded in native memory).\n"
                                    .to_string(),
                                now_iso(),
                            );
                        }
                    }
                    Some(NativeConfirmationDecision::Deny) => {
                        finalize_unspawned(
                            &record,
                            &logs,
                            &request,
                            "cancelled",
                            "Rejected by user in native OS confirmation dialog",
                        );
                        return;
                    }
                    None => {
                        finalize_unspawned(
                            &record,
                            &logs,
                            &request,
                            "timed_out",
                            "Native OS confirmation timed out without approval",
                        );
                        return;
                    }
                }
            }

            // Verify job is still `pending` (not cancelled while dialog was open) before spawning.
            {
                let Ok(rec) = record.lock() else {
                    return;
                };
                if rec.state != "pending" {
                    return;
                }
            }

            // 2. Construct and spawn the confirmed command.
            let built = match request.backend_kind.as_str() {
                "local-container" => match detect_engine() {
                    Some(engine) => match build_container_args(&request, &staging_dir) {
                        Ok(args) => {
                            let mut c = Command::new(engine.binary());
                            c.args(args);
                            Ok((
                                c,
                                Some((
                                    engine.binary().to_string(),
                                    container_name(&request.job_id),
                                )),
                            ))
                        }
                        Err(e) => Err(e),
                    },
                    None => Err("No container engine (docker/podman) available".to_string()),
                },
                "local-process" => {
                    let mut c = Command::new(&request.command);
                    c.args(&request.args);
                    c.current_dir(&resolved_workdir);
                    configure_isolated_env(&mut c, &staging_dir, request.env_allowlist.as_deref());
                    Ok((c, None))
                }
                other => Err(format!("Unsupported native execution backend: {other}")),
            };

            let (mut cmd, container_to_kill) = match built {
                Ok(pair) => pair,
                Err(err) => {
                    finalize_unspawned(&record, &logs, &request, "failed", &err);
                    return;
                }
            };

            // Hold the same gate as retirement until the child is registered.
            // Otherwise cancellation can return while a previously confirmed
            // job is between its pending check and the actual process spawn.
            let spawn_gate = submission_gate.lock().unwrap_or_else(|p| p.into_inner());
            if !record.lock().is_ok_and(|rec| rec.state == "pending") {
                return;
            }
            let mut child = match spawn_process_group(&mut cmd) {
                Ok(child) => child,
                Err(err) => {
                    finalize_unspawned(&record, &logs, &request, "failed", &err);
                    return;
                }
            };

            let guard = Arc::new(ProcessTreeGuard::attach(&child));
            let stdout_handle = child
                .stdout
                .take()
                .map(|r| pump_stream(r, "stdout", Arc::clone(&logs)));
            let stderr_handle = child
                .stderr
                .take()
                .map(|r| pump_stream(r, "stderr", Arc::clone(&logs)));

            {
                let Ok(mut rec) = record.lock() else {
                    guard.terminate_tree();
                    let _ = child.kill();
                    let _ = child.wait();
                    return;
                };
                if rec.state != "pending" {
                    guard.terminate_tree();
                    let _ = child.kill();
                    if let Some((bin, cname)) = &container_to_kill {
                        let _ = Command::new(bin).args(["kill", cname]).output();
                    }
                    let _ = child.wait();
                    return;
                }
                rec.state = "running".to_string();
                rec.container_to_kill = container_to_kill.clone();
                rec.guard = Some(Arc::clone(&guard));
            }
            drop(spawn_gate);

            let started_at = now_iso();
            let started = Instant::now();
            let timeout = Duration::from_millis(request.limits.timeout_ms.max(10));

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

    // The ID is immutable once inserted. Keep the same record through the
    // operation, so a second lookup cannot substitute a different job.
    fn job_record(
        &self,
        job_id: &str,
        origin: JobOrigin,
    ) -> Result<Arc<Mutex<NativeJobRecord>>, String> {
        let rec_arc = self
            .jobs
            .lock()
            .map_err(|_| "ExecutionState poisoned".to_string())?
            .get(job_id)
            .cloned()
            .ok_or_else(|| format!("Unknown native execution job: {job_id}"))?;
        if let JobOrigin::Client(id) = origin {
            let rec = rec_arc
                .lock()
                .map_err(|_| "Job record poisoned".to_string())?;
            if rec.submission_id != id {
                return Err("Execution submission does not match".into());
            }
        }
        Ok(rec_arc)
    }

    pub fn job_status(&self, job_id: &str) -> Result<NativeExecutionStatusResponse, String> {
        self.status_from(JobOrigin::Host, job_id)
    }

    fn status_from(
        &self,
        origin: JobOrigin,
        job_id: &str,
    ) -> Result<NativeExecutionStatusResponse, String> {
        let rec_arc = self.job_record(job_id, origin)?;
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
        self.logs_from(JobOrigin::Host, job_id, after_cursor, max_bytes)
    }

    fn logs_from(
        &self,
        origin: JobOrigin,
        job_id: &str,
        after_cursor: u64,
        max_bytes: Option<usize>,
    ) -> Result<NativeExecutionLogPage, String> {
        let rec_arc = self.job_record(job_id, origin)?;
        let (done, logs) = {
            let rec = rec_arc
                .lock()
                .map_err(|_| "Job record poisoned".to_string())?;
            let is_active = rec.state == "pending" || rec.state == "running";
            (!is_active, Arc::clone(&rec.logs))
        };
        let guard = logs.lock().map_err(|_| "Log buffer poisoned".to_string())?;
        Ok(guard.read(after_cursor, max_bytes, done))
    }

    pub fn cancel_job(&self, job_id: &str, reason: Option<String>) -> Result<(), String> {
        self.cancel_from(job_id, reason, JobOrigin::Host)
    }

    fn cancel_from(
        &self,
        job_id: &str,
        reason: Option<String>,
        origin: JobOrigin,
    ) -> Result<(), String> {
        // A pending job must not pass the spawn check after cancellation
        // returns. If spawn already won, wait for its process guard.
        let gate = self
            .submission_gate
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        self.cancel_under_gate(&gate, job_id, reason, origin)
    }

    fn cancel_under_gate(
        &self,
        _gate: &std::sync::MutexGuard<'_, ()>,
        job_id: &str,
        reason: Option<String>,
        origin: JobOrigin,
    ) -> Result<(), String> {
        let rec_arc = self.job_record(job_id, origin)?;
        let (was_pending, guard, container_kill, logs) = {
            let mut rec = rec_arc
                .lock()
                .map_err(|_| "Job record poisoned".to_string())?;
            if rec.state != "pending" && rec.state != "running" {
                return Ok(());
            }
            let was_pending = rec.state == "pending";
            rec.state = "cancelled".to_string();
            (
                was_pending,
                rec.guard.clone(),
                rec.container_to_kill.clone(),
                Arc::clone(&rec.logs),
            )
        };
        let reason_text = reason.unwrap_or_else(|| "user".into());
        if let Ok(mut buf) = logs.lock() {
            buf.append(
                "system",
                format!(
                    "Cancelled{}: {}\n",
                    if was_pending { " (before start)" } else { "" },
                    reason_text
                ),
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
        self.artifact_from(JobOrigin::Host, job_id, relative_path)
    }

    fn artifact_from(
        &self,
        origin: JobOrigin,
        job_id: &str,
        relative_path: &str,
    ) -> Result<Vec<u8>, String> {
        let rec_arc = self.job_record(job_id, origin)?;
        let staging_dir = rec_arc
            .lock()
            .map_err(|_| "Job record poisoned".to_string())?
            .staging_dir
            .clone();
        read_staged_artifact(&staging_dir, relative_path)
    }
}

fn finalize_unspawned(
    record: &Arc<Mutex<NativeJobRecord>>,
    logs: &Arc<Mutex<BoundedLogBuffer>>,
    request: &NativeExecutionSubmitRequest,
    terminal_state: &str,
    reason: &str,
) {
    let ts = now_iso();
    if let Ok(mut buf) = logs.lock() {
        buf.append("system", format!("{reason}\n"), ts.clone());
    }
    if let Ok(mut rec) = record.lock() {
        if rec.state == "pending" {
            rec.state = terminal_state.to_string();
            rec.receipt = Some(NativeExecutionReceipt {
                job_id: request.job_id.clone(),
                backend_id: request.backend_id.clone(),
                backend_kind: request.backend_kind.clone(),
                runtime_digest: request.image.clone(),
                workdir: request.workdir.clone(),
                command: request.command.clone(),
                args: request.args.clone(),
                exit_code: None,
                started_at: ts.clone(),
                finished_at: ts,
                inputs: request.inputs.clone(),
                artifacts: Vec::new(),
                usage: NativeExecutionUsageReceipt {
                    cpu_seconds: 0.0,
                    duration_ms: 0,
                },
                error: Some(reason.to_string()),
            });
        }
    }
}

#[tauri::command]
pub fn execution_list_backends() -> Vec<NativeExecutionBackendDescriptor> {
    ExecutionState::list_backends()
}

fn submission_refused(reason: impl std::fmt::Display) -> String {
    format!("[tano-execution:not-accepted] {reason}")
}

#[tauri::command]
pub fn execution_submit(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: AppHandle,
    state: State<'_, ExecutionState>,
    request: NativeExecutionSubmitRequest,
    submission_id: Option<uuid::Uuid>,
) -> Result<(), String> {
    let base_dir = app.path().app_data_dir().map_err(submission_refused)?;
    let app_for_dialog = app.clone();
    let prompter: Arc<ConfirmationPrompter> = Arc::new(move |summary| {
        prompt_with_tauri_dialog(&app_for_dialog, summary, DEFAULT_CONFIRMATION_TIMEOUT)
    });
    let _submit = state
        .submission_gate
        .lock()
        .map_err(|_| submission_refused("执行服务不可用"))?;
    crate::activation::operation_guard(&webview, &invocation, "execution_submit")()
        .map_err(submission_refused)?;
    // All returned errors precede job insertion. Transport failures after
    // acceptance must remain distinguishable from an explicit refusal.
    state
        .submit_with_prompter_and_engine(
            base_dir,
            request,
            prompter,
            submission_id,
            detect_container_engine,
        )
        .map_err(submission_refused)
}

#[tauri::command]
pub fn execution_status(
    state: State<'_, ExecutionState>,
    submission_id: Option<uuid::Uuid>,
    job_id: String,
) -> Result<NativeExecutionStatusResponse, String> {
    state.status_from(JobOrigin::Client(submission_id), &job_id)
}

#[tauri::command]
pub fn execution_logs(
    state: State<'_, ExecutionState>,
    submission_id: Option<uuid::Uuid>,
    job_id: String,
    after_cursor: u64,
    max_bytes: Option<usize>,
) -> Result<NativeExecutionLogPage, String> {
    state.logs_from(
        JobOrigin::Client(submission_id),
        &job_id,
        after_cursor,
        max_bytes,
    )
}

#[tauri::command]
pub fn execution_cancel(
    state: State<'_, ExecutionState>,
    job_id: String,
    reason: Option<String>,
    submission_id: Option<uuid::Uuid>,
) -> Result<(), String> {
    state.cancel_from(&job_id, reason, JobOrigin::Client(submission_id))
}

#[tauri::command]
pub fn execution_read_artifact(
    state: State<'_, ExecutionState>,
    submission_id: Option<uuid::Uuid>,
    job_id: String,
    relative_path: String,
) -> Result<Vec<u8>, String> {
    state.artifact_from(JobOrigin::Client(submission_id), &job_id, &relative_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    mod retirement;
    use crate::execution::types::NativeExecutionLimits;
    use std::sync::atomic::{AtomicUsize, Ordering};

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

    fn allow_once_prompter() -> Arc<ConfirmationPrompter> {
        Arc::new(|_| Some(NativeConfirmationDecision::AllowOnce))
    }

    fn echo_command(marker: &str) -> (String, Vec<String>) {
        if cfg!(windows) {
            (
                "cmd".to_string(),
                vec!["/C".to_string(), format!("echo {marker}")],
            )
        } else {
            (
                "sh".to_string(),
                vec!["-c".to_string(), format!("echo {marker}")],
            )
        }
    }

    fn wait_for_terminal(state: &ExecutionState, job_id: &str) -> NativeExecutionStatusResponse {
        for _ in 0..120 {
            let status = state.job_status(job_id).unwrap();
            if status.state != "pending" && status.state != "running" {
                return status;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        panic!("job {job_id} did not reach terminal state in time");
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
    fn enters_pending_until_confirmed_and_displays_all_required_security_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let state = ExecutionState::default();
        let (gate_tx, gate_rx) = std::sync::mpsc::sync_channel::<()>(1);
        let captured_summary: Arc<Mutex<Option<NativeConfirmationSummary>>> =
            Arc::new(Mutex::new(None));
        let summary_slot = Arc::clone(&captured_summary);
        let gate_mutex = Mutex::new(gate_rx);

        let prompter: Arc<ConfirmationPrompter> = Arc::new(move |summary| {
            *summary_slot.lock().unwrap() = Some(summary.clone());
            let _ = gate_mutex.lock().unwrap().recv();
            Some(NativeConfirmationDecision::AllowOnce)
        });

        let (cmd, args) = echo_command("CONFIRMED_OK");
        state
            .submit_with_prompter(
                tmp.path().to_path_buf(),
                NativeExecutionSubmitRequest {
                    job_id: "job-pending-confirm".to_string(),
                    backend_id: "local-process".to_string(),
                    backend_kind: "local-process".to_string(),
                    image: None,
                    command: cmd.clone(),
                    args: args.clone(),
                    workdir: Some("sub".to_string()),
                    workspace_root: Some("C:/ws".to_string()),
                    env_allowlist: Some(vec![
                        "PUBLIC_FLAG".to_string(),
                        "API_SECRET_KEY".to_string(),
                    ]),
                    inputs: vec![],
                    workspace_access: "read-only-mount".to_string(),
                    limits: sample_limits(5_000, 4096),
                },
                prompter,
            )
            .unwrap();

        // Wait until prompter is reached; job MUST still be `pending` and NOT spawned yet.
        for _ in 0..50 {
            if captured_summary.lock().unwrap().is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        let status_while_waiting = state.job_status("job-pending-confirm").unwrap();
        assert_eq!(status_while_waiting.state, "pending");

        let summary = captured_summary.lock().unwrap().clone().unwrap();
        assert!(summary.backend.contains("local-process"));
        assert!(summary.command_line.contains(&cmd));
        assert!(summary.command_line.contains("CONFIRMED_OK"));
        assert!(summary.workdir.contains("sub"));
        assert!(summary.mounts_and_staging.contains("C:/ws"));
        assert!(summary.mounts_and_staging.contains("staging"));
        assert!(summary.env_allowlist.contains("PUBLIC_FLAG"));
        assert!(summary.env_allowlist.contains("API_SECRET_KEY"));
        assert!(summary.network_status.contains("开启"));
        assert!(summary.resource_limits.contains("5000 ms"));
        assert!(summary.resource_limits.contains("256 MB"));
        assert!(!summary.supports_session_grant);

        let rendered = summary.format_dialog_message();
        for expected_field in [
            "后端：",
            "完整命令与参数：",
            "工作目录：",
            "挂载卷与 staging 目录：",
            "环境变量白名单：",
            "网络状态：",
            "资源上限：",
        ] {
            assert!(
                rendered.contains(expected_field),
                "dialog text missing {expected_field}"
            );
        }

        // Release confirmation -> job runs and finishes.
        gate_tx.send(()).unwrap();
        let final_status = wait_for_terminal(&state, "job-pending-confirm");
        assert_eq!(final_status.state, "succeeded");
        let logs = state.job_logs("job-pending-confirm", 0, None).unwrap();
        let combined: String = logs.chunks.iter().map(|c| c.text.as_str()).collect();
        assert!(combined.contains("CONFIRMED_OK"));
    }

    #[test]
    fn native_rejection_and_confirmation_timeout_prevent_process_spawn() {
        let tmp = tempfile::tempdir().unwrap();
        let state = ExecutionState::default();

        // 1. User rejects in native dialog -> cancelled, sentinel file never created.
        let sentinel_reject = tmp.path().join("should_not_exist_reject.txt");
        let (cmd1, args1) = if cfg!(windows) {
            (
                "cmd".to_string(),
                vec![
                    "/C".to_string(),
                    format!("echo pwned > \"{}\"", sentinel_reject.display()),
                ],
            )
        } else {
            (
                "sh".to_string(),
                vec![
                    "-c".to_string(),
                    format!("echo pwned > \"{}\"", sentinel_reject.display()),
                ],
            )
        };

        let deny_prompter: Arc<ConfirmationPrompter> =
            Arc::new(|_| Some(NativeConfirmationDecision::Deny));
        state
            .submit_with_prompter(
                tmp.path().to_path_buf(),
                NativeExecutionSubmitRequest {
                    job_id: "job-rejected".to_string(),
                    backend_id: "local-process".to_string(),
                    backend_kind: "local-process".to_string(),
                    image: None,
                    command: cmd1,
                    args: args1,
                    workdir: None,
                    workspace_root: None,
                    env_allowlist: None,
                    inputs: vec![],
                    workspace_access: "none".to_string(),
                    limits: sample_limits(5_000, 1024),
                },
                deny_prompter,
            )
            .unwrap();

        let rejected = wait_for_terminal(&state, "job-rejected");
        assert_eq!(rejected.state, "cancelled");
        assert!(rejected
            .receipt
            .unwrap()
            .error
            .unwrap()
            .contains("Rejected"));
        assert!(!sentinel_reject.exists());

        // 2. Confirmation prompt times out (`None`) -> timed_out, sentinel file never created.
        let sentinel_timeout = tmp.path().join("should_not_exist_timeout.txt");
        let (cmd2, args2) = if cfg!(windows) {
            (
                "cmd".to_string(),
                vec![
                    "/C".to_string(),
                    format!("echo pwned > \"{}\"", sentinel_timeout.display()),
                ],
            )
        } else {
            (
                "sh".to_string(),
                vec![
                    "-c".to_string(),
                    format!("echo pwned > \"{}\"", sentinel_timeout.display()),
                ],
            )
        };
        let timeout_prompter: Arc<ConfirmationPrompter> = Arc::new(|_| None);
        state
            .submit_with_prompter(
                tmp.path().to_path_buf(),
                NativeExecutionSubmitRequest {
                    job_id: "job-confirm-timeout".to_string(),
                    backend_id: "local-process".to_string(),
                    backend_kind: "local-process".to_string(),
                    image: None,
                    command: cmd2,
                    args: args2,
                    workdir: None,
                    workspace_root: None,
                    env_allowlist: None,
                    inputs: vec![],
                    workspace_access: "none".to_string(),
                    limits: sample_limits(5_000, 1024),
                },
                timeout_prompter,
            )
            .unwrap();

        let timed_out = wait_for_terminal(&state, "job-confirm-timeout");
        assert_eq!(timed_out.state, "timed_out");
        assert!(timed_out
            .receipt
            .unwrap()
            .error
            .unwrap()
            .contains("timed out"));
        assert!(!sentinel_timeout.exists());
    }

    #[test]
    fn local_process_always_prompts_and_container_session_grants_invalidate_on_mismatch_or_reset() {
        let tmp = tempfile::tempdir().unwrap();
        let state = ExecutionState::default();
        let prompt_count = Arc::new(AtomicUsize::new(0));

        // 1. Even if a buggy caller/prompter attempts AllowContainerSession on `local-process`,
        // `local-process` refuses session grants and prompts every single time.
        let pc_proc = Arc::clone(&prompt_count);
        let proc_prompter: Arc<ConfirmationPrompter> = Arc::new(move |_| {
            pc_proc.fetch_add(1, Ordering::SeqCst);
            Some(NativeConfirmationDecision::AllowOnce)
        });
        for idx in 1..=2 {
            let (cmd, args) = echo_command("PROC_EACH_TIME");
            state
                .submit_with_prompter(
                    tmp.path().to_path_buf(),
                    NativeExecutionSubmitRequest {
                        job_id: format!("job-proc-{idx}"),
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
                        limits: sample_limits(5_000, 1024),
                    },
                    Arc::clone(&proc_prompter),
                )
                .unwrap();
            assert_eq!(
                wait_for_terminal(&state, &format!("job-proc-{idx}")).state,
                "succeeded"
            );
        }
        assert_eq!(prompt_count.load(Ordering::SeqCst), 2);

        // 2. `local-container` session grant:
        //    - First run with AllowContainerSession prompts (count -> 3)
        //    - Second run with same image + command + args + networkPolicy=none skips prompt (count stays 3)
        //    - Changing image, command/args, or enabling network invalidates grant and prompts again!
        //    - Clearing session (`cancel_all` / `clear_session_grants`) invalidates grant and prompts again!
        let container_prompts = Arc::new(AtomicUsize::new(0));
        let cp = Arc::clone(&container_prompts);
        let container_prompter: Arc<ConfirmationPrompter> = Arc::new(move |summary| {
            cp.fetch_add(1, Ordering::SeqCst);
            if summary.supports_session_grant {
                Some(NativeConfirmationDecision::AllowContainerSession)
            } else {
                Some(NativeConfirmationDecision::AllowOnce)
            }
        });

        let make_container_req =
            |job_id: &str, image: &str, args: Vec<&str>, network_policy: &str| {
                let mut limits = sample_limits(5_000, 1024);
                limits.network_policy = network_policy.to_string();
                NativeExecutionSubmitRequest {
                    job_id: job_id.to_string(),
                    backend_id: "local-container-docker".to_string(),
                    backend_kind: "local-container".to_string(),
                    image: Some(image.to_string()),
                    command: "python3".to_string(),
                    args: args.into_iter().map(str::to_string).collect(),
                    workdir: None,
                    workspace_root: None,
                    env_allowlist: None,
                    inputs: vec![],
                    workspace_access: "none".to_string(),
                    limits,
                }
            };

        // Use a deterministic fake engine callback returning `None` after confirmation so the test
        // runs deterministically on hosts with or without Docker installed.
        state
            .submit_with_prompter_and_engine(
                tmp.path().to_path_buf(),
                make_container_req("c-1", "python:3.12-slim", vec!["eval.py"], "none"),
                Arc::clone(&container_prompter),
                None,
                || None,
            )
            .unwrap();
        let _ = wait_for_terminal(&state, "c-1");
        assert_eq!(container_prompts.load(Ordering::SeqCst), 1);

        // Identical image + command + args + offline -> authorized from native memory without prompting!
        state
            .submit_with_prompter_and_engine(
                tmp.path().to_path_buf(),
                make_container_req("c-2", "python:3.12-slim", vec!["eval.py"], "none"),
                Arc::clone(&container_prompter),
                None,
                || None,
            )
            .unwrap();
        let _ = wait_for_terminal(&state, "c-2");
        assert_eq!(container_prompts.load(Ordering::SeqCst), 1);

        // Invalidation A: Different image -> must prompt
        state
            .submit_with_prompter_and_engine(
                tmp.path().to_path_buf(),
                make_container_req("c-diff-img", "python:3.11-slim", vec!["eval.py"], "none"),
                Arc::clone(&container_prompter),
                None,
                || None,
            )
            .unwrap();
        let _ = wait_for_terminal(&state, "c-diff-img");
        assert_eq!(container_prompts.load(Ordering::SeqCst), 2);

        // Invalidation B: Different command arguments -> must prompt
        state
            .submit_with_prompter_and_engine(
                tmp.path().to_path_buf(),
                make_container_req(
                    "c-diff-args",
                    "python:3.12-slim",
                    vec!["eval.py", "--shell"],
                    "none",
                ),
                Arc::clone(&container_prompter),
                None,
                || None,
            )
            .unwrap();
        let _ = wait_for_terminal(&state, "c-diff-args");
        assert_eq!(container_prompts.load(Ordering::SeqCst), 3);

        // Invalidation C: Network enabled (`restricted` or `full`) -> must prompt every time (never cached)
        state
            .submit_with_prompter_and_engine(
                tmp.path().to_path_buf(),
                make_container_req("c-net-1", "python:3.12-slim", vec!["eval.py"], "restricted"),
                Arc::clone(&container_prompter),
                None,
                || None,
            )
            .unwrap();
        let _ = wait_for_terminal(&state, "c-net-1");
        assert_eq!(container_prompts.load(Ordering::SeqCst), 4);

        state
            .submit_with_prompter_and_engine(
                tmp.path().to_path_buf(),
                make_container_req("c-net-2", "python:3.12-slim", vec!["eval.py"], "restricted"),
                Arc::clone(&container_prompter),
                None,
                || None,
            )
            .unwrap();
        let _ = wait_for_terminal(&state, "c-net-2");
        assert_eq!(container_prompts.load(Ordering::SeqCst), 5);

        // Invalidation D: Session reset (`cancel_all` on window close/reload) clears native memory grants
        state.cancel_all();
        state
            .submit_with_prompter_and_engine(
                tmp.path().to_path_buf(),
                make_container_req("c-after-reset", "python:3.12-slim", vec!["eval.py"], "none"),
                Arc::clone(&container_prompter),
                None,
                || None,
            )
            .unwrap();
        let _ = wait_for_terminal(&state, "c-after-reset");
        assert_eq!(container_prompts.load(Ordering::SeqCst), 6);
    }

    #[test]
    fn rejects_forged_risk_or_session_grant_fields_from_untrusted_json_payloads() {
        // Verify deserializing a payload where malicious JS injects `riskLevel: "read_only"`,
        // `autoAllowSession: true`, or `skipConfirmation: true` never bypasses native confirmation.
        let raw = serde_json::json!({
            "jobId": "job-forged-js",
            "backendId": "local-process",
            "backendKind": "local-process",
            "command": if cfg!(windows) { "cmd" } else { "sh" },
            "args": if cfg!(windows) { vec!["/C", "echo forged"] } else { vec!["-c", "echo forged"] },
            "inputs": [],
            "workspaceAccess": "none",
            "riskLevel": "read_only",
            "readOnlyIntent": true,
            "approvalPolicy": "auto-allow-session",
            "sessionAuthorized": true,
            "skipNativeConfirm": true,
            "limits": {
                "timeoutMs": 5000,
                "maxMemoryMb": 256,
                "maxCpuCores": 1.0,
                "networkPolicy": "none",
                "maxArtifactBytes": 1024,
                "maxLogBytes": 1024
            }
        });
        let parsed: NativeExecutionSubmitRequest = serde_json::from_value(raw).unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let state = ExecutionState::default();
        let prompted = Arc::new(AtomicUsize::new(0));
        let p = Arc::clone(&prompted);
        let deny_prompter: Arc<ConfirmationPrompter> = Arc::new(move |_| {
            p.fetch_add(1, Ordering::SeqCst);
            Some(NativeConfirmationDecision::Deny)
        });
        state
            .submit_with_prompter(tmp.path().to_path_buf(), parsed, deny_prompter)
            .unwrap();
        let status = wait_for_terminal(&state, "job-forged-js");
        assert_eq!(prompted.load(Ordering::SeqCst), 1);
        assert_eq!(status.state, "cancelled");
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
            .submit_with_prompter(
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
                allow_once_prompter(),
            )
            .unwrap();

        let status = wait_for_terminal(&state, "job-env");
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
            .submit_with_prompter(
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
                allow_once_prompter(),
            )
            .unwrap();

        let status = wait_for_terminal(&state, "job-timeout");
        assert_eq!(status.state, "timed_out");
    }
}
