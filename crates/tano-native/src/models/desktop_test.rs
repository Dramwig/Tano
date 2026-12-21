// SPDX-License-Identifier: Apache-2.0
//! Explicitly opted-in desktop probe. Only the trusted test process knows the local dev
//! credential reference. No test approval handler for generated code exists.
use super::*;
use std::{borrow::Cow, env, fs, path::PathBuf};
use tauri::{
    utils::assets::{AssetKey, AssetsIter, CspHash},
    Assets, Wry,
};

use std::sync::atomic::{AtomicBool, Ordering};

static SUCCESS: AtomicBool = AtomicBool::new(false);
struct Seed(PathBuf);
impl Assets<Wry> for Seed {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let path = key.as_ref().trim_start_matches('/');
        if path != "index.html"
            && !(path.starts_with("assets/")
                && path.ends_with(".js")
                && path[7..]
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)))
        {
            return None;
        }
        fs::read(self.0.join(path)).ok().map(Cow::Owned)
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

#[tauri::command]
fn probe_result(app: tauri::AppHandle, state: State<'_, ModelState>, ok: bool, report: Value) {
    let ok = ok && state.0.lock().unwrap().is_empty();
    SUCCESS.store(ok, Ordering::Release);
    println!("SEED_RECEIPT {report}");
    app.exit(if ok { 0 } else { 1 });
}

#[tauri::command]
async fn probe_model(
    webview: Webview,
    state: State<'_, ModelState>,
    body: String,
    channel: Channel<Vec<u8>>,
) -> Result<u16, String> {
    let (config, _) = state.start(webview.label(), "probe", &Uuid::new_v4().to_string(), &body)?;
    let input: Value = serde_json::from_str(&body).map_err(|_| DENIED)?;
    let planning = env::var("TANO_SEED_LIVE").as_deref() == Ok("one-test-plan");
    let permitted = if planning {
        input["max_tokens"] == 2048 && input.get("tools").is_none()
    } else {
        input["max_tokens"] == 512
            && input["tools"].as_array().map(Vec::len) == Some(1)
            && input["tools"][0]["function"]["name"] == "kernel_inspect"
    };
    if body.len() > 16384 || !permitted {
        return Err(DENIED.into());
    }
    let key = local_dev::model(&config).map_err(|_| DENIED)?;
    let status = dispatch(&config, body, key, |bytes| {
        channel.send(bytes).map_err(|_| DENIED.into())
    })
    .await;
    if let Some(grant) = state.0.lock().unwrap().get_mut(webview.label()) {
        grant.current = None;
    }
    let _ = channel.send(Vec::new());
    if let Ok(code) = status {
        println!("MODEL_HTTP {code}");
    }
    status
}

#[test]
#[ignore = "requires a freshly built seed, Windows WebView2, and explicit opt-in for live inference"]
fn isolated_seed() {
    let dir = tempfile::tempdir().unwrap();
    let mut context = tauri::test::mock_context::<Wry, _>(Seed(PathBuf::from(
        env::var("TANO_SEED_DIST").unwrap(),
    )));
    context.config_mut().identifier = format!("app.tano.seedtest.{}", Uuid::new_v4());
    let state = ModelState::default();
    let mode = env::var("TANO_SEED_LIVE").unwrap_or_default();
    let goal = if mode == "one-test-plan" {
        Some(env::var("TANO_SEED_GOAL").expect("explicit public test goal"))
    } else {
        None
    };
    let config = if goal.is_some() || mode == "read-only-two-requests" {
        let model = env::var("TANO_SEED_MODEL").unwrap();
        let base_url = env::var("TANO_SEED_BASE").unwrap();
        let value = serde_json::json!({"model":model,"baseUrl":base_url,"protocol":"openai"});
        let config: Connection = serde_json::from_value(value.clone()).unwrap();
        config.endpoint().unwrap();
        state.0.lock().unwrap().insert(
            "main".into(),
            Grant {
                local_key_hash: None,
                token: "probe".into(),
                config,
                expires: Instant::now() + Duration::from_secs(150),
                remaining: if goal.is_some() { 1 } else { 2 },
                current: None,
            },
        );
        value
    } else {
        Value::Null
    };
    let goal = serde_json::json!(goal);
    let browser = dir.path().join("browser");
    let app = tauri::Builder::default()
        .any_thread()
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            probe_result,
            probe_model,
            models_cancel
        ])
        .setup(move |app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .data_directory(browser)
            .visible(false)
            .initialization_script(format!(
                "window.probeConfig={config};window.probeGoal={goal};"
            ))
            .build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(165));
                handle.exit(99);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0);
    assert!(
        SUCCESS.load(Ordering::Acquire),
        "seed receipt missing or failed"
    );
}
