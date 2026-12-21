// SPDX-License-Identifier: Apache-2.0
use super::client_auth::ClientHandler;
use super::*;

// Bound only unconfirmed opens, never the number of established channels.
// Keep the sender out of detached opens so the last connection owner dropping
// also releases handshakes stalled on an unresponsive peer.
const MAX_PENDING_OPENS: usize = 8;

#[derive(Clone)]
pub(super) struct ExecConnection {
    pub(super) client: Arc<Handle<ClientHandler>>,
    pub(super) pending: Arc<tokio::sync::Semaphore>,
    pub(super) closed: watch::Sender<bool>,
}

impl ExecConnection {
    pub(super) fn connected(&self) -> Result<(), String> {
        if *self.closed.borrow() {
            return Err("SSH 连接已关闭".into());
        }
        Ok(())
    }

    pub(super) fn new(client: Handle<ClientHandler>) -> Self {
        Self {
            client: Arc::new(client),
            pending: Arc::new(tokio::sync::Semaphore::new(MAX_PENDING_OPENS)),
            closed: watch::channel(false).0,
        }
    }
}

// Dropping an exec future (including a caller timeout) must not leave the
// command channel running until the entire shared connection is retired.
pub(super) struct ExecChannel(pub(super) Option<russh::Channel<client::Msg>>);

impl ExecChannel {
    // Once SSH_MSG_CHANNEL_OPEN has gone out, cancelling russh's open future
    // loses the only receiver for the confirmation. Keep just the handshake
    // alive. No command or input is ever passed to the detached task.
    pub(super) async fn open(
        handle: &ExecConnection,
        check: Option<&SessionCheck>,
    ) -> Result<Self, NativeError> {
        let permit = handle
            .pending
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| NativeError::Message("SSH 连接已关闭".into()))?;
        let mut closed = handle.closed.subscribe();
        let client = handle.client.clone();
        let (send, receive) = tokio::sync::oneshot::channel();
        let check = check.cloned();
        tokio::spawn(async move {
            let _permit = permit;
            if send.is_closed() || *closed.borrow() {
                return;
            }
            let result = async {
                if let Some(check) = check {
                    check().map_err(NativeError::Message)?;
                }
                let channel = tokio::select! {
                    biased;
                    _ = closed.changed() => return Err(NativeError::Message("SSH 连接已关闭".into())),
                    result = client.channel_open_session() => result
                        .map_err(|e| NativeError::Message(format!("无法打开 SSH 执行通道：{e}")))?,
                };
                Ok(Self(Some(channel)))
            }
            .await;
            // A discarded receiver drops the guard and closes a late channel.
            let _ = send.send(result);
        });
        receive
            .await
            .map_err(|_| NativeError::Message("SSH 通道初始化中断".into()))?
    }
}

impl Drop for ExecChannel {
    fn drop(&mut self) {
        if let (Some(channel), Ok(runtime)) = (self.0.take(), tokio::runtime::Handle::try_current())
        {
            runtime.spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(1), channel.close()).await;
            });
        }
    }
}

pub(super) async fn leased_exec<T>(
    check: impl Fn() -> Result<(), String>,
    work: impl std::future::Future<Output = Result<T, NativeError>>,
) -> Result<T, NativeError> {
    crate::activation::while_active(check, async { Ok(work.await) })
        .await
        .map_err(NativeError::Message)?
}

