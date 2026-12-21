// SPDX-License-Identifier: Apache-2.0
//! Production gateway state and loopback sockets with an isolated local upstream.
use super::super::{
    tests::fixture,
    wire_tests::{receive, reply, send_as, waiting},
};
use super::{Client, GatewayState, Listener};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, ErrorKind, Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    sync::Arc,
};

fn disconnected(mut socket: TcpStream) {
    match socket.read(&mut [0]) {
        Ok(0) => {}
        Err(err)
            if matches!(
                err.kind(),
                ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted
            ) => {}
        other => panic!("expected a closed socket, got {other:?}"),
    }
}

fn start(state: &GatewayState, upstream: SocketAddr) {
    let mut mgr = state.0.lock().unwrap();
    assert!(mgr.listener.is_none());
    mgr.listener =
        Some(Listener::fixture(mgr.config().unwrap(), mgr.access.clone(), upstream).unwrap());
}

#[test]
fn close_interrupts_active_calls_and_preserves_budget_across_restart() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let upstream = server.local_addr().unwrap();
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cfg = fixture();
    cfg.port = addr.port();
    let state = GatewayState::default();
    let access = {
        let mut mgr = state.0.lock().unwrap();
        mgr.config = Some(Arc::new(cfg));
        mgr.access.clone()
    };
    let cfg = state.0.lock().unwrap().config().unwrap();
    for id in ["first", "second"] {
        access
            .lock()
            .unwrap()
            .issue(
                &cfg,
                id,
                id.into(),
                Client {
                    alias_list: vec!["coding".into()],
                    remaining: 50000,
                    local_only: false,
                },
            )
            .unwrap();
    }
    start(&state, upstream);
    let req = json!({"model":"coding","messages":[{"role":"user","content":"local"}]});
    let first = send_as(addr, req.clone(), "", "first");
    let pending = waiting(&server);
    let mut stream = req.clone();
    stream["stream"] = json!(true);
    let second = send_as(addr, stream, "", "second");
    let mut streaming = waiting(&server);
    let partial = "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n";
    write!(
        streaming,
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\n\r\n{partial}",
        partial.len() + 100
    )
    .unwrap();
    let mut reader = BufReader::new(second);
    loop {
        let mut line = String::new();
        assert_ne!(reader.read_line(&mut line).unwrap(), 0);
        if line.starts_with("data:") && line.contains("partial") {
            break;
        }
    }
    let snapshot = || {
        let a = access.lock().unwrap();
        let remaining = |id| a.clients[&a.authenticate(id).unwrap()].1.remaining;
        (
            remaining("first"),
            remaining("second"),
            a.router.reserved["a"],
            a.router.usage["a"],
        )
    };
    let before = snapshot();
    assert!(before.0 < 50000 && before.1 < 50000);
    assert_eq!(before.2, 100000 - before.0 - before.1);
    assert_eq!(before.3, (0, 2));
    state.close();
    let rejection = receive(first);
    assert!(rejection.starts_with("HTTP/1.1 502"));
    assert!(rejection.contains("interrupted"));
    let mut tail = String::new();
    reader.read_to_string(&mut tail).unwrap();
    assert!(tail.contains("event: error"));
    assert!(tail.contains("interrupted"));
    assert!(!tail.contains("[DONE]"));
    disconnected(pending);
    disconnected(streaming);
    assert!(server.accept().is_err());
    assert!(TcpStream::connect(addr).is_err());
    assert_eq!(snapshot(), before);
    start(&state, upstream);
    assert_eq!(snapshot(), before);
    access.lock().unwrap().revoke("first");
    assert!(receive(send_as(addr, req.clone(), "", "first")).contains("unauthorized"));
    assert!(server.accept().is_err());
    let fresh = send_as(addr, req, "", "second");
    reply(waiting(&server));
    assert!(receive(fresh).contains("200 OK"));
    state.close();
    assert!(TcpListener::bind(addr).is_ok());
    let a = access.lock().unwrap();
    assert!(a.authenticate("first").is_err());
    assert!(a.clients[&a.authenticate("second").unwrap()].1.remaining < before.1);
    assert_eq!(a.router.calls["a"], 3);
    assert_eq!(a.router.usage["a"], (0, 3));
    assert!(!a.router.calls.contains_key("b"));
    println!(
        "gateway close: two interrupted, reserved={}, unknown=2, resumed=1, revoked=1, retries=0",
        before.2
    );
}

#[test]
fn terminal_stream_settles_without_waiting_for_upstream_eof() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut cfg = fixture();
    cfg.port = addr.port();
    let state = GatewayState::default();
    let access = {
        let mut mgr = state.0.lock().unwrap();
        mgr.config = Some(Arc::new(cfg));
        mgr.access.clone()
    };
    let cfg = state.0.lock().unwrap().config().unwrap();
    access
        .lock()
        .unwrap()
        .issue(
            &cfg,
            "one",
            "one".into(),
            Client {
                alias_list: vec!["coding".into()],
                remaining: 50000,
                local_only: false,
            },
        )
        .unwrap();
    start(&state, server.local_addr().unwrap());
    let req =
        json!({"model":"coding","stream":true,"messages":[{"role":"user","content":"local"}]});
    let mut downstream = send_as(addr, req, "", "one");
    let mut upstream = waiting(&server);
    let data="data: {\"choices\":[],\"usage\":{\"prompt_tokens\":6,\"completion_tokens\":2}}\n\ndata: [DONE]\n\n";
    write!(
        upstream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\n\r\n{data}",
        data.len() + 100
    )
    .unwrap();
    let mut response = String::new();
    downstream.read_to_string(&mut response).unwrap();
    assert_eq!(response.matches("[DONE]").count(), 1);
    assert!(response.ends_with("data: [DONE]\n\n"));
    assert!(!response.contains("interrupted"));
    assert_eq!(access.lock().unwrap().router.usage["a"], (8, 0));
    disconnected(upstream);
    state.close();
}
