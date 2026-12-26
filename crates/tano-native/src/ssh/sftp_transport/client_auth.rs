// SPDX-License-Identifier: Apache-2.0
use super::*;

pub(super) struct ClientHandler {
    app_data: PathBuf,
    host_id: String,
    host_label: String,
    hostname: String,
    port: u16,
    prompter: Arc<dyn SshChallengePrompter>,
    reject_reason: Arc<Mutex<Option<String>>>,
}

impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let pubkey = server_public_key.public_key();
        match known_hosts::verify_host_key(&self.app_data, &self.hostname, self.port, &pubkey) {
            Ok(HostKeyCheck::Trusted) => Ok(true),
            Ok(HostKeyCheck::Unknown {
                algorithm,
                fingerprint,
            }) => {
                let event = SshHostKeyPromptEvent {
                    challenge_id: String::new(),
                    host_id: self.host_id.clone(),
                    host_label: self.host_label.clone(),
                    hostname: self.hostname.clone(),
                    port: self.port,
                    algorithm,
                    fingerprint: fingerprint.clone(),
                    mismatch: false,
                    previous_fingerprint: None,
                };
                match self.prompter.prompt_host_key(event).await {
                    Ok(true) => {
                        if let Err(err) = known_hosts::trust_host_key(
                            &self.app_data,
                            &self.hostname,
                            self.port,
                            &pubkey,
                        ) {
                            *self.reject_reason.lock().unwrap() = Some(err);
                            return Ok(false);
                        }
                        Ok(true)
                    }
                    Ok(false) => {
                        *self.reject_reason.lock().unwrap() =
                            Some("已拒绝未知主机指纹，连接已中止".into());
                        Ok(false)
                    }
                    Err(err) => {
                        *self.reject_reason.lock().unwrap() = Some(err);
                        Ok(false)
                    }
                }
            }
            Ok(HostKeyCheck::Mismatch {
                algorithm,
                fingerprint,
                previous_fingerprint,
                source,
            }) => {
                let event = SshHostKeyPromptEvent {
                    challenge_id: String::new(),
                    host_id: self.host_id.clone(),
                    host_label: self.host_label.clone(),
                    hostname: self.hostname.clone(),
                    port: self.port,
                    algorithm,
                    fingerprint: fingerprint.clone(),
                    mismatch: true,
                    previous_fingerprint: previous_fingerprint.clone(),
                };
                // Notify the UI about the mismatch, but ALWAYS hard-reject to prevent MITM.
                let _ = self.prompter.prompt_host_key(event).await;
                let source_label = if source == "openssh" {
                    "~/.ssh/known_hosts"
                } else {
                    "Tano 已知主机记录"
                };
                *self.reject_reason.lock().unwrap() = Some(format!(
                    "安全警告：服务器 {}:{} 的主机指纹已发生变化（{}）！当前指纹：{}。已阻止连接，如确认服务器已重装，请先在 SSH 设置中移除旧指纹。",
                    self.hostname, self.port, source_label, fingerprint
                ));
                Ok(false)
            }
            Err(err) => {
                *self.reject_reason.lock().unwrap() = Some(err);
                Ok(false)
            }
        }
    }
}

struct ProxyChildStream {
    stdout: ChildStdout,
    stdin: ChildStdin,
    _child: Child,
}

impl AsyncRead for ProxyChildStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdout).poll_read(cx, buf)
    }
}

impl AsyncWrite for ProxyChildStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stdin).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stdin).poll_shutdown(cx)
    }
}

fn expand_proxy_command(template: &str, target: &ResolvedSshTarget) -> Result<String, String> {
    if target
        .host
        .chars()
        .any(|c| c.is_whitespace() || "`$;|&<>()\"'\\".contains(c))
        || target
            .username
            .chars()
            .any(|c| c.is_whitespace() || "`$;|&<>()\"'\\".contains(c))
    {
        return Err("主机名或用户名包含 ProxyCommand 不允许的字符".into());
    }
    let mut out = String::with_capacity(template.len() + 32);
    let mut chars = template.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '%' {
            match chars.next() {
                Some('h') => out.push_str(&target.host),
                Some('p') => out.push_str(&target.port.to_string()),
                Some('r') => out.push_str(&target.username),
                Some('%') => out.push('%'),
                Some(other) => {
                    out.push('%');
                    out.push(other);
                }
                None => out.push('%'),
            }
        } else {
            out.push(ch);
        }
    }
    Ok(out)
}

