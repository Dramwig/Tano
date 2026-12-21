// SPDX-License-Identifier: Apache-2.0
use super::{
    access::{Access, Client},
    server::Listener,
    tests::fixture,
};
#[cfg(windows)]
pub(super) mod dual;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

#[test]
fn abrupt_exit_releases_listener() {
    const MARKER: &str = "TANO_TEST_GATEWAY_CRASH_CHILD";
    if let Ok(directory) = std::env::var(MARKER) {
        let addr = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let mut cfg = fixture();
        cfg.port = addr.port();
        let _listener = Listener::start(Arc::new(cfg), Arc::default()).unwrap();
        std::fs::write(
            std::path::Path::new(&directory).join("ready"),
            addr.to_string(),
        )
        .unwrap();
        thread::sleep(Duration::from_secs(12));
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let mut child = hidden(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "model_gateway::process_tests::abrupt_exit_releases_listener",
        ])
        .env(MARKER, tmp.path())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let ready = tmp.path().join("ready");
    for _ in 0..200 {
        if ready.exists() {
            break;
        }
        thread::sleep(Duration::from_millis(25))
    }
    let addr = std::fs::read_to_string(ready)
        .unwrap()
        .parse::<SocketAddr>()
        .unwrap();
    assert!(TcpStream::connect(addr).is_ok());
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(TcpListener::bind(addr).is_ok());
}

#[test]
fn sample_node_client_against_synthetic_upstream() {
    let harness = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/bench/gateway-harness.mjs");
    // This integration test runs only from the source distribution.
    if !harness.is_file() {
        return;
    }
    let mock = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = mock.local_addr().unwrap();
    let mut cfg = fixture();
    cfg.port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let mut access = Access::default();
    let token = format!("tano-{}", "a".repeat(64));
    access
        .issue(
            &cfg,
            &token,
            "sample".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 20000,
                local_only: false,
            },
        )
        .unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let config =
        super::client_config::Change::prepare(tmp.path(), Some((cfg.port, "coding".into())))
            .unwrap()
            .commit()
            .unwrap();
    let access = Arc::new(Mutex::new(access));
    let _listener = Listener::fixture(Arc::new(cfg), access.clone(), addr).unwrap();
    let provider = thread::spawn(move || {
        for round in 0..2 {
            let (mut stream, _) = mock.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut size = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(length) = line.strip_prefix("content-length: ") {
                    size = length.trim().parse().unwrap()
                }
            }
            let mut bytes = vec![0; size];
            reader.read_exact(&mut bytes).unwrap();
            let input: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            let message = if round == 0 {
                assert_eq!(input["tools"][0]["function"]["name"], "get_challenge");
                serde_json::json!({"role":"assistant","content":null,"tool_calls":[{"id":"call","type":"function","function":{"name":"get_challenge","arguments":"{}"}}]})
            } else {
                assert_eq!(input["messages"][2]["role"], "tool");
                serde_json::json!({"role":"assistant","content":input["messages"][2]["content"]})
            };
            let reply=serde_json::json!({"choices":[{"message":message}],"usage":{"prompt_tokens":10,"completion_tokens":5}}).to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",reply.len()).unwrap();
        }
    });
    let output = hidden("node")
        .arg(harness)
        .arg(config)
        .current_dir(tmp.path())
        .env_clear()
        .envs(std::env::var_os("SystemRoot").map(|root| ("SystemRoot", root)))
        .env("TANO_GATEWAY_TOKEN", token)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("verified: true"));
    provider.join().unwrap();
    assert_eq!(access.lock().unwrap().router.usage["a"], (30, 0));
}

#[test]
#[ignore = "Isolated official client SDKs required. Uses synthetic loopback only."]
fn client_sdk_matrix() {
    use super::Protocol;
    let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/bench/gateways/sdk.mjs");
    let mock = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = mock.local_addr().unwrap();
    let mut cfg = fixture();
    cfg.port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    cfg.connections[1].protocol = Protocol::Responses;
    let mut third = cfg.connections[0].clone();
    third.protocol = Protocol::Messages;
    third.id = "c".into();
    cfg.connections.push(third);
    let mut target = cfg.routes[0].targets[0].clone();
    target.id = "c".into();
    cfg.routes[0].targets.push(target);
    cfg.validate().unwrap();
    let access = Arc::new(Mutex::new(Access::default()));
    access
        .lock()
        .unwrap()
        .issue(
            &cfg,
            "synthetic",
            "sdk".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 50000,
                local_only: false,
            },
        )
        .unwrap();
    let port = cfg.port;
    let _listener = Listener::fixture(Arc::new(cfg), access.clone(), addr).unwrap();
    drop(mock);
    let status = hidden("node")
        .arg(script)
        .arg(port.to_string())
        .arg(addr.port().to_string())
        .env_clear()
        .envs(std::env::var_os("SystemRoot").map(|root| ("SystemRoot", root)))
        .status()
        .unwrap();
    assert!(status.success());
    let access = access.lock().unwrap();
    for id in ["a", "b", "c"] {
        assert_eq!(access.router.calls[id], 2);
        assert_eq!(access.router.usage[id], (30, 0));
    }
}

