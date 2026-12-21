// SPDX-License-Identifier: Apache-2.0
use super::routing::*;
use super::server::Listener;

#[test]
fn loopback_auth_conflict_revoke_and_shutdown() {
    use std::{
        io::{Read, Write},
        net::{TcpListener, TcpStream},
        sync::{Arc, Mutex},
    };
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cfg = fixture();
    cfg.port = addr.port();
    let cfg = Arc::new(cfg);
    let access = Arc::new(Mutex::new(Access::default()));
    access
        .lock()
        .unwrap()
        .issue(
            &cfg,
            "client-test",
            "one".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 2000,
                local_only: false,
            },
        )
        .unwrap();
    let listener = Listener::start(cfg.clone(), access.clone()).unwrap();
    assert!(Listener::start(cfg, access.clone()).is_err());
    let call = |headers: &str| {
        let mut tcp = TcpStream::connect(addr).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        write!(
            tcp,
            "GET /v1/models HTTP/1.1\r\nHost: {addr}\r\n{headers}\r\n"
        )
        .unwrap();
        let mut text = String::new();
        tcp.read_to_string(&mut text).unwrap();
        text
    };
    let key = "Authorization: Bearer client-test\r\n";
    assert!(call("").starts_with("HTTP/1.1 401"));
    assert!(call(&format!("{key}Origin: https://example.invalid\r\n")).starts_with("HTTP/1.1 403"));
    assert!(call(&format!("{key}{key}")).starts_with("HTTP/1.1 400"));
    let body = call(key);
    assert!(body.contains("coding") && !body.contains("client-test"));
    access.lock().unwrap().revoke("one");
    assert!(call(key).starts_with("HTTP/1.1 401"));
    drop(listener);
    assert!(TcpListener::bind(addr).is_ok());
}
use super::access::{Access, Client};

#[test]
fn independent_auth_and_reservations() {
    let mut a = Access::default();
    let cfg = fixture();
    assert!(a.authenticate("missing").is_err());
    for id in ["one", "two"] {
        a.issue(
            &cfg,
            id,
            id.into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 128,
                local_only: false,
            },
        )
        .unwrap();
    }
    let one = a.authenticate("one").unwrap();
    let two = a.authenticate("two").unwrap();
    assert!(a
        .reserve(
            &cfg,
            &one,
            Request {
                alias: "other",
                ..request()
            }
        )
        .is_err());
    assert!(a.reserve(&cfg, &one, request()).is_ok());
    assert!(a.reserve(&cfg, &one, request()).is_err());
    a.revoke("two");
    assert!(a.authenticate("two").is_err());
    assert!(a.reserve(&cfg, &two, request()).is_err());
    assert_eq!(a.router.calls["a"], 1);
}

#[test]
fn overage_freezes_only_affected_client_and_upstream() {
    let cfg = fixture();
    let mut access = Access::default();
    for id in ["one", "two"] {
        access
            .issue(
                &cfg,
                id,
                id.into(),
                Client {
                    alias_list: vec!["coding".into()],
                    remaining: 5000,
                    local_only: false,
                },
            )
            .unwrap();
    }
    let one = access.authenticate("one").unwrap();
    let two = access.authenticate("two").unwrap();
    let target = access.reserve(&cfg, &one, request()).unwrap();
    access.settle(&target.id, &one, 128, 129).unwrap();
    assert_eq!(access.router.usage["a"], (129, 0));
    assert!(access.reserve(&cfg, &one, request()).is_err());
    assert_eq!(access.reserve(&cfg, &two, request()).unwrap().id, "b");
    assert!(access
        .router
        .available(&cfg, "coding", Protocol::Chat, false));
    access.revoke_connection("b");
    assert!(!access
        .router
        .available(&cfg, "coding", Protocol::Chat, false));
    assert!(!access
        .router
        .available(&cfg, "coding", Protocol::Messages, false));
}
use std::time::{Duration, Instant};

pub(super) fn fixture() -> GatewayConfig {
    serde_json::from_value(serde_json::json!({
        "port":16870,
        "connections":(["a","b"].map(|id|serde_json::json!({"id":id,"baseUrl":"https://example.invalid/v1","model":"test","provider":"fixture","pool":"approved","context":8000,"tools":true,"paid":false,"budget":100000}))),
        "routes":[{"alias":"coding","strategy":"ordered","targets":[{"id":"a","priority":0,"weight":2},{"id":"b","priority":0,"weight":1}]}]
    })).unwrap()
}
fn request() -> Request<'static> {
    Request {
        protocol: Protocol::Chat,
        client: "one",
        alias: "coding",
        session: None,
        local_only: false,
        tools: true,
        reservation: 128,
        portable: true,
    }
}