fn spawn_proxy_command(command: &str) -> Result<ProxyChildStream, String> {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", command]);
        c.creation_flags(0x08000000);
        c
    };
    #[cfg(unix)]
    let mut cmd = {
        let mut c = Command::new("/bin/sh");
        c.args(["-c", command]);
        c
    };
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动 ProxyCommand：{e}"))?;
    let stdout = child.stdout.take().ok_or("ProxyCommand stdout 不可用")?;
    let stdin = child.stdin.take().ok_or("ProxyCommand stdin 不可用")?;
    Ok(ProxyChildStream {
        stdout,
        stdin,
        _child: child,
    })
}

pub(super) fn connect_target_boxed(
    target: ResolvedSshTarget,
    options: ConnectOptions,
    depth: usize,
) -> Pin<
    Box<
        dyn std::future::Future<
                Output = Result<(Handle<ClientHandler>, Vec<Handle<ClientHandler>>), String>,
            > + Send,
    >,
> {
    Box::pin(connect_target(target, options, depth))
}

async fn connect_target(
    target: ResolvedSshTarget,
    options: ConnectOptions,
    depth: usize,
) -> Result<(Handle<ClientHandler>, Vec<Handle<ClientHandler>>), String> {
    if depth > MAX_JUMP_DEPTH {
        return Err("SSH ProxyJump 跳板层级超过 4 层限制，请检查是否存在循环配置".into());
    }
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(target.keepalive_secs.max(5))),
        keepalive_max: 3,
        inactivity_timeout: None,
        nodelay: true,
        ..Default::default()
    });
    let reject_reason = Arc::new(Mutex::new(None::<String>));
    let handler = ClientHandler {
        app_data: options.app_data.clone(),
        host_id: target.host_id.clone(),
        host_label: target.label.clone(),
        hostname: target.host.clone(),
        port: target.port,
        prompter: options.prompter.clone(),
        reject_reason: reject_reason.clone(),
    };
    let timeout = Duration::from_secs(target.connect_timeout_secs.clamp(5, 60));

    let mut jump_handles = Vec::new();
    let connect_result = if !target.proxy_jump.is_empty() {
        let mut hops = target.proxy_jump.clone();
        let last_hop = hops.pop().unwrap();
        let mut jump_target = resolve_jump_hop(&options.app_data, &last_hop)?;
        jump_target.proxy_jump = hops;
        let (jump_handle, mut nested) =
            connect_target_boxed(jump_target, options.clone(), depth + 1).await?;
        let tunnel = tokio::time::timeout(
            timeout,
            jump_handle.channel_open_direct_tcpip(
                target.host.clone(),
                u32::from(target.port),
                "127.0.0.1",
                0,
            ),
        )
        .await
        .map_err(|_| format!("通过跳板机连接 {}:{} 超时", target.host, target.port))?
        .map_err(|e| format!("无法建立跳板机隧道：{e}"))?;
        let handle = tokio::time::timeout(
            timeout,
            client::connect_stream(config, tunnel.into_stream(), handler),
        )
        .await
        .map_err(|_| format!("SSH 握手超时（{}:{}）", target.host, target.port))?;
        nested.push(jump_handle);
        jump_handles = nested;
        handle
    } else if let Some(proxy_cmd) = target.proxy_command.as_deref() {
        let expanded = expand_proxy_command(proxy_cmd, &target)?;
        let stream = spawn_proxy_command(&expanded)?;
        tokio::time::timeout(timeout, client::connect_stream(config, stream, handler))
            .await
            .map_err(|_| format!("通过 ProxyCommand 建立 SSH 握手超时（{}）", target.host))?
    } else {
        let addr = format!("{}:{}", target.host, target.port);
        let tcp = tokio::time::timeout(timeout, TcpStream::connect(&addr))
            .await
            .map_err(|_| format!("连接服务器 {addr} 超时，请检查网络、防火墙和端口"))?
            .map_err(|e| format!("无法连接到 {addr}：{e}"))?;
        let _ = tcp.set_nodelay(true);
        tokio::time::timeout(timeout, client::connect_stream(config, tcp, handler))
            .await
            .map_err(|_| format!("SSH 握手超时（{addr}）"))?
    };

    let mut handle = match connect_result {
        Ok(h) => h,
        Err(err) => {
            if let Some(reason) = reject_reason.lock().unwrap().take() {
                return Err(reason);
            }
            return Err(format!("SSH 握手失败：{err}"));
        }
    };

    authenticate_session(&mut handle, &target, &options).await?;
    Ok((handle, jump_handles))
}

