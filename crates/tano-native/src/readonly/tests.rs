// SPDX-License-Identifier: Apache-2.0
use super::*;
use crate::readonly_imap as imap;

pub(super) fn binding() -> Binding {
    Binding {
        module_id: "user.reader".into(),
        scope: "workspace:one".into(),
        digest: "a".repeat(64),
        uid: 7,
        config: Config {
            profile: "imap.inbox.v1".into(),
            host: "imap.qq.com".into(),
            port: 993,
            tls: true,
        },
    }
}
pub(super) fn issue(l: &mut Ledger, b: &Binding) -> Receipt {
    let seq = l.approve("main", b, Instant::now()).unwrap();
    l.issue(seq, b.clone(), true, Instant::now()).unwrap()
}
#[test]
fn rejects_scope_escalation_unknown_fields_and_unapproved_targets() {
    let mut l = Ledger::default();
    let b = binding();
    assert!(l.approve("aux", &b, Instant::now()).is_err());
    for field in 0..8 {
        let mut bad = b.clone();
        match field {
            0 => bad.config.tls = false,
            1 => bad.config.port = 143,
            2 => bad.config.host = "imap.qq.com.attacker.org".into(),
            3 => bad.config.profile = "raw".into(),
            4 => bad.scope = "a\nwindow".into(),
            5 => bad.module_id = "".into(),
            6 => bad.digest = "x".repeat(64),
            _ => bad.uid = 0,
        }
        assert!(l.approve("main", &bad, Instant::now()).is_err());
    }
    let id = l.approve("main", &b, Instant::now()).unwrap();
    assert!(l.issue(id, b.clone(), false, Instant::now()).is_err());
    let r = issue(&mut l, &b);
    for field in 0..6 {
        let (mut bad, mut token) = (b.clone(), r.clone());
        match field {
            0 => bad.module_id = "other".into(),
            1 => bad.scope = "two".into(),
            2 => bad.digest = "b".repeat(64),
            3 => bad.uid = 8,
            4 => token.generation += 1,
            _ => token.handle.clear(),
        }
        assert!(l
            .begin("main", &bad, &token, Input::Search {}, Instant::now())
            .is_err());
        assert!(l.revoke("main", &bad, &token).is_err());
    }
    for json in [
        r#"{"op":"search","raw":"STORE"}"#,
        r#"{"op":"fetch"}"#,
        r#"{"op":"peek","uid":"1:*","uidValidity":5}"#,
        r#"{"op":"flags","uid":7,"uidValidity":5,"mailbox":"other"}"#,
        r#"{"op":"delete"}"#,
    ] {
        assert!(serde_json::from_str::<Input>(json).is_err());
    }
    for ip in [
        "0.0.0.0",
        "127.0.0.1",
        "10.1.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.1.1",
        "172.16.0.1",
        "::1",
        "fc00::1",
        "::ffff:127.0.0.1",
        "2002:abcd::1",
        "2001:db8::1",
    ] {
        assert!(!public(ip.parse().unwrap()));
    }
}
#[test]
fn revoked_and_expired_work_cannot_publish_even_after_reactivation() {
    let mut l = Ledger::default();
    let b = binding();
    let id = l.approve("main", &b, Instant::now()).unwrap();
    l.reset();
    assert!(l.issue(id, b.clone(), true, Instant::now()).is_err());
    let r = issue(&mut l, &b);
    assert!(l.approve("main", &b, Instant::now()).is_err());
    assert!(l
        .begin("aux", &b, &r, Input::Search {}, Instant::now())
        .is_err());
    let (cancel, budget, _) = l
        .begin("main", &b, &r, Input::Search {}, Instant::now())
        .unwrap();
    assert!(l
        .begin("main", &b, &r, Input::Search {}, Instant::now())
        .is_err());
    l.revoke("main", &b, &r).unwrap();
    assert!(*cancel.borrow());
    let r2 = issue(&mut l, &b);
    assert!(l.finish("main", &b, &r, budget, 20, None).is_err());
    assert!(l
        .begin("main", &b, &r, Input::Search {}, Instant::now())
        .is_err());
    assert!(l
        .begin("main", &b, &r2, Input::Search {}, Instant::now() + TTL)
        .is_err());
}
#[test]
fn search_does_not_authorize_other_messages_or_a_reused_uid() {
    let mut l = Ledger::default();
    let b = binding();
    let r = issue(&mut l, &b);
    let peek = Input::Peek {
        uid: 7,
        uid_validity: 5,
    };
    assert!(l.begin("main", &b, &r, peek, Instant::now()).is_err());
    let (_, budget, _) = l
        .begin("main", &b, &r, Input::Search {}, Instant::now())
        .unwrap();
    let reply = Reply {
        uid_validity: 5,
        uids: Some(vec![7, 8]),
        ..Default::default()
    };
    l.finish("main", &b, &r, budget, 200, Some(&reply)).unwrap();
    for bad in [
        Input::Flags {
            uid: 8,
            uid_validity: 5,
        },
        Input::Peek {
            uid: 8,
            uid_validity: 5,
        },
        Input::Peek {
            uid: 7,
            uid_validity: 6,
        },
    ] {
        assert!(l.begin("main", &b, &r, bad, Instant::now()).is_err());
    }
    let (_, budget, _) = l.begin("main", &b, &r, peek, Instant::now()).unwrap();
    assert!(l
        .finish(
            "main",
            &b,
            &r,
            budget,
            20,
            Some(&Reply {
                uid_validity: 6,
                ..Default::default()
            })
        )
        .is_err());
    assert!(l.grant.is_none());
}
#[test]
fn bounded_bytes_and_call_count_are_reserved_before_io() {
    for bytes in [false, true] {
        let mut l = Ledger::default();
        let b = binding();
        let r = issue(&mut l, &b);
        for _ in 0..if bytes {
            MAX_TOTAL / MAX_BYTES
        } else {
            MAX_CALLS
        } {
            let (_, quota, _) = l
                .begin("main", &b, &r, Input::Search {}, Instant::now())
                .unwrap();
            assert_eq!(quota, MAX_BYTES);
            if bytes {
                assert!(l.finish("main", &b, &r, quota, quota + 1, None).is_err())
            } else {
                l.finish("main", &b, &r, quota, 30, Some(&Reply::default()))
                    .unwrap()
            }
        }
        assert_eq!(
            l.begin("main", &b, &r, Input::Search {}, Instant::now())
                .unwrap_err(),
            QUOTA
        );
    }
}