#[test]
fn exhaustion_and_recovery() {
    let mut router = Router::default();
    let cfg = fixture();
    cfg.validate().unwrap();
    let now = Instant::now();
    assert_eq!(router.choose(&cfg, &request(), now).unwrap().id, "a");
    router.fail("a", Failure::Exhausted(Some(Duration::from_secs(120))), now);
    assert_eq!(router.choose(&cfg, &request(), now).unwrap().id, "b");
    router.fail("b", Failure::RateLimited(Duration::from_secs(30)), now);
    assert!(router
        .choose(&cfg, &request(), now + Duration::from_secs(29))
        .is_err());
    assert_eq!(
        router
            .choose(&cfg, &request(), now + Duration::from_secs(30))
            .unwrap()
            .id,
        "b"
    );
    assert_eq!(
        router
            .choose(&cfg, &request(), now + Duration::from_secs(120))
            .unwrap()
            .id,
        "a"
    );
    router.fail("a", Failure::Exhausted(None), now);
    router.fail("b", Failure::Unauthorized, now);
    assert!(router
        .choose(&cfg, &request(), now + Duration::from_secs(3600))
        .is_err());
}
#[test]
fn session_limit_rejection_preserves_routing_cycle() {
    for strategy in [Strategy::Weighted, Strategy::RoundRobin] {
        let mut cfg = fixture();
        cfg.routes[0].strategy = strategy;
        let mut router = Router::default();
        let now = Instant::now();
        for i in 0..4096 {
            let id = i.to_string();
            router
                .choose(
                    &cfg,
                    &Request {
                        session: Some(&id),
                        reservation: 1,
                        ..request()
                    },
                    now,
                )
                .unwrap();
        }
        let before = (
            router.calls.clone(),
            router.usage.clone(),
            router.reserved.clone(),
            router.last_match.clone(),
        );
        let overflow = Request {
            session: Some("overflow"),
            client: "other",
            ..request()
        };
        assert_eq!(
            router.choose(&cfg, &overflow, now).err(),
            Some("session_limit")
        );
        assert_eq!(
            before,
            (
                router.calls.clone(),
                router.usage.clone(),
                router.reserved.clone(),
                router.last_match.clone()
            )
        );
        let pinned = Request {
            session: Some("0"),
            portable: false,
            ..request()
        };
        assert_eq!(router.choose(&cfg, &pinned, now).unwrap().id, "a");
        let cycle: String = (0..6)
            .map(|_| router.choose(&cfg, &request(), now).unwrap().id.as_str())
            .collect();
        assert_eq!(
            cycle,
            if matches!(strategy, Strategy::Weighted) {
                "baabaa"
            } else {
                "ababab"
            }
        );
        router.forget_client("one");
        assert!(router.choose(&cfg, &overflow, now).is_ok());
    }
}

#[test]
fn weighted_and_sticky() {
    let mut router = Router::default();
    let mut cfg = fixture();
    cfg.routes[0].strategy = Strategy::Weighted;
    let now = Instant::now();
    let sequence: String = (0..9)
        .map(|_| router.choose(&cfg, &request(), now).unwrap().id.as_str())
        .collect();
    assert_eq!(sequence, "abaabaaba");
    assert_eq!(router.last_match["coding"], ("a".to_owned(), "weighted"));
    cfg.routes[0].strategy = Strategy::RoundRobin;
    let mut req = Request {
        session: Some("one"),
        ..request()
    };
    for _ in 0..3 {
        assert_eq!(router.choose(&cfg, &req, now).unwrap().id, "a")
    }
    assert_eq!(router.last_match["coding"], ("a".to_owned(), "affinity"));
    assert_eq!(router.last_match.len(), 1);
    req.client = "two";
    assert_eq!(router.choose(&cfg, &req, now).unwrap().id, "b");
    router.fail("b", Failure::Unauthorized, now);
    req.portable = false;
    assert!(router.choose(&cfg, &req, now).is_err());
}
#[test]
fn denied_over_budget_or_revoked() {
    let mut router = Router::default();
    let mut cfg = fixture();
    let now = Instant::now();
    assert!(router
        .choose(
            &cfg,
            &Request {
                local_only: true,
                ..request()
            },
            now
        )
        .is_err());
    cfg.connections[0].paid = true;
    cfg.connections[1].provider = "external".into();
    assert!(router.choose(&cfg, &request(), now).is_err());
    assert!(router.calls.is_empty());
    cfg.routes[0].allow_paid = true;
    cfg.connections[0].budget = 128;
    assert_eq!(router.choose(&cfg, &request(), now).unwrap().id, "a");
    assert!(router.choose(&cfg, &request(), now).is_err());
    cfg.routes[0].allow_cross_provider = true;
    cfg.routes[0].targets[1].priority = 1;
    assert_eq!(router.choose(&cfg, &request(), now).unwrap().id, "b");
    assert_eq!(
        router.last_match["coding"],
        ("b".to_owned(), "crossProvider")
    );
    router.fail("b", Failure::Unauthorized, now);
    assert!(router.choose(&cfg, &request(), now).is_err());
    cfg.connections[0].base_url = "https://127.0.0.1:16870".into();
    assert!(cfg.validate().is_err());
}
#[test]
fn never_replay() {
    let err = Failure::RateLimited(Duration::from_secs(1));
    assert!(err.retry(0, false, false, true));
    assert!(!err.retry(0, true, false, true));
    assert!(!err.retry(0, false, true, true));
    assert!(!err.retry(0, false, false, false));
    assert!(!err.retry(1, false, false, true));
    for err in [Failure::Interrupted, Failure::Ambiguous] {
        assert!(!err.retry(0, false, false, true))
    }
}
