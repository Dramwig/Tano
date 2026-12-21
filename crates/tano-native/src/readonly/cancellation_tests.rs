// SPDX-License-Identifier: Apache-2.0
use super::*;
use crate::readonly::tests::{binding, issue};
use crate::readonly_imap as imap;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

async fn interrupt(fetch: bool, replace: bool) {
    let host = Arc::new(Transport {
        policy: crate::readonly_transport_policy(),
        ledger: Mutex::default(),
        account: None,
    });
    let b = binding();
    let r = issue(&mut host.lock().unwrap(), &b);
    let input = if fetch {
        host.request("main", &b, &r, Input::Search {}, |_, _| async {
            Ok((
                Reply {
                    uid_validity: 23,
                    uids: Some(vec![7]),
                    ..Reply::default()
                },
                80,
            ))
        })
        .await
        .unwrap();
        Input::Peek {
            uid: 7,
            uid_validity: 23,
        }
    } else {
        Input::Search {}
    };
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let pending = host.clone();
    let old = r.clone();
    let task = tokio::spawn(async move {
        pending
            .request(
                "main",
                &binding(),
                &old,
                input,
                |quota, permit| async move {
                    let socket = TcpStream::connect(addr).await.unwrap();
                    let mut io = imap::Session::new(socket, quota, permit);
                    let reply = io.query(input).await?;
                    Ok((reply, quota - io.remaining))
                },
            )
            .await
    });
    let mut peer = BufReader::new(listener.accept().await.unwrap().0);
    let mut line = String::new();
    peer.read_line(&mut line).await.unwrap();
    assert_eq!(line, "A2 EXAMINE INBOX\r\n");
    peer.write_all(b"* OK [UIDVALIDITY 23] ok\r\nA2 OK [READ-ONLY] done\r\n")
        .await
        .unwrap();
    line.clear();
    peer.read_line(&mut line).await.unwrap();
    assert_eq!(
        line,
        if fetch {
            "A3 UID FETCH 7 (UID FLAGS BODY.PEEK[])\r\n"
        } else {
            "A3 UID SEARCH ALL\r\n"
        }
    );
    if replace {
        let mut l = host.lock().unwrap();
        l.revoke("main", &b, &r).unwrap();
        let fresh = issue(&mut l, &b);
        l.begin("main", &b, &fresh, Input::Search {}, Instant::now())
            .unwrap();
    }
    task.abort();
    assert!(task.await.is_err_and(|err| err.is_cancelled()));
    assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
    let mut l = host.lock().unwrap();
    if fetch && !replace {
        assert!(l.grant.is_none());
    } else {
        let grant = l.grant.as_ref().unwrap();
        assert_eq!(grant.bytes, MAX_BYTES);
        assert_eq!(grant.remaining, MAX_CALLS - 1);
        assert_eq!(grant.busy, replace);
        if !replace {
            l.begin("main", &b, &r, Input::Search {}, Instant::now())
                .unwrap();
        }
    }
}
#[tokio::test]
async fn aborted_search_keeps_charge_and_releases_slot() {
    tokio::time::timeout(Duration::from_secs(5), interrupt(false, false))
        .await
        .unwrap();
}
#[tokio::test]
async fn aborted_fetch_invalidates_selection() {
    tokio::time::timeout(Duration::from_secs(5), interrupt(true, false))
        .await
        .unwrap();
}
#[tokio::test]
async fn aborted_fetch_cannot_release_new_slot() {
    tokio::time::timeout(Duration::from_secs(5), interrupt(true, true))
        .await
        .unwrap();
}
