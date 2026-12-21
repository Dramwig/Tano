// SPDX-License-Identifier: Apache-2.0
use super::*;
use std::{fs, sync::mpsc, thread};

fn request(id: &str, script: String) -> NativeExecutionSubmitRequest {
    let (command, args) = if cfg!(windows) {
        ("cmd".to_owned(), vec!["/d".into(), "/c".into(), script])
    } else {
        ("sh".to_owned(), vec!["-c".into(), script])
    };
    NativeExecutionSubmitRequest {
        job_id: id.into(),
        backend_id: "local-process".into(),
        backend_kind: "local-process".into(),
        image: None,
        command,
        args,
        workdir: None,
        workspace_root: None,
        env_allowlist: None,
        inputs: vec![],
        workspace_access: "none".into(),
        limits: sample_limits(10000, 4096),
    }
}

fn wait_for_started_marker(path: &std::path::Path) {
    let limit = Instant::now() + Duration::from_secs(5);
    // Shell redirection creates the file before echo writes its payload.
    // Cancelling on existence alone can kill the child between those steps.
    while !fs::read_to_string(path).is_ok_and(|text| text.trim() == "started") {
        assert!(Instant::now() < limit, "child did not start");
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn retirement_cancels_real_running_process_and_pending_confirmation() {
    let temp = tempfile::tempdir().unwrap();
    let state = ExecutionState::default();
    let start = temp.path().join("execution/jobs/running/staging/started");
    let late = temp.path().join("execution/jobs/running/staging/late");
    let script = if cfg!(windows) {
        "echo started>started & ping -n 4 127.0.0.1 >nul & echo late>late"
    } else {
        "echo started > started; sleep 3; echo late > late"
    };
    state
        .submit_with_prompter(
            temp.path().to_owned(),
            request("running", script.into()),
            allow_once_prompter(),
        )
        .unwrap();
    wait_for_started_marker(&start);
    assert_eq!(state.job_status("running").unwrap().state, "running");

    let (prompted, arrived) = mpsc::channel();
    let (resume, waiting) = mpsc::channel();
    let waiting = Mutex::new(waiting);
    let pending_marker = temp.path().join("execution/jobs/pending/staging/pending");
    state
        .submit_with_prompter(
            temp.path().to_owned(),
            request(
                "pending",
                if cfg!(windows) {
                    "echo pending>pending"
                } else {
                    "echo pending > pending"
                }
                .into(),
            ),
            Arc::new(move |_| {
                prompted.send(()).unwrap();
                waiting
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(4))
                    .unwrap();
                Some(NativeConfirmationDecision::AllowOnce)
            }),
        )
        .unwrap();
    arrived.recv_timeout(Duration::from_secs(5)).unwrap();
    state.cancel_all();
    resume.send(()).unwrap();
    assert_eq!(state.job_status("running").unwrap().state, "cancelled");
    assert_eq!(state.job_status("pending").unwrap().state, "cancelled");
    thread::sleep(Duration::from_secs(4));
    assert!(!late.exists(), "running process continued after retirement");
    assert!(
        !pending_marker.exists(),
        "pending approval spawned after retirement"
    );
    assert_eq!(fs::read_to_string(start).unwrap().trim(), "started");
}

#[test]
fn retirement_precedes_spawn_even_after_confirmation() {
    let temp = tempfile::tempdir().unwrap();
    let state = ExecutionState::default();
    let marker = temp.path().join("execution/jobs/race/staging/spawned");
    let (prompted, arrived) = mpsc::channel();
    let (resume, waiting) = mpsc::channel();
    let waiting = Mutex::new(waiting);
    state
        .submit_with_prompter(
            temp.path().to_owned(),
            request(
                "race",
                if cfg!(windows) {
                    "echo spawned>spawned"
                } else {
                    "echo spawned > spawned"
                }
                .into(),
            ),
            Arc::new(move |_| {
                prompted.send(()).unwrap();
                waiting
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(4))
                    .unwrap();
                Some(NativeConfirmationDecision::AllowOnce)
            }),
        )
        .unwrap();
    arrived.recv_timeout(Duration::from_secs(5)).unwrap();
    let gate = state.submission_gate.lock().unwrap();
    resume.send(()).unwrap();
    // The worker can finish confirmation but cannot pass the spawn gate.
    thread::sleep(Duration::from_millis(100));
    state
        .cancel_under_gate(&gate, "race", Some("retired".into()), JobOrigin::Host)
        .unwrap();
    drop(gate);
    thread::sleep(Duration::from_millis(350));
    assert_eq!(state.job_status("race").unwrap().state, "cancelled");
    assert!(!marker.exists());
}