pub(super) async fn exec_on_handle(
    check: Option<&SessionCheck>,
    handle: &ExecConnection,
    command: &str,
    stdin: Option<&[u8]>,
    stdout_limit: usize,
    stderr_limit: usize,
    timeout: Duration,
) -> Result<RemoteExecOutput, NativeError> {
    let active = || {
        if let Some(check) = check {
            check()?;
        }
        handle.connected()
    };
    let work = async {
        let mut guard = ExecChannel::open(handle, check).await?;
        let channel = guard.0.as_mut().unwrap();
        active().map_err(NativeError::Message)?;
        channel
            .exec(true, command)
            .await
            .map_err(|e| NativeError::Message(format!("无法执行远端命令：{e}")))?;
        if let Some(input) = stdin {
            if !input.is_empty() {
                active().map_err(NativeError::Message)?;
                channel
                    .data(input)
                    .await
                    .map_err(|e| NativeError::Message(format!("无法发送远端命令输入：{e}")))?;
            }
            channel
                .eof()
                .await
                .map_err(|e| NativeError::Message(format!("无法结束远端命令输入：{e}")))?;
        }
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        let mut exit_code: i32 = -1;
        while let Some(msg) = channel.wait().await {
            match msg {
                ChannelMsg::Data { data } => {
                    if stdout.len() + data.len() > stdout_limit {
                        return Err(NativeError::SizeLimit("远端命令输出超过大小限制"));
                    }
                    stdout.extend_from_slice(&data);
                }
                ChannelMsg::ExtendedData { data, ext } if ext == 1 => {
                    if stderr.len() + data.len() <= stderr_limit {
                        stderr.extend_from_slice(&data);
                    }
                }
                ChannelMsg::ExitStatus { exit_status } => {
                    exit_code = exit_status as i32;
                }
                ChannelMsg::Eof | ChannelMsg::Close => {}
                _ => {}
            }
        }
        guard.0.take();
        Ok(RemoteExecOutput {
            exit_code,
            stdout,
            stderr,
        })
    };
    let checked = leased_exec(active, work);
    tokio::time::timeout(timeout, checked)
        .await
        .map_err(|_| NativeError::Message("远端 SSH 命令执行超时".into()))?
}

pub(super) async fn probe_remote(
    handle: &ExecConnection,
) -> (RemoteServerCapabilities, Option<String>, Option<String>) {
    let script = concat!(
        "sh -c '",
        "printf \"OS:%s\\n\" \"$(uname -sm 2>/dev/null || true)\"; ",
        "printf \"HOME:%s\\n\" \"${HOME:-}\"; ",
        "command -v python3 >/dev/null 2>&1 && printf \"PY3:1\\n\" || printf \"PY3:0\\n\"; ",
        "if command -v sha256sum >/dev/null 2>&1; then printf \"SHA:sha256sum\\n\"; ",
        "elif command -v shasum >/dev/null 2>&1; then printf \"SHA:shasum\\n\"; ",
        "else printf \"SHA:none\\n\"; fi; ",
        "command -v git >/dev/null 2>&1 && printf \"GIT:1\\n\" || printf \"GIT:0\\n\"; ",
        "if command -v node >/dev/null 2>&1; then printf \"NODE:%s\\n\" \"$(node -v 2>/dev/null || true)\"; else printf \"NODE:\\n\"; fi; ",
        "(command -v inotifywait >/dev/null 2>&1 || command -v fswatch >/dev/null 2>&1) && printf \"WATCH:1\\n\" || printf \"WATCH:0\\n\"; ",
        "command -v codex >/dev/null 2>&1 && printf \"CODEX:1\\n\" || printf \"CODEX:0\\n\"; ",
        "command -v claude >/dev/null 2>&1 && printf \"CLAUDE:1\\n\" || printf \"CLAUDE:0\\n\"",
        "'"
    );
    let Ok(out) = exec_on_handle(
        None,
        handle,
        script,
        None,
        16 * 1024,
        8 * 1024,
        Duration::from_secs(8),
    )
    .await
    else {
        return (RemoteServerCapabilities::default(), None, None);
    };
    if out.exit_code != 0 {
        return (RemoteServerCapabilities::default(), None, None);
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut caps = RemoteServerCapabilities {
        shell: true,
        ..Default::default()
    };
    let mut home = None;
    let mut sha_tool = None;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("OS:") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                caps.platform = Some(trimmed.to_owned());
            }
        } else if let Some(v) = line.strip_prefix("HOME:") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                home = Some(trimmed.to_owned());
            }
        } else if let Some(v) = line.strip_prefix("PY3:") {
            caps.fast_scan = v.trim() == "1";
        } else if let Some(v) = line.strip_prefix("SHA:") {
            let trimmed = v.trim();
            if trimmed != "none" && !trimmed.is_empty() {
                sha_tool = Some(trimmed.to_owned());
            }
        } else if let Some(v) = line.strip_prefix("GIT:") {
            caps.git = v.trim() == "1";
        } else if let Some(v) = line.strip_prefix("NODE:") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                caps.node = true;
                caps.node_version = Some(trimmed.to_owned());
            }
        } else if let Some(v) = line.strip_prefix("WATCH:") {
            caps.inotify = v.trim() == "1";
        } else if let Some(v) = line.strip_prefix("CODEX:") {
            caps.codex_cli = v.trim() == "1";
        } else if let Some(v) = line.strip_prefix("CLAUDE:") {
            caps.claude_cli = v.trim() == "1";
        }
    }
    (caps, home, sha_tool)
}
