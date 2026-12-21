// SPDX-License-Identifier: Apache-2.0
//! Real TCP and HTTP exchange. Only the final OS keyring + TLS provider is
//! replaced with an isolated mock listener, not an external Harness acceptance.
use super::{
    access::{Access, Client},
    server::Listener,
    tests::fixture,
};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};

fn send(addr: SocketAddr, body: serde_json::Value, headers: &str) -> TcpStream {
    send_as(addr, body, headers, "synthetic")
}
pub(super) fn send_as(
    addr: SocketAddr,
    body: serde_json::Value,
    headers: &str,
    key: &str,
) -> TcpStream {
    let mut socket = TcpStream::connect(addr).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let s = body.to_string();
    let frame=format!("POST /v1/chat/completions HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer {key}\r\n{headers}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{s}",s.len());
    socket.write_all(frame.as_bytes()).unwrap();
    socket
}

#[test]
fn route_overhead_is_reserved_before_dispatch_and_cannot_be_spent_twice() {
    use super::Protocol;
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cfg = fixture();
    cfg.port = addr.port();
    let body =
        json!({"model":"coding","messages":[{"role":"user","content":"hi"}],"max_tokens":512});
    let base = super::protocol::inspect(body.to_string().as_bytes(), Protocol::Chat)
        .unwrap()
        .2;
    assert_eq!(cfg.reservation("coding", base), Ok(base));
    cfg.routes[0].extra_input_tokens = u64::MAX;
    assert!(cfg.validate().is_err());
    assert!(cfg.reservation("coding", base).is_err());
    cfg.routes[0].extra_input_tokens = 4608;
    let total = base + 4608;
    cfg.connections[0].context = total - 1;
    cfg.connections[1].budget = total + 530;
    cfg.validate().unwrap();
    let mut a = Access::default();
    a.issue(
        &cfg,
        "synthetic",
        "one".into(),
        Client {
            alias_list: vec!["coding".into()],
            remaining: total + base,
            local_only: false,
        },
    )
    .unwrap();
    let hash = a.authenticate("synthetic").unwrap();
    let cfg = Arc::new(cfg);
    let access = Arc::new(Mutex::new(a));
    let _listener =
        Listener::fixture(cfg.clone(), access.clone(), server.local_addr().unwrap()).unwrap();
    let listed = || {
        let mut socket = TcpStream::connect(addr).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            socket,
            "GET /v1/models HTTP/1.1\r\nHost: {addr}\r\nAuthorization: Bearer synthetic\r\n\r\n"
        )
        .unwrap();
        let response = receive(socket);
        assert!(response.starts_with("HTTP/1.1 200"));
        response.contains("coding")
    };
    assert!(listed());
    let client = send(addr, body.clone(), "");
    let mut peer = waiting(&server);
    let msg = r#"{"choices":[],"usage":{"prompt_tokens":4160,"completion_tokens":5,"total_tokens":4165}}"#;
    write!(peer,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{msg}",msg.len()).unwrap();
    assert!(receive(client).starts_with("HTTP/1.1 200"));
    assert!(access
        .lock()
        .unwrap()
        .router
        .available(&cfg, "coding", Protocol::Chat, false));
    assert!(!listed(), "client cannot cover route overhead");
    assert!(receive(send(addr, body, "")).starts_with("HTTP/1.1 429"));
    let mut a = access.lock().unwrap();
    assert_eq!(a.clients[&hash].1.remaining, base);
    assert_eq!(a.router.reserved["b"], total);
    assert_eq!(a.router.usage["b"], (4165, 0));
    assert_eq!(a.router.calls.len(), 1);
    a.revoke_connection("a");
    assert!(!a.router.available(&cfg, "coding", Protocol::Chat, false));
}