async fn transcript(response: &str, input: Input) -> (Result<Reply, String>, String) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let (io, mut server) = tokio::io::duplex(8192);
    server.write_all(response.as_bytes()).await.unwrap();
    server.shutdown().await.unwrap();
    let (_tx, stop) = watch::channel(false);
    let mut client = imap::Session::new(
        io,
        1024,
        Permit {
            stop,
            deadline: Instant::now() + TTL,
        },
    );
    let result = client.query(input).await;
    drop(client);
    let mut commands = String::new();
    server.read_to_string(&mut commands).await.unwrap();
    (result, commands)
}
#[tokio::test]
async fn imap_only_examines_searches_and_peeks_exact_message() {
    let pre = "* OK [UIDVALIDITY 23] ok\r\nA2 OK [READ-ONLY] done\r\n";
    let (result, cmd) = transcript(
        &format!("{pre}* SEARCH 1 7 8\r\nA3 OK done\r\n"),
        Input::Search {},
    )
    .await;
    assert_eq!(result.unwrap().uids.unwrap(), vec![8, 7, 1]);
    assert_eq!(cmd, "A2 EXAMINE INBOX\r\nA3 UID SEARCH ALL\r\n");
    let (result, cmd) = transcript(
        &format!("{pre}* 1 FETCH (UID 7 FLAGS (\\Seen Foo))\r\nA3 OK done\r\n"),
        Input::Flags {
            uid: 7,
            uid_validity: 23,
        },
    )
    .await;
    assert_eq!(result.unwrap().flags.unwrap(), vec!["\\Seen"]);
    assert_eq!(cmd, "A2 EXAMINE INBOX\r\nA3 UID FETCH 7 (UID FLAGS)\r\n");
    let peek = Input::Peek {
        uid: 7,
        uid_validity: 23,
    };
    let (result, cmd) = transcript(
        &format!("{pre}* 1 FETCH (UID 7 FLAGS () BODY[] {{3}}\r\nabc)\r\nA3 OK done\r\n"),
        peek,
    )
    .await;
    assert_eq!(result.unwrap().body_base64.unwrap(), "YWJj");
    for valid in [
        "BODY[] {3}\r\nabc UID 7 FLAGS ()",
        "FLAGS () BODY[] {3}\r\nabc UID 7",
    ] {
        let (result, _) =
            transcript(&format!("{pre}* 1 FETCH ({valid})\r\nA3 OK done\r\n"), peek).await;
        assert_eq!(result.unwrap().body_base64.unwrap(), "YWJj");
    }
    assert_eq!(
        cmd,
        "A2 EXAMINE INBOX\r\nA3 UID FETCH 7 (UID FLAGS BODY.PEEK[])\r\n"
    );
    let (result, cmd) = transcript(&pre.replace("23", "42"), peek).await;
    assert!(result.is_err());
    assert_eq!(cmd, "A2 EXAMINE INBOX\r\n");
    for bad in [
        "UID 8 FLAGS () BODY[] {3}\r\nabc)",
        "UID 7 FLAGS (foo BODY[] {3}\r\nabc bar))",
        "UID 7 FLAGS () BODY[] {99999999999}\r\n",
        "UID 7 FLAGS () BODY[] {1}\r\na",
        "UID 7 UID 8 FLAGS () BODY[] {3}\r\nabc)",
    ] {
        let (result, _) =
            transcript(&format!("{pre}* 1 FETCH ({bad}\r\nA3 OK done\r\n"), peek).await;
        assert!(result.is_err());
    }
    assert!(!imap::credential("deny\r\nA2 DELETE"));
    assert!(!imap::credential("bad\""));
}

