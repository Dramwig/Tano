// SPDX-License-Identifier: Apache-2.0
use super::*;

fn config() -> Connection {
    Connection {
        protocol: "openai".into(),
        base_url: "https://example.org".into(),
        model: "fixture".into(),
    }
}

#[test]
fn credentials_bind_to_exact_protocol_endpoint_and_model() {
    let original = config().account().unwrap();
    assert_eq!(
        config().endpoint().unwrap().as_str(),
        "https://example.org/v1/chat/completions"
    );
    for url in [
        "http://example.org",
        "https://secret@example.org",
        "https://example.org/?query",
        "https://example.org/#secret",
    ] {
        assert!(Connection {
            base_url: url.into(),
            ..config()
        }
        .endpoint()
        .is_err());
    }
    assert_ne!(
        original,
        Connection {
            protocol: "anthropic".into(),
            ..config()
        }
        .account()
        .unwrap()
    );
    assert_ne!(
        original,
        Connection {
            model: "other".into(),
            ..config()
        }
        .account()
        .unwrap()
    );
    assert_ne!(
        original,
        Connection {
            base_url: "https://other.example.org".into(),
            ..config()
        }
        .account()
        .unwrap()
    );
}

#[test]
fn deny_unbound_targets_excess_and_replay_after_revocation() {
    let state = ModelState::default();
    let id = Uuid::new_v4().to_string();
    let body = r#"{"model":"fixture","max_tokens":100,"messages":[]}"#;
    let mut grant = Grant {
        local_key_hash: None,
        token: "t".into(),
        config: config(),
        remaining: 1,
        expires: Instant::now() + Duration::from_secs(60),
        current: None,
    };
    grant.remaining = 2;
    state.0.lock().unwrap().insert("main".into(), grant);
    assert!(state.start("other", "t", &id, body).is_err());
    assert!(state.start("main", "old", &id, body).is_err());
    for bad in [
        body.replace("fixture", "other"),
        body.replace("100", "8193"),
        body.replace("messages", "target"),
    ] {
        assert!(state.start("main", "t", &id, &bad).is_err());
    }
    let (_, rx) = state.start("main", "t", &id, body).unwrap();
    assert!(state.start("main", "t", &id, body).is_err());
    state.cancel("main", "t", Some(&id));
    assert!(*rx.borrow());
    let (_, rx) = state
        .start("main", "t", &Uuid::new_v4().to_string(), body)
        .unwrap();
    state.cancel("main", "t", None);
    assert!(*rx.borrow());
    assert!(state.start("main", "t", &id, body).is_err());
}

#[test]
fn rotated_or_missing_dev_key_revokes_only_the_bound_session() {
    for current in [Ok("new".to_string()), Err("missing")] {
        let state = ModelState::default();
        state.0.lock().unwrap().insert(
            "main".into(),
            Grant {
                token: "active".into(),
                config: config(),
                expires: Instant::now() + Duration::from_secs(60),
                remaining: 1,
                current: None,
                local_key_hash: Some(Sha256::digest(b"original").into()),
            },
        );
        assert!(state.bound_key("main", "stale", Err("missing")).is_err());
        assert!(state
            .bound_key("main", "active", Ok("original".into()))
            .is_ok());
        assert!(state.bound_key("main", "active", current).is_err());
        assert!(state.0.lock().unwrap().is_empty());
    }
}