#[test]
fn failover_tool_followup_interruption_and_cancel() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let upstream = server.local_addr().unwrap();
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut config = fixture();
    config.port = addr.port();
    let mut access = Access::default();
    access
        .issue(
            &config,
            "synthetic",
            "external".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 40000,
                local_only: false,
            },
        )
        .unwrap();
    let access = Arc::new(Mutex::new(access));
    let listener = Listener::fixture(Arc::new(config), access.clone(), upstream).unwrap();
    let (tx, rx) = mpsc::channel();
    let worker = thread::spawn(move || {
        for i in 0..6 {
            let (mut socket, _) = server.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&socket);
            let mut size = 0;
            let mut head = String::new();
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(length) = line.strip_prefix("content-length: ") {
                    size = length.trim().parse().unwrap()
                }
                head += &line;
            }
            assert!(head.starts_with(if i == 0 { "POST /a/" } else { "POST /b/" }));
            assert!(!head.contains("synthetic"));
            let mut body = vec![0; size];
            reader.read_exact(&mut body).unwrap();
            let input: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(input["model"], "test");
            let reply = match i {
                0 => r#"{"error":{"code":"insufficient_quota"}}"#,
                1 => {
                    r#"{"model":"test","choices":[{"message":{"role":"assistant","tool_calls":[{"id":"t","type":"function","function":{"name":"test","arguments":"{}"}}]}}]}"#
                }
                2 => {
                    assert_eq!(input["messages"][0]["role"], "tool");
                    "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\ndata: {\"choices\":[],\"usage\":{\"prompt_tokens\":9,\"completion_tokens\":8}}\n\ndata: [DONE]\n\n"
                }
                3 => "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}],\"usage\":{\"prompt_tokens\":9,\"completion_tokens\":8}}\n\n",
                4 => "data: {not-json}\n\n",
                _ => {
                    tx.send(()).unwrap();
                    assert_eq!(socket.read(&mut [0]).unwrap(), 0);
                    break;
                }
            };
            let status = if i == 0 {
                "429 Too Many Requests"
            } else {
                "200 OK"
            };
            let mime = if i < 2 {
                "application/json"
            } else {
                "text/event-stream"
            };
            write!(socket,"HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",reply.len()).unwrap();
        }
    });
    let call = |body, headers| {
        let mut out = String::new();
        let headers = format!("X-Tano-Session: wire-test\r\n{headers}");
        send(addr, body, &headers).read_to_string(&mut out).unwrap();
        out
    };
    let req = json!({"model":"coding","messages":[{"role":"user","content":"example"}],"tools":[{"type":"function","function":{"name":"test","parameters":{"type":"object"}}}]});
    assert!(call(req.clone(), "X-Tano-Local-Only: true\r\n").contains("no_eligible_upstream"));
    assert!(access.lock().unwrap().router.calls.is_empty());
    assert!(access.lock().unwrap().router.usage.is_empty());
    let result = call(req.clone(), "");
    assert!(result.contains("tool_calls") && result.contains("coding"));
    let next = json!({"model":"coding","messages":[{"role":"tool","tool_call_id":"t","content":"example"}],"stream":true});
    assert!(call(next.clone(), "").contains("[DONE]"));
    let interrupted = call(next.clone(), "");
    assert!(interrupted.contains("partial") && !interrupted.contains("[DONE]"));
    assert_eq!(interrupted.matches("event: error").count(), 1);
    let malformed = call(next, "");
    assert!(malformed.contains("interrupted") && !malformed.contains("[DONE]"));
    assert_eq!(malformed.matches("event: error").count(), 1);
    let client = send(addr, req, "");
    rx.recv_timeout(Duration::from_secs(5)).unwrap();
    drop(client);
    worker.join().unwrap();
    assert_eq!(access.lock().unwrap().router.calls["a"], 1);
    assert_eq!(access.lock().unwrap().router.calls["b"], 5);
    assert_eq!(access.lock().unwrap().router.usage["a"], (0, 1));
    // Only the stream with a terminal frame settles. The incomplete stream
    // carried a provisional count, and the last request was cancelled.
    assert_eq!(access.lock().unwrap().router.usage["b"], (17, 4));
    drop(listener);
}