async fn authenticate_session(
    handle: &mut Handle<ClientHandler>,
    target: &ResolvedSshTarget,
    options: &ConnectOptions,
) -> Result<(), String> {
    let best_rsa_hash = handle
        .best_supported_rsa_hash()
        .await
        .ok()
        .flatten()
        .flatten();
    let mut secrets = match &options.secrets_override {
        Some(override_secrets) => override_secrets.clone(),
        None if options.use_keyring => {
            credentials::read_secrets(&target.host_id).unwrap_or_default()
        }
        None => SshSecrets::default(),
    };

    // 1. OS SSH Agent (Auto / Agent)
    if options.use_os_agent
        && !target.identities_only
        && matches!(
            target.auth_method,
            SshAuthMethod::Auto | SshAuthMethod::Agent
        )
        && agent::try_authenticate_with_agent(handle, &target.username, best_rsa_hash).await
    {
        return Ok(());
    }

    // 2. IdentityFile / default private keys (Auto / Key)
    if matches!(target.auth_method, SshAuthMethod::Auto | SshAuthMethod::Key) {
        let mut candidates = target.identity_files.clone();
        if !target.identities_only {
            for default_key in default_identity_files() {
                if !candidates.contains(&default_key) {
                    candidates.push(default_key);
                }
            }
        }
        for path in candidates {
            if !path.is_file() {
                continue;
            }
            let key = match load_secret_key(&path, None) {
                Ok(key) => Some(key),
                Err(KeyError::KeyIsEncrypted) => {
                    if let Some(pass) = secrets.passphrase.as_deref() {
                        load_secret_key(&path, Some(pass)).ok()
                    } else {
                        None
                    }
                    .or({
                        // Will prompt interactively below if not already unlocked
                        None
                    })
                }
                Err(_) => None,
            };
            let key = if let Some(key) = key {
                Some(key)
            } else if matches!(load_secret_key(&path, None), Err(KeyError::KeyIsEncrypted)) {
                let prompt_res = options
                    .prompter
                    .prompt_auth(SshAuthPromptEvent {
                        challenge_id: String::new(),
                        host_id: target.host_id.clone(),
                        host_label: target.label.clone(),
                        kind: "passphrase".into(),
                        instruction: Some(format!(
                            "请输入私钥 {} 的解锁口令",
                            path.file_name().unwrap_or_default().to_string_lossy()
                        )),
                        prompts: vec![SshAuthPromptItem {
                            prompt: "私钥口令".into(),
                            echo: false,
                        }],
                        allow_save: options.use_keyring,
                    })
                    .await?;
                if let Some((values, save)) = prompt_res {
                    let pass = values.first().map(String::as_str).unwrap_or("");
                    match load_secret_key(&path, Some(pass)) {
                        Ok(k) => {
                            if save && options.use_keyring {
                                secrets.passphrase = Some(pass.to_owned());
                                let _ = credentials::save_secrets(&target.host_id, &secrets);
                            }
                            Some(k)
                        }
                        Err(_) => {
                            if target.auth_method == SshAuthMethod::Key {
                                return Err("私钥口令不正确".into());
                            }
                            None
                        }
                    }
                } else {
                    if target.auth_method == SshAuthMethod::Key {
                        return Err("已取消 SSH 认证".into());
                    }
                    None
                }
            } else {
                None
            };

            if let Some(key) = key {
                let rsa_hash = match key.algorithm() {
                    Algorithm::Rsa { .. } => best_rsa_hash.or(Some(HashAlg::Sha256)),
                    _ => None,
                };
                if let Ok(AuthResult::Success) = handle
                    .authenticate_publickey(
                        &target.username,
                        PrivateKeyWithHashAlg::new(Arc::new(key), rsa_hash),
                    )
                    .await
                {
                    return Ok(());
                }
            }
        }
    }

    // 3. Saved password (Auto / Password)
    if matches!(
        target.auth_method,
        SshAuthMethod::Auto | SshAuthMethod::Password
    ) {
        if let Some(password) = secrets.password.as_deref() {
            if let Ok(AuthResult::Success) = handle
                .authenticate_password(&target.username, password)
                .await
            {
                return Ok(());
            }
            if try_keyboard_interactive_with_secret(handle, &target.username, password).await {
                return Ok(());
            }
        }
    }

    // 4. Interactive keyboard-interactive (2FA/PAM) and/or Password prompt
    if matches!(
        target.auth_method,
        SshAuthMethod::Auto | SshAuthMethod::Password
    ) {
        // First probe keyboard-interactive (supports 2FA / OTP / PAM prompts natively).
        if let Ok(kb_result) =
            try_keyboard_interactive_prompt(handle, target, options.prompter.as_ref()).await
        {
            if kb_result {
                return Ok(());
            }
        }

        // Fallback to standard password prompt (up to 2 attempts).
        for _ in 0..2 {
            let Some((values, save)) = options
                .prompter
                .prompt_auth(SshAuthPromptEvent {
                    challenge_id: String::new(),
                    host_id: target.host_id.clone(),
                    host_label: target.label.clone(),
                    kind: "password".into(),
                    instruction: Some(format!(
                        "请输入 {}@{} 的登录密码",
                        target.username, target.host
                    )),
                    prompts: vec![SshAuthPromptItem {
                        prompt: "密码".into(),
                        echo: false,
                    }],
                    allow_save: options.use_keyring,
                })
                .await?
            else {
                return Err("已取消 SSH 认证".into());
            };
            let password = values.first().map(String::as_str).unwrap_or("");
            let ok = matches!(
                handle
                    .authenticate_password(&target.username, password)
                    .await,
                Ok(AuthResult::Success)
            ) || try_keyboard_interactive_with_secret(handle, &target.username, password)
                .await;
            if ok {
                if save && options.use_keyring {
                    secrets.password = Some(password.to_owned());
                    let _ = credentials::save_secrets(&target.host_id, &secrets);
                }
                return Ok(());
            }
        }
    }

    Err(format!(
        "SSH 身份认证失败（{}@{}），请检查用户名、密钥或密码",
        target.username, target.host
    ))
}

