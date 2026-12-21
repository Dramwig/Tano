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
mod tests;
