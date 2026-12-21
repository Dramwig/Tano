// SPDX-License-Identifier: Apache-2.0
use super::*;
use crate::model_gateway::{oauth::tests::fixture, tests::fixture as config};

async fn start() -> (Pending, watch::Sender<u64>, String, String) {
    let (tx, rx) = watch::channel(0);
    let upstream = &config().connections[0];
    assert!(matches!(
        authorize(upstream, rx.clone(), tokio::sync::oneshot::channel().0).await,
        Err("oauth_unverified")
    ));
    let (pending, url) = Pending::bind(&fixture(), upstream, rx).await.unwrap();
    let host = pending.listener.local_addr().unwrap().to_string();
    assert!(host.starts_with("127.0.0.1:"));
    assert!(!url.as_str().contains(&pending.grant.verifier));
    let request = format!("GET /tano/model-gateway/oauth/callback?state={}&code=test%2Bcode HTTP/1.1\r\nHost: {host}\r\n\r\n", pending.grant.state);
    (pending, tx, host, request)
}

#[tokio::test]
async fn one_redirect_then_socket_closed() {
    let (pending, tx, host, request) = start().await;
    let verifier = pending.grant.verifier.clone();
    let redirect = pending.grant.redirect.clone();
    let task = tokio::spawn(pending.wait());
    let mut wrong = TcpStream::connect(&host).await.unwrap();
    wrong
        .write_all(request.replace("state=", "state=wrong").as_bytes())
        .await
        .unwrap();
    let mut client = TcpStream::connect(&host).await.unwrap();
    client.write_all(request.as_bytes()).await.unwrap();
    let mut response = String::new();
    client.read_to_string(&mut response).await.unwrap();
    assert!(response.contains("200 OK") && response.contains("no-store"));
    assert!(!response.contains("test") && !response.contains("state="));
    let exchange = task.await.unwrap().unwrap();
    assert_eq!(exchange.code, "test+code");
    assert_eq!(exchange.redirect, redirect);
    assert_eq!(exchange.verifier, verifier);
    assert!(TcpStream::connect(&host).await.is_err());
    tx.send(1).unwrap();
    assert!(exchange.generation.has_changed().unwrap());
}

#[tokio::test]
async fn malformed_requests_do_not_authorize() {
    let (pending, _tx, host, request) = start().await;
    for invalid in [
        request.replace("GET ", "POST "),
        request.replace(&host, "localhost"),
        request.replace("Host:", &format!("Host: {host}\r\nHOST:")),
        request.replace("Host:", "Content-Length: 1\r\nHost:"),
        request.replace("Host:", "Transfer-Encoding: chunked\r\nHost:"),
        request.replace("/callback?", "/extra/../callback?"),
        request.replace("code=", "code=x&code="),
        request.replace("state=", "state=x&state="),
        request.replace("code=", "code=%0a"),
        format!("{request}body"),
    ] {
        assert!(parse(&invalid, &pending.grant).is_none());
    }
}

#[tokio::test]
async fn cancellation_and_timeout_close_even_a_partial_request() {
    for kind in 0..3 {
        let (mut pending, tx, host, _) = start().await;
        let mut client = TcpStream::connect(&host).await.unwrap();
        client.write_all(b"GET /").await.unwrap();
        if kind == 2 {
            pending.deadline = Instant::now() + Duration::from_millis(50);
        }
        let task = tokio::spawn(pending.wait());
        tokio::task::yield_now().await;
        match kind {
            0 => tx.send(1).unwrap(),
            1 => drop(tx),
            _ => {}
        }
        let result = timeout(Duration::from_secs(1), task)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            result.err(),
            Some(if kind == 2 {
                "callback_timeout"
            } else {
                "authorization_changed"
            })
        );

        let mut buf = [0; 1];
        assert!(matches!(
            timeout(Duration::from_secs(1), client.read(&mut buf)).await,
            Ok(Ok(0) | Err(_))
        ));
        assert!(TcpStream::connect(&host).await.is_err());
    }
}

#[tokio::test]
async fn bounded_invalid_clients_and_slow_peer() {
    let (pending, _tx, host, request) = start().await;
    let task = tokio::spawn(pending.wait());
    let mut slow = TcpStream::connect(&host).await.unwrap();
    slow.write_all(b"GET /").await.unwrap();
    let mut byte = [0; 1];
    assert!(matches!(
        timeout(Duration::from_secs(5), slow.read(&mut byte)).await,
        Ok(Ok(0) | Err(_))
    ));
    for i in 1..32 {
        let mut socket = TcpStream::connect(&host).await.unwrap();
        let bad = if i == 1 {
            "a".repeat(16384)
        } else {
            request.replace("Host:", "Host: wrong\r\nHost:")
        };
        socket.write_all(bad.as_bytes()).await.unwrap();
        assert!(matches!(
            timeout(Duration::from_secs(1), socket.read(&mut byte)).await,
            Ok(Ok(0) | Err(_))
        ));
    }
    assert_eq!(task.await.unwrap().err(), Some("callback_limit"));
    assert!(TcpStream::connect(&host).await.is_err());
}
