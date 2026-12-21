// SPDX-License-Identifier: Apache-2.0
//! Only the host emits commands. Never send strings received from a module.
use crate::readonly::{Input, Permit, ReadonlyPolicy, Reply, DENIED, INVALID, QUOTA};
use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use zeroize::Zeroizing;

pub(crate) const POLICY: ReadonlyPolicy = ReadonlyPolicy {
    profile: "imap.inbox.v1",
    host: "imap.qq.com",
    port: 993,
    tls: true,
    credential_target: "Tano-ADR5-IMAP",
    env_enable: "TANO_Q7_IMAP_ENABLE",
    env_account: "TANO_Q7_IMAP_ACCOUNT",
    account_suffix: "@qq.com",
    env_local_account: "TANO_IMAP_ACCOUNT",
    env_local_secret: "TANO_IMAP_PASSWORD",
    dialog_title: "同页 · 测试收件箱只读授权",
    dialog_summary: "仅限授权测试邮箱。允许此模块读取最近 20 个邮件编号和所选一封的标志及正文？（INBOX，不能发送、删除或标记已读）",
};

pub(crate) async fn execute<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    user: &str,
    secret: &str,
    input: Input,
    quota: usize,
    permit: Permit,
) -> Result<(Reply, usize), String> {
    let mut io = Session::new(stream, quota, permit);
    io.greeting().await?;
    io.login(user, secret).await?;
    let reply = io.query(input).await?;
    Ok((reply, quota - io.remaining))
}

