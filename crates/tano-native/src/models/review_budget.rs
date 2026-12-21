// SPDX-License-Identifier: Apache-2.0
//! Local Windows reviewer only. Micro-CNY throughout. An incomplete request
//! costs its full reservation until separately reconciled by the operator.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{File, OpenOptions},
    io::{Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::Path,
    sync::Mutex,
};

const CLOSED: &str = "本地 DeepSeek 预算不足、账本忙或未通过校验，未发送请求";
const INPUT: u64 = 1 << 20;
const OUTPUT: u64 = 8192;
// deepseek-flash peak rates, text chat only. Recheck before changing policy.
const HOLD: u64 = 2 * INPUT + 8 * OUTPUT;
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Serialize, Deserialize)]
#[serde(tag = "event", deny_unknown_fields)]
enum Row {
    Open {
        cap: u64,
        prior: u64,
    },
    RaiseLimit {
        seq: u64,
        previous: u64,
        cap: u64,
    },
    Reserve {
        seq: u64,
        hold: u64,
    },
    Settle {
        seq: u64,
        input: u64,
        output: u64,
        digest: String,
    },
}

// The sidecar detects partial writes and truncation between processes. The
// reviewer also pins the approved prefix in memory through the last write.
// Neither is a trust anchor against an operator restoring both files offline.
type Prefix = Mutex<Option<(usize, [u8; 32], u64)>>;

struct Journal {
    head: File,
    history: Vec<u8>,
    prefix: Option<&'static Prefix>,
    file: File,
    cap: u64,
    spent: u64,
    seq: u64,
    seen: HashSet<String>,
}