#[test]
fn approval_pins_identity_and_missing_or_unverifiable_uids_require_fresh_approval() {
    let mut l = Ledger::default();
    let b = binding();
    let mut other = b.clone();
    other.uid += 1;
    let seq = l.approve("main", &b, Instant::now()).unwrap();
    assert!(l.issue(seq, other, true, Instant::now()).is_err());
    l.reset();
    for ids in [vec![8], vec![7, 8]] {
        let r = issue(&mut l, &b);
        let (_, budget, _) = l
            .begin("main", &b, &r, Input::Search {}, Instant::now())
            .unwrap();
        let reply = Reply {
            uid_validity: 1,
            uids: Some(ids.clone()),
            ..Default::default()
        };
        l.finish("main", &b, &r, budget, 40, Some(&reply)).unwrap();
        if ids.contains(&7) {
            let (_, budget, _) = l
                .begin(
                    "main",
                    &b,
                    &r,
                    Input::Flags {
                        uid: 7,
                        uid_validity: 1,
                    },
                    Instant::now(),
                )
                .unwrap();
            l.finish("main", &b, &r, budget, budget, None).unwrap();
        }
        assert!(l
            .begin("main", &b, &r, Input::Search {}, Instant::now())
            .is_err());
    }
}

#[test]
fn restart_rejects_previous_receipt_with_same_generation_and_identity() {
    let b = binding();
    let stale = issue(&mut Ledger::default(), &b);
    let mut ledger = Ledger::default();
    let fresh = issue(&mut ledger, &b);
    assert_eq!(stale.generation, fresh.generation);
    assert!(ledger
        .begin("main", &b, &stale, Input::Search {}, Instant::now())
        .is_err());
    assert!(ledger.revoke("main", &b, &stale).is_err());
    ledger
        .begin("main", &b, &fresh, Input::Search {}, Instant::now())
        .unwrap();
}