pub(super) fn waiting(server: &TcpListener) -> TcpStream {
    server.set_nonblocking(true).unwrap();
    for _ in 0..300 {
        if let Ok((socket, _)) = server.accept() {
            socket.set_nonblocking(false).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut input = BufReader::new(&socket);
            let mut size = 0;
            loop {
                let mut line = String::new();
                assert_ne!(input.read_line(&mut line).unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(length) = line.strip_prefix("content-length: ") {
                    size = length.trim().parse().unwrap()
                }
            }
            assert!(size > 0);
            input.read_exact(&mut vec![0; size]).unwrap();
            return socket;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("fixture did not receive request")
}
pub(super) fn reply(mut socket: TcpStream) {
    let body = r#"{"choices":[{"message":{"role":"assistant","content":"ok"}}]}"#;
    write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
}
pub(super) fn receive(mut socket: TcpStream) -> String {
    let mut out = String::new();
    socket.read_to_string(&mut out).unwrap();
    out
}

#[test]
fn targeted_revocation_does_not_cancel_other_callers_or_migrate_tool_output() {
    for revoke_client in [true, false] {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        let mut cfg = fixture();
        cfg.port = addr.port();
        cfg.routes[0].strategy = super::Strategy::RoundRobin;
        let mut access = Access::default();
        for k in ["one", "two"] {
            access
                .issue(
                    &cfg,
                    k,
                    k.into(),
                    Client {
                        alias_list: vec!["coding".into()],
                        remaining: 50000,
                        local_only: false,
                    },
                )
                .unwrap();
        }
        let access = Arc::new(Mutex::new(access));
        let _listener =
            Listener::fixture(Arc::new(cfg), access.clone(), server.local_addr().unwrap()).unwrap();
        let req = json!({"model":"coding","messages":[{"role":"user","content":"test"}]});
        let header = "X-Tano-Session: shared\r\n";
        let first = send_as(addr, req.clone(), header, "one");
        let mut first_upstream = waiting(&server);
        let second = send_as(addr, req, header, "two");
        let second_upstream = waiting(&server);
        if revoke_client {
            access.lock().unwrap().revoke("one")
        } else {
            access.lock().unwrap().revoke_connection("a")
        }
        assert_eq!(first_upstream.read(&mut [0]).unwrap(), 0);
        assert!(!receive(first).contains("200 OK"));
        reply(second_upstream);
        assert!(receive(second).contains("200 OK"));
        let tool = json!({"model":"coding","messages":[{"role":"tool","content":"private","tool_call_id":"id"}]});
        let denied = receive(send_as(addr, tool.clone(), header, "one"));
        assert!(denied.contains(if revoke_client {
            "unauthorized"
        } else {
            "session_not_migratable"
        }));
        assert!(receive(send_as(addr, tool, "", "two")).contains("session_not_migratable"));
        assert!(server.accept().is_err());
        let a = access.lock().unwrap();
        assert_eq!(a.router.calls["a"], 1);
        assert_eq!(a.router.calls["b"], 1);
    }
}

#[test]
fn truncated_rate_limit_still_pauses_the_upstream() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cfg = fixture();
    cfg.port = addr.port();
    let mut access = Access::default();
    access
        .issue(
            &cfg,
            "synthetic",
            "one".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 50000,
                local_only: false,
            },
        )
        .unwrap();
    let access = Arc::new(Mutex::new(access));
    let _listener =
        Listener::fixture(Arc::new(cfg), access.clone(), server.local_addr().unwrap()).unwrap();
    let req = json!({"model":"coding","messages":[{"role":"user","content":"test"}]});
    let socket = send(addr, req, "");
    let mut upstream = waiting(&server);
    write!(upstream,"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 300\r\nContent-Length: 500\r\nConnection: close\r\n\r\npartial").unwrap();
    drop(upstream);
    assert!(receive(socket).contains("ambiguous_upstream"));
    let a = access.lock().unwrap();
    assert!(
        matches!(a.router.health["a"],super::routing::Health::Paused(t) if t>std::time::Instant::now()+Duration::from_secs(280))
    );
    assert!(!a.router.calls.contains_key("b"));
}

#[test]
fn revoke_while_receiving_body_closes_only_the_old_upload() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cfg = fixture();
    cfg.port = addr.port();
    let access = Arc::new(Mutex::new(Access::default()));
    let issue = |key: &str, id: &str| {
        access
            .lock()
            .unwrap()
            .issue(
                &cfg,
                key,
                id.into(),
                Client {
                    alias_list: vec!["coding".into()],
                    remaining: 50000,
                    local_only: false,
                },
            )
            .unwrap();
    };
    issue("old", "one");
    issue("other", "two");
    let _listener = Listener::fixture(
        Arc::new(cfg.clone()),
        access.clone(),
        server.local_addr().unwrap(),
    )
    .unwrap();
    let body = json!({"model":"coding","messages":[{"role":"user","content":"test"}]}).to_string();
    let upload = |key: &str| {
        let mut socket = TcpStream::connect(addr).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        // Stop at the header boundary so the revoked socket cannot reset
        // while discarding an unread body byte on Windows.
        write!(
            socket,
            concat!(
                "POST /v1/chat/completions HTTP/1.1\r\nHost: {}\r\n",
                "Authorization: Bearer {}\r\nContent-Type: application/json\r\n",
                "Content-Length: {}\r\n\r\n"
            ),
            addr,
            key,
            body.len()
        )
        .unwrap();
        socket
    };
    let old = upload("old");
    let mut other = upload("other");
    let start = std::time::Instant::now();
    loop {
        let ready = {
            let a = access.lock().unwrap();
            a.active_readers("old") == 1 && a.active_readers("other") == 1
        };
        if ready {
            break;
        }
        assert!(start.elapsed() < Duration::from_secs(3));
        thread::sleep(Duration::from_millis(5));
    }
    issue("replacement", "one");
    assert!(receive(old).starts_with("HTTP/1.1 401 Unauthorized"));
    assert!(access.lock().unwrap().router.calls.is_empty());
    other.write_all(body.as_bytes()).unwrap();
    reply(waiting(&server));
    assert!(receive(other).contains("200 OK"));
    let fresh = send_as(
        addr,
        serde_json::from_str(&body).unwrap(),
        "",
        "replacement",
    );
    reply(waiting(&server));
    assert!(receive(fresh).contains("200 OK"));
    assert_eq!(access.lock().unwrap().router.calls.values().sum::<u64>(), 2);
}