impl Journal {
    fn load(path: &Path) -> Result<Self> {
        if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return Err(CLOSED);
        }
        let head_path = path.with_extension("head");
        if !head_path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() == 32)
        {
            return Err(CLOSED);
        }
        let head = OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(head_path)
            .map_err(|_| CLOSED)?;
        let file = OpenOptions::new()
            .share_mode(0)
            .read(true)
            .append(true)
            .open(path)
            .map_err(|_| CLOSED)?;
        file.try_lock().map_err(|_| CLOSED)?;
        let mut text = String::new();
        (&file)
            .take(1_048_577)
            .read_to_string(&mut text)
            .map_err(|_| CLOSED)?;
        if text.len() > 1_048_576 || !text.ends_with('\n') {
            return Err(CLOSED);
        }
        let mut expected = [0u8; 32];
        (&head).read_exact(&mut expected).map_err(|_| CLOSED)?;
        if <[u8; 32]>::from(Sha256::digest(text.as_bytes())) != expected {
            return Err(CLOSED);
        }
        let mut rows = text
            .lines()
            .map(|line| serde_json::from_str::<Row>(line).map_err(|_| CLOSED));
        let Some(Ok(Row::Open { cap, prior })) = rows.next() else {
            return Err(CLOSED);
        };
        if cap == 0 || prior > cap {
            return Err(CLOSED);
        }
        let mut book = Self {
            head,
            history: text.as_bytes().to_vec(),
            prefix: None,
            file,
            cap,
            spent: prior,
            seq: 0,
            seen: HashSet::new(),
        };
        let mut pending = false;
        for row in rows {
            match row? {
                Row::RaiseLimit { seq, previous, cap }
                    if seq == book.seq && previous == book.cap && cap > previous =>
                {
                    // A later approval cannot retroactively settle an uncertain request.
                    pending = false;
                    book.cap = cap;
                }
                Row::Reserve { seq, hold } if seq == book.seq + 1 && hold == HOLD => {
                    book.spent = book
                        .spent
                        .checked_add(hold)
                        .filter(|v| *v <= book.cap)
                        .ok_or(CLOSED)?;
                    book.seq = seq;
                    pending = true;
                }
                Row::Settle {
                    seq,
                    input,
                    output,
                    digest,
                } if pending
                    && seq == book.seq
                    && (1..=INPUT).contains(&input)
                    && (1..=OUTPUT).contains(&output)
                    && digest.len() == 64
                    && digest
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                    && book.seen.insert(digest.clone()) =>
                {
                    book.spent = book.spent - HOLD + 2 * input + 8 * output;
                    pending = false;
                }
                _ => return Err(CLOSED),
            }
        }
        book.spent
            .checked_add(HOLD)
            .filter(|v| *v <= book.cap)
            .ok_or(CLOSED)?;
        Ok(book)
    }

    fn bind(mut self, prefix: &'static Prefix) -> Result<Self> {
        let mut mark = prefix.lock().map_err(|_| CLOSED)?;
        if let Some((len, expected, approved_cap)) = *mark {
            if self.cap != approved_cap {
                return Err(CLOSED);
            }
            if <[u8; 32]>::from(Sha256::digest(self.history.get(..len).ok_or(CLOSED)?)) != expected
            {
                return Err(CLOSED);
            }
        }
        *mark = Some((
            self.history.len(),
            Sha256::digest(&self.history).into(),
            self.cap,
        ));
        self.prefix = Some(prefix);
        Ok(self)
    }

    fn append(&mut self, row: Row) -> Result<()> {
        let mut bytes = serde_json::to_vec(&row).map_err(|_| CLOSED)?;
        bytes.push(b'\n');
        use std::io::Seek;
        self.file
            .write_all(&bytes)
            .and_then(|_| self.file.sync_all())
            .map_err(|_| CLOSED)?;
        self.history.extend_from_slice(&bytes);
        let digest: [u8; 32] = Sha256::digest(&self.history).into();
        self.head
            .rewind()
            .and_then(|_| self.head.write_all(&digest))
            .and_then(|_| self.head.sync_all())
            .map_err(|_| CLOSED)?;
        if let Some(prefix) = self.prefix {
            *prefix.lock().map_err(|_| CLOSED)? = Some((self.history.len(), digest, self.cap));
        }
        Ok(())
    }

    fn reserve(mut self, body: &str) -> Result<Self> {
        let v: serde_json::Value = serde_json::from_str(body).map_err(|_| CLOSED)?;
        if v["model"] != "deepseek-flash"
            || v["stream"] != false
            || !matches!(v["max_tokens"].as_u64(), Some(1..=OUTPUT))
            || !v["messages"].as_array().is_some_and(|ms| {
                !ms.is_empty()
                    && ms
                        .iter()
                        .all(|m| m["content"].is_string() || m["content"].is_null())
            })
            || v.get("tools").is_some_and(|t| {
                !t.as_array()
                    .is_some_and(|ts| ts.iter().all(|x| x["type"] == "function"))
            })
        {
            return Err(CLOSED);
        }
        self.seq += 1;
        self.append(Row::Reserve {
            seq: self.seq,
            hold: HOLD,
        })?;
        Ok(self)
    }

    fn settle(mut self, bytes: &[u8]) -> Result<()> {
        const UNKNOWN: &str = "DeepSeek 回执无法核实，保留全额预留";
        let v: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| UNKNOWN)?;
        let usage = &v["usage"];
        let input = usage["prompt_tokens"]
            .as_u64()
            .filter(|v| (1..=INPUT).contains(v))
            .ok_or(UNKNOWN)?;
        let output = usage["completion_tokens"]
            .as_u64()
            .filter(|v| (1..=OUTPUT).contains(v))
            .ok_or(UNKNOWN)?;
        let id = v["id"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 512)
            .ok_or(UNKNOWN)?;
        let digest = format!("{:x}", Sha256::digest(id.as_bytes()));
        if v["model"] != "deepseek-flash"
            || !v["error"].is_null()
            || usage["total_tokens"].as_u64() != Some(input + output)
            || self.seen.contains(&digest)
        {
            return Err(UNKNOWN);
        }
        self.append(Row::Settle {
            seq: self.seq,
            input,
            output,
            digest,
        })
        .map_err(|_| UNKNOWN)
    }
}

#[cfg(tano_local_seed_dev)]
fn open() -> Result<Journal> {
    let root = std::env::var_os("LOCALAPPDATA").ok_or(CLOSED)?;
    static PREFIX: Prefix = Mutex::new(None);
    Journal::load(&Path::new(&root).join("app.tano.seed.review/deepseek-budget-v1.jsonl"))?
        .bind(&PREFIX)
}

// One explicit process launch delegates a single session, never a profile
// preference. Web content cannot set the launch arguments or renew a grant.
const DELEGATION: &str = "--delegate-deepseek-micro-cny=";