#[tokio::test]
async fn fetch_requires_top_level_identity_and_unambiguous_flags() {
    let pre = "* OK [UIDVALIDITY 23] ok\r\nA2 OK [READ-ONLY] done\r\n";
    let input = Input::Flags {
        uid: 7,
        uid_validity: 23,
    };
    for invalid in [
        "FLAGS (foo UID 7 bar)",
        r#"UID 7 FLAGS ("\Seen")"#,
        r"UID 7 FLAGS (\\Seen)",
        r"UID 7 FLAGS (\)",
        "UID 7 FLAGS (bad%atom)",
        "XFLAGS (\\Seen) UID 7 FLAGS ()",
        "UID 7 FLAGS (\\Seen) FLAGS(\\Draft)",
        "UID 7 FLAGS (\\Seen) extra",
    ] {
        let (result, _) = transcript(
            &format!("{pre}* 1 FETCH ({invalid})\r\nA3 OK done\r\n"),
            input,
        )
        .await;
        assert!(result.is_err(), "{invalid}");
    }
    let (result, _) = transcript(
        &format!("{pre}* 1 FETCH (FLAGS (foo UID 8 bar \\Seen) UID 7)\r\nA3 OK done\r\n"),
        input,
    )
    .await;
    assert_eq!(result.unwrap().flags.unwrap(), vec!["\\Seen"]);
}

#[tokio::test]
async fn revoked_or_expired_between_commands_does_not_emit_fetch_or_login() {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    for expire in [false, true] {
        let (tx, stop) = watch::channel(false);
        let (io, peer) = tokio::io::duplex(1024);
        let mut peer = BufReader::new(peer);
        let deadline = if expire {
            Instant::now()
        } else {
            Instant::now() + TTL
        };
        let mut client = imap::Session::new(io, 1024, Permit { stop, deadline });
        if !expire {
            let server = async {
                let mut line = String::new();
                peer.read_line(&mut line).await.unwrap();
                assert_eq!(line, "A2 EXAMINE INBOX\r\n");
                tx.send_replace(true);
                peer.write_all(b"* OK [UIDVALIDITY 23] ok\r\nA2 OK [READ-ONLY] done\r\n")
                    .await
                    .unwrap();
                peer.shutdown().await.unwrap();
            };
            let ((), result) = tokio::join!(
                server,
                client.query(Input::Peek {
                    uid: 7,
                    uid_validity: 23
                })
            );
            assert_eq!(result.err().as_deref(), Some(DENIED));
        } else {
            peer.shutdown().await.unwrap();
        }
        assert_eq!(
            client.login("example", "test").await.err().as_deref(),
            Some(DENIED)
        );
        drop(client);
        assert_eq!(peer.read(&mut [0]).await.unwrap(), 0);
    }
}

#[tokio::test]
async fn revoked_partial_command_does_not_resume_after_backpressure() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let (tx, stop) = watch::channel(false);
    let (io, mut peer) = tokio::io::duplex(4);
    let mut client = imap::Session::new(
        io,
        1024,
        Permit {
            stop,
            deadline: Instant::now() + TTL,
        },
    );
    let server = async {
        let mut prefix = [0; 4];
        peer.read_exact(&mut prefix).await.unwrap();
        assert_eq!(&prefix, b"A2 E");
        tx.send_replace(true);
        peer.shutdown().await.unwrap();
        let mut rest = Vec::new();
        peer.read_to_end(&mut rest).await.unwrap();
        assert!(rest.is_empty());
    };
    let request = async move {
        assert_eq!(
            client.query(Input::Search {}).await.err().as_deref(),
            Some(DENIED)
        );
    };
    tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(request, server)
    })
    .await
    .unwrap();
}