async fn try_keyboard_interactive_with_secret(
    handle: &mut Handle<ClientHandler>,
    username: &str,
    secret: &str,
) -> bool {
    let Ok(mut state) = handle
        .authenticate_keyboard_interactive_start(username, None)
        .await
    else {
        return false;
    };
    for _ in 0..3 {
        match state {
            KeyboardInteractiveAuthResponse::Success => return true,
            KeyboardInteractiveAuthResponse::Failure { .. } => return false,
            KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                if prompts.len() > 1 {
                    return false;
                }
                let responses = if prompts.is_empty() {
                    Vec::new()
                } else {
                    vec![secret.to_owned()]
                };
                match handle
                    .authenticate_keyboard_interactive_respond(responses)
                    .await
                {
                    Ok(next) => state = next,
                    Err(_) => return false,
                }
            }
        }
    }
    false
}

async fn try_keyboard_interactive_prompt(
    handle: &mut Handle<ClientHandler>,
    target: &ResolvedSshTarget,
    prompter: &dyn SshChallengePrompter,
) -> Result<bool, String> {
    let Ok(mut state) = handle
        .authenticate_keyboard_interactive_start(&target.username, None)
        .await
    else {
        return Ok(false);
    };
    for _ in 0..4 {
        match state {
            KeyboardInteractiveAuthResponse::Success => return Ok(true),
            KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
            KeyboardInteractiveAuthResponse::InfoRequest {
                instructions,
                prompts,
                ..
            } => {
                if prompts.is_empty() {
                    state = handle
                        .authenticate_keyboard_interactive_respond(Vec::new())
                        .await
                        .map_err(|e| format!("SSH 交互认证失败：{e}"))?;
                    continue;
                }
                let ui_prompts = prompts
                    .iter()
                    .map(|p| SshAuthPromptItem {
                        prompt: p.prompt.clone(),
                        echo: p.echo,
                    })
                    .collect();
                let Some((responses, _)) = prompter
                    .prompt_auth(SshAuthPromptEvent {
                        challenge_id: String::new(),
                        host_id: target.host_id.clone(),
                        host_label: target.label.clone(),
                        kind: "keyboard-interactive".into(),
                        instruction: (!instructions.trim().is_empty()).then_some(instructions),
                        prompts: ui_prompts,
                        allow_save: false,
                    })
                    .await?
                else {
                    return Err("已取消 SSH 认证".into());
                };
                state = handle
                    .authenticate_keyboard_interactive_respond(responses)
                    .await
                    .map_err(|e| format!("SSH 交互认证失败：{e}"))?;
            }
        }
    }
    Ok(false)
}