fn delegated_cap(args: &[String], allowed_profiles: &[&str]) -> Result<Option<u64>> {
    if !args.iter().any(|s| s.starts_with(DELEGATION)) {
        return Ok(None);
    }
    let [profile, option] = args else {
        return Err(CLOSED);
    };
    if !allowed_profiles.contains(&profile.as_str()) {
        return Err(CLOSED);
    }
    let cap = option
        .strip_prefix(DELEGATION)
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n > 0)
        .ok_or(CLOSED)?;
    Ok(Some(cap))
}

#[cfg(tano_local_seed_dev)]
pub(super) fn claim(config: &super::Connection) -> Result<bool> {
    use std::sync::atomic::{AtomicBool, Ordering};
    static USED: AtomicBool = AtomicBool::new(false);
    let Some(cap) = delegated_cap(
        &std::env::args().skip(1).collect::<Vec<_>>(),
        crate::DELEGATED_REVIEW_PROFILES,
    )?
    else {
        return Ok(false);
    };
    let book = open()?;
    if config.protocol != "openai"
        || config.model != "deepseek-flash"
        || config.base_url != "https://api.deepseek.com/v1"
        || book.cap != cap
        || book.spent.saturating_add(HOLD) > cap
        || USED.swap(true, Ordering::SeqCst)
    {
        return Err(CLOSED);
    }
    Ok(true)
}

#[cfg(tano_local_seed_dev)]
fn short_output() -> bool {
    std::env::var("TANO_REVIEW_THINKING").as_deref() == Ok("disabled")
}

// Apply only after validating the original renderer request. No configurable
// provider parameters are exposed to the candidate or to the frontend.
fn without_thinking(body: &str) -> Result<String> {
    let mut data: serde_json::Value = serde_json::from_str(body).map_err(|_| CLOSED)?;
    if data["model"] != "deepseek-flash" || data.get("thinking").is_some() {
        return Err(CLOSED);
    }
    data["thinking"] = serde_json::json!({"type":"disabled"});
    let encoded = data.to_string();
    if encoded.len() > super::MAX_BODY {
        return Err(CLOSED);
    }
    Ok(encoded)
}

#[cfg(tano_local_seed_dev)]
pub(super) fn notice() -> Result<String> {
    let j = open()?;
    let mode = if short_output() {
        "关闭思考模式"
    } else {
        "服务商默认模式"
    };
    Ok(format!("\n{mode}。本地开发账本上限 {:.6} 元，已计及预留 {:.6} 元。每次先预留 {:.6} 元，未核实部分不自动退回。",
        j.cap as f64/1e6,j.spent as f64/1e6,HOLD as f64/1e6))
}