#[cfg(windows)]
#[test]
#[ignore = "Explicit opt-in only. One read-only Sub2API usage request, no inference."]
fn authorized_usage_probe() {
    assert_eq!(
        std::env::var("TANO_GATEWAY_LIVE").as_deref(),
        Ok("one-usage-query")
    );
    let binding = crate::models::Connection {
        base_url: std::env::var("TANO_SEED_BASE").unwrap(),
        model: std::env::var("TANO_SEED_MODEL").unwrap(),
        protocol: "openai".into(),
    };
    let base = binding.endpoint().unwrap();
    assert!(base.path() == "/v1/chat/completions");
    assert_eq!(binding.model, "gpt-6.1-sol");
    let key = crate::models::local_dev::model(&binding).expect("local dev credential");
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(async {
            let client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .no_proxy()
                .timeout(Duration::from_secs(15))
                .build()
                .unwrap();
            let mut response = client
                .get(base.join("/v1/usage").unwrap())
                .bearer_auth(key)
                .send()
                .await
                .map_err(|_| "usage query failed")
                .unwrap();
            println!("GATEWAY_USAGE http={}", response.status().as_u16());
            assert!(response.status().is_success());
            let mut bytes = Vec::new();
            while let Some(chunk) = response.chunk().await.unwrap() {
                assert!(bytes.len() + chunk.len() <= 1024 * 1024);
                bytes.extend_from_slice(&chunk);
            }
            let value: serde_json::Value = serde_json::from_slice(&bytes)
                .map_err(|_| "invalid usage response")
                .unwrap();
            for field in [
                "/remaining",
                "/used",
                "/balance",
                "/currency",
                "/rate_multiplier",
                "/subscription/daily_usage_usd",
                "/subscription/daily_limit_usd",
                "/usage/today/cost",
                "/usage/today/actual_cost",
                "/usage/total/cost",
                "/usage/total/actual_cost",
                "/pricing/gpt-6-sol/input",
                "/pricing/gpt-6-sol/output",
            ] {
                if value.pointer(field).is_some_and(|v| v.is_number()) {
                    println!("GATEWAY_USAGE {field}=present");
                }
            }
            println!(
                "GATEWAY_USAGE usd={} pricing={} subscription={}",
                value["currency"] == "USD",
                value.get("pricing").is_some(),
                value.get("subscription").is_some()
            );
        });
}
#[cfg(windows)]
#[test]
#[ignore = "Explicit opt-in only. Two public tool requests via the approved local dev credential."]
fn live_node_client() {
    assert_eq!(
        std::env::var("TANO_GATEWAY_LIVE").as_deref(),
        Ok("two-public-requests")
    );
    let tmp = tempfile::tempdir().unwrap();
    let harness = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/bench/gateway-harness.mjs");
    assert!(harness.is_file());
    let mut cfg = fixture();
    cfg.port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    cfg.connections.truncate(1);
    cfg.routes[0].targets.truncate(1);
    cfg.connections[0].model = std::env::var("TANO_SEED_MODEL").unwrap();
    cfg.connections[0].base_url = std::env::var("TANO_SEED_BASE").unwrap();
    cfg.connections[0].paid = true;
    cfg.routes[0].allow_paid = true;
    cfg.validate().unwrap();
    let token = format!(
        "tano-{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let mut access = Access::default();
    access
        .issue(
            &cfg,
            &token,
            "sample".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 16000,
                local_only: false,
            },
        )
        .unwrap();
    let access = Arc::new(Mutex::new(access));
    let path = super::client_config::Change::prepare(tmp.path(), Some((cfg.port, "coding".into())))
        .unwrap()
        .commit()
        .unwrap();
    let stream = std::env::var("TANO_GATEWAY_STREAM").as_deref() == Ok("yes");
    let flash = cfg.connections[0].connection().endpoint().unwrap().as_str()
        == "https://api.deepseek.com/v1/chat/completions";
    assert!(!stream || flash);
    let cancel = std::env::var("TANO_GATEWAY_CANCEL").as_deref() == Ok("yes");
    assert!(!cancel || stream);
    let (tx, rx) = std::sync::mpsc::channel();
    let listener = Listener::opted_in_probe(Arc::new(cfg), tx, access.clone()).unwrap();
    let output = hidden("node")
        .arg(harness)
        .arg(path)
        .current_dir(tmp.path())
        .env_clear()
        .envs(std::env::var_os("SystemRoot").map(|v| ("SystemRoot", v)))
        .env("TANO_GATEWAY_TOKEN", token)
        .env("TANO_CLIENT_CANCEL", if cancel { "yes" } else { "" })
        .env("TANO_CLIENT_STREAM", if stream { "yes" } else { "" })
        .env("TANO_CLIENT_THINKING", if flash { "disabled" } else { "" })
        .output()
        .unwrap();
    let disconnected = cancel && rx.recv_timeout(Duration::from_secs(3)).is_ok();
    drop(listener);
    let router = &access.lock().unwrap().router;
    if cancel {
        let stopped = output.status.success()
            && String::from_utf8_lossy(&output.stdout).contains("cancelled: true");
        println!("GATEWAY_CANCEL client={stopped} disconnected={disconnected} attempted={:?} usage_total_and_unknown={:?}",router.calls.get("a"),router.usage.get("a"));
        assert!(stopped && disconnected);
        assert_eq!(router.calls.get("a"), Some(&2));
        assert_eq!(router.usage.get("a").map(|v| v.1), Some(1));
        return;
    }
    let verified = output.status.success()
        && String::from_utf8_lossy(&output.stdout).contains("verified: true");
    println!("GATEWAY_RECEIPT verified={verified} attempted={:?} reserved={:?} usage_total_and_unknown={:?}",router.calls.get("a"),router.reserved.get("a"),router.usage.get("a"));
    assert!(verified && router.calls.get("a") == Some(&2));
}
