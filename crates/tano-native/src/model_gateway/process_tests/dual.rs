// SPDX-License-Identifier: Apache-2.0
//! Exercise the real loopback listener with isolated clients and public inputs.
use super::*;
use crate::model_gateway::{Protocol, Strategy, Upstream};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU8, Ordering};

fn request(model: &str) -> Value {
    json!({"model":model,"max_tokens":512,"messages":[{"role":"user","content":"Reply with only the word BLUE."}]})
}

pub(in crate::model_gateway) async fn send(
    count: &AtomicU8,
    target: &Upstream,
    input: &Value,
) -> Result<reqwest::Response, &'static str> {
    let mut expected = request(&target.model);
    match target.protocol {
        Protocol::Chat => {}
        Protocol::Messages => expected["stream"] = json!(input["stream"] == true),
        Protocol::Responses => {
            expected = json!({"input":"Reply with only the word BLUE.",
            "model":target.model,"max_output_tokens":512,"store":false,"stream":input["stream"]==true})
        }
    }
    if *input != expected {
        return Err("denied");
    }
    let n = count
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| {
            (n < 3).then_some(n + 1)
        })
        .map_err(|_| "denied")?;
    let connection = target.connection();
    let key = crate::models::local_dev::gateway_key(&connection).map_err(|_| "unauthorized")?;
    let reply = connection
        .send_bound(input.to_string(), key, true)
        .await
        .map_err(|_| "ambiguous_upstream")?;
    println!(
        "DUAL attempt={} upstream={} http={}",
        n + 1,
        target.id,
        reply.status().as_u16()
    );
    Ok(reply)
}

fn exchange(port: u16, token: &str) -> bool {
    let mut tcp = TcpStream::connect(("127.0.0.1", port)).unwrap();
    tcp.set_read_timeout(Some(Duration::from_secs(100)))
        .unwrap();
    let body = request("coding").to_string();
    write!(tcp,"POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",body.len()).unwrap();
    let mut response = String::new();
    tcp.read_to_string(&mut response).unwrap();
    let (head, body) = response.split_once("\r\n\r\n").unwrap();
    let result: Value = serde_json::from_str(body).unwrap();
    head.starts_with("HTTP/1.1 200")
        && result["model"] == "coding"
        && result["choices"][0]["message"]["content"]
            .as_str()
            .is_some_and(|s| s.trim() == "BLUE")
}

fn exercise(weighted: bool) {
    assert_eq!(
        std::env::var("TANO_GATEWAY_LIVE").as_deref(),
        Ok("dual-public")
    );
    let mut cfg = fixture();
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    cfg.port = port;
    for (i, c) in cfg.connections.iter_mut().enumerate() {
        let (base, model, provider) = match (weighted, i) {
            (false, 0) => ("STEP_BASE_URL", "step-5", "step"),
            (true, 0) => ("DIAKTOROS_BASE_URL", "gpt-6-sol", "diaktoros"),
            _ => ("DIAKTOROS_BASE_URL", "gpt-6.1-sol", "diaktoros"),
        };
        c.base_url = std::env::var(base).unwrap();
        c.model = model.into();
        c.provider = provider.into();
        c.paid = true;
    }
    let route = &mut cfg.routes[0];
    route.allow_paid = true;
    if weighted {
        route.strategy = Strategy::Weighted;
    } else {
        route.allow_cross_provider = true;
        route.targets[1].priority = 1;
    }
    cfg.validate().unwrap();
    let mut access = Access::default();
    let clients = ["first", "second"].map(|name| {
        let token = format!(
            "tano-{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        access
            .issue(
                &cfg,
                &token,
                name.into(),
                Client {
                    alias_list: vec!["coding".into()],
                    remaining: 8000,
                    local_only: false,
                },
            )
            .unwrap();
        token
    });
    let access = Arc::new(Mutex::new(access));
    let (tx, _rx) = std::sync::mpsc::channel();
    let listener = Listener::opted_in_probe(Arc::new(cfg), tx, access.clone()).unwrap();
    for (i, expected) in ["a", "b", "a"]
        .into_iter()
        .take(if weighted { 3 } else { 2 })
        .enumerate()
    {
        if i == 1 {
            let mut a = access.lock().unwrap();
            a.revoke("first");
            assert!(a.authenticate(&clients[0]).is_err());
            if !weighted {
                a.revoke_connection("a");
            }
        }
        let ok = exchange(port, &clients[i.min(1)]);
        let a = access.lock().unwrap();
        let router = &a.router;
        println!(
            "DUAL verified={ok} match={:?} calls={:?} usage={:?}",
            router.last_match.get("coding"),
            router.calls,
            router.usage
        );
        assert!(ok);
        assert_eq!(router.last_match["coding"].0, expected);
        assert_eq!(router.calls.values().sum::<u64>(), (i + 1) as u64);
        assert_eq!(router.usage[expected].1, 0);
        assert!(router.usage[expected].0 > 0);
    }
    drop(listener);
    assert!(TcpListener::bind(("127.0.0.1", port)).is_ok());
}

#[test]
#[ignore = "Two public requests, ordered failover after explicit withdrawal"]
fn ordered() {
    exercise(false)
}
#[test]
#[ignore = "Three public requests, two models in the same provider account"]
fn weighted() {
    exercise(true)
}

#[test]
#[ignore = "Live API-key SDK checks. Two public requests per protocol, no subscription access."]
fn sdk() {
    assert_eq!(
        std::env::var("TANO_GATEWAY_LIVE").as_deref(),
        Ok("dual-public")
    );
    let mut passed = true;
    for (name, protocol, model) in [
        ("responses", Protocol::Responses, "gpt-6.1-sol"),
        ("messages", Protocol::Messages, "claude-sonnet-5"),
    ] {
        let mut cfg = fixture();
        cfg.connections.truncate(1);
        cfg.routes[0].targets.truncate(1);
        cfg.routes[0].allow_paid = true;
        if protocol == Protocol::Responses {
            cfg.routes[0].extra_input_tokens = 4608;
        }
        let c = &mut cfg.connections[0];
        c.base_url = std::env::var("DIAKTOROS_BASE_URL").unwrap();
        c.provider = "diaktoros".into();
        c.protocol = protocol;
        c.model = model.into();
        c.paid = true;
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        cfg.port = port;
        cfg.validate().unwrap();
        let mut a = Access::default();
        let token = format!(
            "tano-{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        a.issue(
            &cfg,
            &token,
            "sdk".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 16000,
                local_only: false,
            },
        )
        .unwrap();
        let access = Arc::new(Mutex::new(a));
        let (tx, _rx) = std::sync::mpsc::channel();
        let listener = Listener::opted_in_probe(Arc::new(cfg), tx, access.clone()).unwrap();
        let status = hidden("node")
            .arg(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../../scripts/bench/gateways/live-sdk.mjs"),
            )
            .arg(name)
            .arg(port.to_string())
            .env_clear()
            .envs(std::env::var_os("SystemRoot").map(|root| ("SystemRoot", root)))
            .env("TANO_GATEWAY_TOKEN", token)
            .status()
            .unwrap();
        drop(listener);
        let a = access.lock().unwrap();
        let usage = a.router.usage.get("a");
        let calls = a.router.calls.get("a");
        println!(
            "SDK protocol={name} success={} calls={calls:?} usage={usage:?}",
            status.success()
        );
        passed &=
            status.success() && calls == Some(&2) && usage.is_some_and(|(n, u)| *n > 0 && *u == 0);
    }
    assert!(passed);
}