#[cfg(tano_local_seed_dev)]
pub(super) async fn send(
    config: &super::Connection,
    body: String,
    key: String,
    channel: super::Channel<Vec<u8>>,
) -> std::result::Result<u16, String> {
    config.validate(&body)?;
    let body = if short_output() {
        without_thinking(&body)?
    } else {
        body
    };
    let journal = open()?.reserve(&body)?;
    let mut reply = zeroize::Zeroizing::new(Vec::new());
    let status = super::dispatch_validated(config, body, key, |chunk| {
        reply.extend_from_slice(&chunk);
        // Non-streaming developer requests must settle before the renderer sees the reply.
        Ok(())
    })
    .await?;
    if (200..300).contains(&status) {
        journal.settle(&reply)?;
        for chunk in reply.chunks(32768) {
            channel.send(chunk.to_vec()).map_err(|_| "模型会话已关闭")?;
        }
    }
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn delegation_is_explicit_and_specific_to_the_review_process() {
        let allowed = crate::DELEGATED_REVIEW_PROFILES;
        let flag = format!("{DELEGATION}20000000");
        assert_eq!(delegated_cap(&["mail".into()], allowed), Ok(None));
        for name in ["agent", "mail"] {
            assert_eq!(
                delegated_cap(&[name.into(), flag.clone()], allowed),
                Ok(Some(20_000_000))
            );
        }
        assert!(delegated_cap(&["board".into(), flag.clone()], allowed).is_err());
        assert!(delegated_cap(&["agent".into(), flag.clone(), flag], allowed).is_err());
        assert!(delegated_cap(&["mail".into(), format!("{DELEGATION}0")], allowed).is_err());
    }
    #[test]
    fn local_short_output_preserves_the_budget_and_tool_request() {
        let mut input: serde_json::Value = serde_json::from_str(BODY).unwrap();
        input["tools"] =
            serde_json::json!([{"type":"function","function":{"name":"kernel_stage"}}]);
        let output = without_thinking(&input.to_string()).unwrap();
        let mut data: serde_json::Value = serde_json::from_str(&output).unwrap();
        assert_eq!(
            data.as_object_mut().unwrap().remove("thinking"),
            Some(serde_json::json!({"type":"disabled"}))
        );
        assert_eq!(data, input);
        assert!(without_thinking(&output).is_err());
        assert!(without_thinking(&BODY.replace("deepseek-flash", "other")).is_err());
    }
    const BODY: &str = r#"{"model":"deepseek-flash","stream":false,"max_tokens":8192,"messages":[{"content":"private message"}]}"#;
    const REPLY: &str = r#"{"model":"deepseek-flash","id":"private-response-id","usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30}}"#;
    fn setup(cap: u64, prior: u64) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("log"),
            serde_json::to_string(&Row::Open { cap, prior }).unwrap() + "\n",
        )
        .unwrap();
        let path = dir.path().join("log");
        fs::write(
            path.with_extension("head"),
            Sha256::digest(fs::read(&path).unwrap()),
        )
        .unwrap();
        dir
    }

    #[test]
    fn rejects_whole_row_rollback_policy_changes_and_locked_replacement() {
        static PIN: Prefix = Mutex::new(None);
        let d = setup(4 * HOLD, 0);
        let p = d.path().join("log");
        let h = p.with_extension("head");
        let original = fs::read(&p).unwrap();
        let held = Journal::load(&p)
            .unwrap()
            .bind(&PIN)
            .unwrap()
            .reserve(BODY)
            .unwrap();
        assert!(fs::rename(&p, p.with_extension("moved")).is_err());
        assert!(fs::rename(&h, h.with_extension("moved")).is_err());
        drop(held);
        fs::write(&p, &original).unwrap();
        assert!(Journal::load(&p).is_err());
        fs::write(&h, Sha256::digest(&original)).unwrap();
        assert!(Journal::load(&p).unwrap().bind(&PIN).is_err());
        let changed = setup(5 * HOLD, 0);
        assert!(Journal::load(&changed.path().join("log"))
            .unwrap()
            .bind(&PIN)
            .is_err());
    }

    #[test]
    fn operator_limit_change_requires_fresh_grant_and_keeps_unsettled_holds() {
        static PIN: Prefix = Mutex::new(None);
        let d = setup(10_000_000, 6_673_152);
        let p = d.path().join("log");
        drop(
            Journal::load(&p)
                .unwrap()
                .bind(&PIN)
                .unwrap()
                .reserve(BODY)
                .unwrap(),
        );
        assert!(Journal::load(&p).is_err());
        let original = fs::read_to_string(&p).unwrap();
        for (seq, previous, cap, valid) in [
            (1, 10_000_000, 10_000_000, false),
            (2, 10_000_000, 20_000_000, false),
            (1, 9_000_000, 20_000_000, false),
            (1, 10_000_000, 20_000_000, true),
        ] {
            let row = serde_json::to_string(&Row::RaiseLimit { seq, previous, cap }).unwrap();
            let updated = format!("{original}{row}\n");
            fs::write(&p, &updated).unwrap();
            fs::write(p.with_extension("head"), Sha256::digest(updated.as_bytes())).unwrap();
            assert_eq!(Journal::load(&p).is_ok(), valid);
        }
        assert!(Journal::load(&p).unwrap().bind(&PIN).is_err());
        let book = Journal::load(&p).unwrap();
        assert_eq!((book.cap, book.spent, book.seq), (20_000_000, 8_835_840, 1));
        book.reserve(BODY)
            .unwrap()
            .settle(REPLY.as_bytes())
            .unwrap();
        assert_eq!(Journal::load(&p).unwrap().spent, 8_836_020);
    }

    #[test]
    fn settlement_preserves_prior_and_never_stores_content() {
        let d = setup(10_000_000, 6_673_152);
        let p = d.path().join("log");
        Journal::load(&p)
            .unwrap()
            .reserve(BODY)
            .unwrap()
            .settle(REPLY.as_bytes())
            .unwrap();
        let j = Journal::load(&p).unwrap();
        assert_eq!(j.cap, 10_000_000);
        assert_eq!(j.spent, 6_673_332);
        assert_eq!(j.seq, 1);
        assert!(j.reserve(BODY).unwrap().settle(REPLY.as_bytes()).is_err());
        assert!(Journal::load(&p).is_err());
        let text = fs::read_to_string(&p).unwrap();
        assert!(!text.contains("private"));
        assert_eq!(text.lines().count(), 4);
    }

    #[test]
    fn cancellation_and_malformed_usage_keep_full_reservation() {
        for reply in [
            None,
            Some(""),
            Some("{}"),
            Some(&REPLY.replace("30", "31")),
            Some(&REPLY.replace("flash", "other")),
            Some(&REPLY.replace("20", "0")),
            Some(&REPLY.replace("20", "8193")),
        ] {
            let d = setup(HOLD, 0);
            let p = d.path().join("log");
            let j = Journal::load(&p).unwrap().reserve(BODY).unwrap();
            if let Some(s) = reply {
                assert!(j.settle(s.as_bytes()).is_err());
            } else {
                drop(j);
            }
            assert!(Journal::load(&p).is_err());
            assert_eq!(fs::read_to_string(&p).unwrap().lines().count(), 2);
        }
    }

    #[test]
    fn refusal_precedes_network_on_damaged_or_insufficient_journal() {
        let d = setup(HOLD - 1, 0);
        let p = d.path().join("log");
        assert!(Journal::load(&p).is_err());
        for text in ["","garbage\n","{\"event\":\"Open\",\"cap\":9999999,\"prior\":0}",
            "{\"event\":\"Open\",\"cap\":9999999,\"prior\":0}\n{\"event\":\"Reserve\",\"seq\":2,\"hold\":2162688}\n"] {
            fs::write(&p,text).unwrap();
            assert!(Journal::load(&p).is_err());
        }
        assert!(Journal::load(&d.path().join("missing")).is_err());
    }

    #[test]
    fn unsupported_requests_never_acquire_a_reservation() {
        let d = setup(HOLD, 0);
        let p = d.path().join("log");
        for body in [
            BODY.replace("false", "true"),
            BODY.replace("8192", "8193"),
            BODY.replace("flash", "pro"),
            BODY.replace("\"private message\"", "[]"),
            BODY.replace(
                "\"messages\"",
                "\"tools\":[{\"type\":\"search\"}],\"messages\"",
            ),
        ] {
            assert!(Journal::load(&p).unwrap().reserve(&body).is_err());
        }
        assert_eq!(fs::read_to_string(&p).unwrap().lines().count(), 1);
    }

    #[test]
    fn lock_survives_concurrent_open_and_process_exit_keeps_hold() {
        const KEY: &str = "TANO_TEST_SEED_METER_CHILD";
        if let Some(path) = std::env::var_os(KEY) {
            let p = Path::new(&path);
            if std::env::var_os("TANO_TEST_METER_BUSY").is_some() {
                assert!(Journal::load(p).is_err());
                return;
            }
            let _held = Journal::load(p).unwrap().reserve(BODY).unwrap();
            std::process::exit(43);
        }
        let d = setup(2 * HOLD, 0);
        let p = d.path().join("log");
        let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
        cmd.args([
            "--exact",
            &format!(
                "{}::lock_survives_concurrent_open_and_process_exit_keeps_hold",
                module_path!().split_once("::").unwrap().1
            ),
        ])
        .env(KEY, &p);
        let j = Journal::load(&p).unwrap();
        assert!(cmd
            .env("TANO_TEST_METER_BUSY", "1")
            .status()
            .unwrap()
            .success());
        drop(j);
        assert_eq!(
            cmd.env_remove("TANO_TEST_METER_BUSY")
                .status()
                .unwrap()
                .code(),
            Some(43)
        );
        let j = Journal::load(&p).unwrap();
        assert_eq!(j.spent, HOLD);
        j.reserve(BODY).unwrap().settle(REPLY.as_bytes()).unwrap();
        assert!(Journal::load(&p).is_err());
    }
}
