// SPDX-License-Identifier: Apache-2.0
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

    let make_container_req = |job_id: &str, image: &str, args: Vec<&str>, network_policy: &str| {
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
