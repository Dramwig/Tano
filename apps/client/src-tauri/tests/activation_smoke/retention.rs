// SPDX-License-Identifier: Apache-2.0
//! Two real processes. The parent alone owns the disposable app and workspace.
use super::{Fixture, LAST_STEP};
use std::{env, fs, os::windows::process::CommandExt, path::PathBuf, process::Command};
use tauri::Wry;

const ROOT: &str = "TANO_TEST_DATA_FIXTURE";
const ID: &str = "TANO_TEST_DATA_IDENTIFIER";
const PREFIX: &str = "app.tano.retention.";

#[test]
#[ignore = "requires Windows WebView2"]
fn native_data_retention() {
    let root = tempfile::tempdir().unwrap();
    let work = root.path().join("workspace");
    fs::create_dir(&work).unwrap();
    fs::write(work.join("sample.md"), "# 保留数据\n").unwrap();
    let data = tempfile::Builder::new()
        .prefix(PREFIX)
        .rand_bytes(16)
        .tempdir_in(env::var_os("APPDATA").unwrap())
        .unwrap();
    let id = data.path().file_name().unwrap();
    // Pre-existing metadata only. No system credential or external server.
    let account_id = "931f2392-4616-4879-a2e9-b1a08a1bcc9f";
    let accounts = serde_json::json!({(account_id):{
        "id":account_id,"provider":"ics","label":"离线日历","server":"https://example.invalid/sample.ics"
    }});
    fs::write(
        data.path().join("planning-connections.json"),
        serde_json::to_vec(&accounts).unwrap(),
    )
    .unwrap();
    let mut stored = None;
    for phase in ["create", "restart"] {
        let output = Command::new(env::current_exe().unwrap())
            .args(["--ignored", "--exact", "retention::child", "--nocapture"])
            .env(ROOT, root.path())
            .env(ID, id)
            .env("TANO_TEST_DATA_PHASE", phase)
            .creation_flags(0x08000000)
            .output()
            .unwrap();
        let err = String::from_utf8_lossy(&output.stderr);
        let receipt = err
            .lines()
            .find_map(|s| s.strip_prefix("retired command coverage "));
        if !output.status.success() || receipt.is_none() {
            panic!("{phase} failed: {err}");
        }
        let summary: serde_json::Value = serde_json::from_str(receipt.unwrap()).unwrap();
        assert_eq!(summary["phase"], phase);
        assert_eq!(summary["denied"], if phase == "create" { 6 } else { 12 });
        let file = root.path().join("expected.json");
        if phase == "create" {
            fs::write(&file, serde_json::to_vec(&summary["saved"]).unwrap()).unwrap();
        } else {
            let expected: serde_json::Value =
                serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
            assert_eq!(expected, summary["saved"]);
            for module in ["models", "agent-harness", "workspace", "mail", "plans"] {
                assert!(data
                    .path()
                    .join("activation")
                    .join(format!("tano.{module}.disabled"))
                    .is_file());
            }
        }
        assert_eq!(
            fs::read_to_string(work.join("sample.md")).unwrap(),
            "# 保留数据\n"
        );
        eprintln!("native retention {summary}");
        if env::var("TANO_TEST_STORAGE_AUDIT").as_deref() == Ok("1") {
            let script =
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/activation_smoke/audit.py");
            let audit = Command::new("python")
                .arg("-I")
                .arg(script)
                .arg(data.path())
                .arg(root.path())
                .arg(phase)
                .creation_flags(0x08000000)
                .output()
                .unwrap();
            assert!(
                audit.status.success(),
                "{}",
                String::from_utf8_lossy(&audit.stderr)
            );
            let text = String::from_utf8(audit.stdout).unwrap();
            let row: serde_json::Value =
                serde_json::from_str(text.trim().strip_prefix("offline retention ").unwrap())
                    .unwrap();
            assert_eq!(row["phase"], phase);
            assert_eq!(row["stored"].as_object().unwrap().len(), 7);
            if let Some(first) = stored.replace(row["stored"].clone()) {
                assert_eq!(first, row["stored"]);
            }
            eprint!("{text}");
        }
    }
}

#[test]
#[ignore = "only the parent test supplies isolated roots"]
fn child() {
    let Some(root) = env::var_os(ROOT).map(PathBuf::from) else {
        return;
    };
    let id = env::var(ID).unwrap();
    let suffix = id.strip_prefix(PREFIX).unwrap();
    assert!(suffix.len() == 16 && suffix.bytes().all(|b| b.is_ascii_alphanumeric()));
    let phase = env::var("TANO_TEST_DATA_PHASE").unwrap();
    assert!(matches!(phase.as_str(), "create" | "restart"));
    let mut context = tauri::test::mock_context::<Wry, _>(Fixture);
    context.config_mut().identifier = id.clone();
    context.config_mut().plugins.0.insert(
        "updater".into(),
        serde_json::json!({"pubkey":"","requireSignedVersion":true}),
    );
    let expected: serde_json::Value = if phase == "create" {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&fs::read(root.join("expected.json")).unwrap()).unwrap()
    };
    let inputs = serde_json::json!({"folder":root.join("workspace"),"phase":phase,"expected":expected,"marker":suffix});
    let script = format!(
        "const retentionInput={inputs};\n{}",
        include_str!("retention.js")
    );
    let browser = root.join(format!("browser-{phase}"));
    let builder = tauri::Builder::default().any_thread().setup(move |app| {
        let data = tano_native::app_data(app.handle()).unwrap();
        let fixture = PathBuf::from(env::var_os("APPDATA").unwrap()).join(&id);
        assert_eq!(
            fs::canonicalize(data).unwrap(),
            fs::canonicalize(fixture).unwrap()
        );
        tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::App("index.html".into()))
            .data_directory(browser)
            .visible(false)
            .initialization_script(&script)
            .build()?;
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(45));
            handle.exit(99);
        });
        Ok(())
    });
    let app = tano_native::configure_with_activations(
        builder,
        &["record_result", "reload_fixture"],
        tauri::generate_handler![super::record_result, super::reload_fixture],
        tano_lib::FACTORY_ACTIVATIONS,
    )
    .build(context)
    .unwrap();
    let _ = app.run_return(|_, _| {});
    assert_eq!(LAST_STEP.load(std::sync::atomic::Ordering::SeqCst), 0);
}