#[test]
fn duplicate_submission_is_refused_without_disturbing_original_confirmation() {
    let temp = tempfile::tempdir().unwrap();
    let state = ExecutionState::default();
    let (tx, rx) = mpsc::channel();
    let gate = Mutex::new(rx);
    let prompt: Arc<ConfirmationPrompter> = Arc::new(move |_| {
        let _ = gate.lock().unwrap().recv_timeout(Duration::from_secs(5));
        Some(NativeConfirmationDecision::Deny)
    });
    state
        .submit_with_prompter(
            temp.path().into(),
            request("shared", "echo first".into()),
            prompt.clone(),
        )
        .unwrap();
    let error = state
        .submit_with_prompter(
            temp.path().into(),
            request("shared", "echo second".into()),
            prompt,
        )
        .map_err(submission_refused)
        .unwrap_err();
    assert_eq!(
        error,
        "[tano-execution:not-accepted] Duplicate native execution jobId: shared"
    );
    assert_eq!(state.job_status("shared").unwrap().state, "pending");
    tx.send(()).unwrap();
    assert_eq!(wait_for_terminal(&state, "shared").state, "cancelled");
}

#[test]
fn lost_duplicate_refusal_cannot_cancel_another_submission() {
    let temp = tempfile::tempdir().unwrap();
    let state = ExecutionState::default();
    let (tx, rx) = mpsc::channel();
    let gate = Mutex::new(rx);
    let prompt: Arc<ConfirmationPrompter> = Arc::new(move |_| {
        let _ = gate.lock().unwrap().recv_timeout(Duration::from_secs(10));
        Some(NativeConfirmationDecision::Deny)
    });
    let first = uuid::Uuid::new_v4();
    let second = uuid::Uuid::new_v4();
    let submit = |id| {
        state.submit_with_prompter_and_engine(
            temp.path().into(),
            request("shared", "echo shared".into()),
            prompt.clone(),
            Some(id),
            || None,
        )
    };
    let legacy = temp.path().join("execution/jobs/shared/staging");
    std::fs::create_dir_all(&legacy).unwrap();
    std::fs::write(legacy.join("out"), b"old").unwrap();
    submit(first).unwrap();
    let owner = || JobOrigin::Client(Some(first));
    let dir = state
        .job_record("shared", owner())
        .unwrap()
        .lock()
        .unwrap()
        .staging_dir
        .clone();
    assert!(!dir.join("out").exists());
    std::fs::write(dir.join("out"), b"current").unwrap();
    assert_eq!(
        state.artifact_from(owner(), "shared", "out").unwrap(),
        b"current"
    );
    assert_eq!(
        state.status_from(owner(), "shared").unwrap().state,
        "pending"
    );
    assert!(state.logs_from(owner(), "shared", 0, None).is_ok());
    assert_eq!(std::fs::read(legacy.join("out")).unwrap(), b"old");
    assert!(submit(second).unwrap_err().contains("Duplicate"));
    for id in [Some(second), None] {
        assert!(state.status_from(JobOrigin::Client(id), "shared").is_err());
        assert!(state
            .logs_from(JobOrigin::Client(id), "shared", 0, None)
            .is_err());
        assert_eq!(
            state
                .artifact_from(JobOrigin::Client(id), "shared", "out")
                .unwrap_err(),
            "Execution submission does not match"
        );

        assert!(state
            .cancel_from("shared", None, JobOrigin::Client(id))
            .is_err());
        assert_eq!(state.job_status("shared").unwrap().state, "pending");
    }
    state
        .cancel_from("shared", None, JobOrigin::Client(Some(first)))
        .unwrap();
    assert_eq!(state.job_status("shared").unwrap().state, "cancelled");
    assert!(state
        .cancel_from("shared", None, JobOrigin::Client(Some(second)))
        .is_err());
    let _ = tx.send(());
}

#[test]
fn client_cancellation_waits_for_spawn_registration() {
    let state = ExecutionState::default();
    let gate = state.submission_gate.lock().unwrap();
    let (ready, arrived) = mpsc::channel();
    let (returned, finished) = mpsc::channel();
    thread::scope(|scope| {
        let state = &state;
        scope.spawn(move || {
            ready.send(()).unwrap();
            let result = state.cancel_from(
                "not-yet-registered",
                None,
                JobOrigin::Client(Some(uuid::Uuid::new_v4())),
            );
            returned.send(result).unwrap();
        });
        arrived.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(matches!(
            finished.recv_timeout(Duration::from_millis(150)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));
        drop(gate);
        assert!(finished
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap_err()
            .contains("Unknown native execution job"));
    });
}