pub(crate) struct Session<S> {
    permit: Permit,
    io: BufReader<S>,
    pub(crate) remaining: usize,
}
fn uid(value: &str) -> Result<u32, String> {
    if value.starts_with('0') || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(INVALID.into());
    }
    value.parse::<u32>().map_err(|_| INVALID.into())
}
// A keyword inside FLAGS can itself be named UID or FLAGS. Match only
// the two requested top-level attributes, in either response order.
fn attributes(meta: &str, target: u32) -> Result<Vec<String>, String> {
    let mut rest = meta;
    let (mut identity, mut flags, mut literal) = (None, None, false);
    loop {
        if let Some(value) = rest.strip_prefix("UID ") {
            let (number, tail) = value.split_once(' ').unwrap_or((value, ""));
            if identity.replace(number).is_some() {
                return Err(INVALID.into());
            }
            rest = tail.trim_start_matches(' ');
            continue;
        } else if let Some(value) = rest.strip_prefix("FLAGS (") {
            let (list, tail) = value.split_once(')').ok_or(INVALID)?;
            if flags.replace(list).is_some() {
                return Err(INVALID.into());
            }
            rest = tail;
        } else if let Some(tail) = rest.strip_prefix('\0') {
            // Only the host can insert this literal marker. line rejects NUL.
            if literal {
                return Err(INVALID.into());
            }
            literal = true;
            rest = tail;
        } else if rest.is_empty() {
            break;
        } else {
            return Err(INVALID.into());
        }
        if !rest.is_empty() {
            rest = rest
                .strip_prefix(' ')
                .ok_or(INVALID)?
                .trim_start_matches(' ');
        }
    }
    let list = flags.ok_or(INVALID)?;
    if uid(identity.ok_or(INVALID)?)? != target {
        return Err(DENIED.into());
    }
    if list.contains(['(', ')', '\0']) {
        return Err(INVALID.into());
    }
    let mut out = Vec::new();
    for name in list.split_ascii_whitespace() {
        // Ignore unknown keywords only after checking the IMAP flag atom.
        let atom = name.strip_prefix('\\').unwrap_or(name);
        if atom.is_empty()
            || !atom.bytes().all(|b| {
                b.is_ascii_graphic()
                    && !matches!(b, b'(' | b')' | b'{' | b'%' | b'*' | b'"' | b'\\' | b']')
            })
        {
            return Err(INVALID.into());
        }
        for canonical in [
            "\\Seen",
            "\\Answered",
            "\\Flagged",
            "\\Deleted",
            "\\Draft",
            "\\Recent",
        ] {
            if name.eq_ignore_ascii_case(canonical) && !out.iter().any(|s| s == canonical) {
                out.push(canonical.to_owned())
            }
        }
    }
    Ok(out)
}
pub(crate) fn credential(value: &str) -> bool {
    crate::readonly::valid_credential(value)
}
impl<S: AsyncRead + AsyncWrite + Unpin> Session<S> {
    pub(crate) fn new(io: S, quota: usize, permit: Permit) -> Self {
        Self {
            permit,
            io: BufReader::new(io),
            remaining: quota,
        }
    }
    async fn line(&mut self) -> Result<String, String> {
        let cap = self.remaining.min(128 * 1024);
        let mut bytes = Vec::new();
        let n = (&mut self.io)
            .take(cap as u64)
            .read_until(b'\n', &mut bytes)
            .await
            .map_err(|_| INVALID)?;
        self.remaining -= n;
        if !bytes.ends_with(b"\r\n") {
            return Err(if n == cap { QUOTA } else { INVALID }.into());
        }
        bytes.truncate(n - 2);
        if bytes.iter().any(|b| b.is_ascii_control()) {
            return Err(INVALID.into());
        }
        String::from_utf8(bytes).map_err(|_| INVALID.into())
    }
    async fn write(&mut self, b: &[u8]) -> Result<(), String> {
        use std::{
            future::{poll_fn, Future},
            pin::pin,
            task::Poll,
        };
        let io = self.io.get_mut();
        let permit = &self.permit;
        let mut send = pin!(async {
            io.write_all(b).await.map_err(|_| INVALID)?;
            io.flush().await.map_err(|_| INVALID.into())
        });
        // Several commands can be ready within a single outer select poll.
        // Serialize each nonblocking dispatch with Grant::drop, never across await.
        poll_fn(|cx| {
            let revoked = permit.stop.borrow();
            if *revoked || std::time::Instant::now() >= permit.deadline {
                return Poll::Ready(Err(DENIED.into()));
            }
            send.as_mut().poll(cx)
        })
        .await
    }
    pub(crate) async fn greeting(&mut self) -> Result<(), String> {
        let line = self.line().await?;
        if !line.starts_with("* OK ") {
            return Err(INVALID.into());
        }
        Ok(())
    }
    pub(crate) async fn login(&mut self, account: &str, secret: &str) -> Result<(), String> {
        if !credential(account) || !credential(secret) {
            return Err(DENIED.into());
        }
        let cmd = Zeroizing::new(format!("A1 LOGIN \"{account}\" \"{secret}\"\r\n"));
        self.write(cmd.as_bytes()).await?;
        loop {
            let s = self.line().await?;
            if s.starts_with("A1 OK ") {
                return Ok(());
            }
            if !s.starts_with("* CAPABILITY ") && !s.starts_with("* OK ") {
                return Err(DENIED.into());
            }
        }
    }
    async fn examine(&mut self) -> Result<u32, String> {
        self.write(b"A2 EXAMINE INBOX\r\n").await?;
        let mut validity = None;
        loop {
            let s = self.line().await?;
            if s.starts_with("A2 OK [READ-ONLY]") {
                return validity.ok_or_else(|| INVALID.into());
            }
            if let Some(rest) = s.strip_prefix("* OK [UIDVALIDITY ") {
                let v = uid(rest.split_once(']').ok_or(INVALID)?.0)?;
                if validity.replace(v).is_some() {
                    return Err(INVALID.into());
                }
            } else if !s.starts_with("* ") || s.starts_with("* BYE") || s.ends_with('}') {
                return Err(INVALID.into());
            }
        }
    }
    pub(crate) async fn query(&mut self, input: Input) -> Result<Reply, String> {
        let validity = self.examine().await?;
        let mut reply = Reply {
            uid_validity: validity,
            ..Default::default()
        };
        let target = match input {
            Input::Search {} => {
                self.write(b"A3 UID SEARCH ALL\r\n").await?;
                let line = self.line().await?;
                let ids = if line == "* SEARCH" {
                    ""
                } else {
                    line.strip_prefix("* SEARCH ").ok_or(INVALID)?
                };
                let mut ids = ids
                    .split_ascii_whitespace()
                    .map(uid)
                    .collect::<Result<Vec<_>, _>>()?;
                if !ids.windows(2).all(|a| a[0] < a[1]) {
                    return Err(INVALID.into());
                }
                ids.reverse();
                ids.truncate(20);
                reply.uids = Some(ids);
                if !self.line().await?.starts_with("A3 OK ") {
                    return Err(INVALID.into());
                }
                return Ok(reply);
            }
            Input::Flags { uid, uid_validity } | Input::Peek { uid, uid_validity } => {
                if uid_validity != validity || uid == 0 {
                    return Err(DENIED.into());
                }
                uid
            }
        };
        let peek = matches!(input, Input::Peek { .. });
        let items = if peek {
            "UID FLAGS BODY.PEEK[]"
        } else {
            "UID FLAGS"
        };
        self.write(format!("A3 UID FETCH {target} ({items})\r\n").as_bytes())
            .await?;
        let line = self.line().await?;
        let (seq, data) = line
            .strip_prefix("* ")
            .and_then(|s| s.split_once(" FETCH ("))
            .ok_or(INVALID)?;
        uid(seq)?;
        let mut meta = data.to_string();
        if peek {
            let (head, raw) = data.rsplit_once("BODY[] {").ok_or(INVALID)?;
            let raw = raw.strip_suffix('}').ok_or(INVALID)?;
            if !raw.bytes().all(|b| b.is_ascii_digit()) {
                return Err(INVALID.into());
            }
            let len = raw.parse::<usize>().map_err(|_| QUOTA)?;
            if len > self.remaining {
                return Err(QUOTA.into());
            }
            self.remaining -= len;
            let mut bytes = Zeroizing::new(vec![0; len]);
            self.io.read_exact(&mut bytes).await.map_err(|_| INVALID)?;
            let tail = self.line().await?;
            meta = format!("{head}\0{tail}");
            reply.body_base64 = Some(STANDARD.encode(bytes.as_slice()));
        }
        let meta = meta.strip_suffix(')').ok_or(INVALID)?;
        reply.uid = Some(target);
        reply.flags = Some(attributes(meta, target)?);
        if !self.line().await?.starts_with("A3 OK ") {
            return Err(INVALID.into());
        }
        Ok(reply)
    }
}
