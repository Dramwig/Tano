// SPDX-License-Identifier: Apache-2.0
//! Windows test profile. The sandbox has no influence over credential target,
//! account, destination, certificate roots, socket, or protocol bytes.
use super::*;
use std::sync::Arc;
use tauri::{State, Webview};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::net::{lookup_host, TcpStream};
use tokio_rustls::{rustls, TlsConnector};
use zeroize::Zeroizing;

const HOST: &str = "imap.qq.com";
#[cfg(not(tano_local_seed_dev))]
const TARGET: &str = "Tano-ADR5-IMAP";
const UNAVAILABLE: &str = "net.readonly: unavailable";
const NETWORK: &str = "net.readonly: network";

fn account() -> Result<String, String> {
    if std::env::var("TANO_Q7_IMAP_ENABLE").as_deref() != Ok("1") {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(tano_local_seed_dev)]
    let name = crate::models::local_dev::mail(None).map_err(|_| UNAVAILABLE)?;
    #[cfg(not(tano_local_seed_dev))]
    let name = std::env::var("TANO_Q7_IMAP_ACCOUNT").map_err(|_| UNAVAILABLE)?;
    if !imap::credential(&name)
        || !name.ends_with("@qq.com")
        || name.len() <= 7
        || !name[..name.len() - 7]
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(name)
}

#[cfg(tano_local_seed_dev)]
fn password(user: &str) -> Result<Zeroizing<String>, String> {
    let key = Zeroizing::new(crate::models::local_dev::mail(Some(user)).map_err(|_| UNAVAILABLE)?);
    if !imap::credential(&key) {
        return Err(DENIED.into());
    }
    Ok(key)
}

#[cfg(not(tano_local_seed_dev))]
fn password(user: &str) -> Result<Zeroizing<String>, String> {
    let entry =
        keyring::Entry::new_with_target(TARGET, "app.tano.q7", user).map_err(|_| UNAVAILABLE)?;
    let verify = || -> Result<(), String> {
        let meta = entry.get_attributes().map_err(|_| UNAVAILABLE)?;
        if meta.get("username").map(String::as_str) != Some(user) {
            return Err(DENIED.into());
        }
        Ok(())
    };
    verify()?;
    let key = Zeroizing::new(entry.get_password().map_err(|_| UNAVAILABLE)?);
    verify()?;
    if !imap::credential(&key) {
        return Err(DENIED.into());
    }
    Ok(key)
}

async fn exchange(
    user: String,
    input: Input,
    quota: usize,
    permit: imap::Permit,
) -> Result<(Reply, usize), String> {
    // Resolve once and connect by IP only. No redirect, proxy or STARTTLS.
    let endpoints = lookup_host((HOST, 993))
        .await
        .map_err(|_| NETWORK)?
        .take(33)
        .collect::<Vec<_>>();
    if endpoints.is_empty()
        || endpoints.len() > 32
        || endpoints.iter().any(|a| !public(a.ip()) || a.port() != 993)
    {
        return Err(DENIED.into());
    }
    let tcp = TcpStream::connect(endpoints.as_slice())
        .await
        .map_err(|_| NETWORK)?;
    let roots = rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .map_err(|_| NETWORK)?
    .with_root_certificates(roots)
    .with_no_client_auth();
    let name = rustls::pki_types::ServerName::try_from(HOST).map_err(|_| DENIED)?;
    let stream = TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
        .map_err(|_| NETWORK)?;
    let mut io = imap::Session::new(stream, quota, permit);
    io.greeting().await?;
    let label = user.clone();
    let secret = tauri::async_runtime::spawn_blocking(move || password(&label))
        .await
        .map_err(|_| UNAVAILABLE)??;
    io.login(&user, &secret).await?;
    drop(secret);
    let reply = io.query(input).await?;
    Ok((reply, quota - io.remaining))
}

pub(crate) struct Transport {
    ledger: Mutex<Ledger>,
    account: Option<String>,
}
impl Default for Transport {
    fn default() -> Self {
        Self {
            ledger: Mutex::default(),
            account: account().ok(),
        }
    }
}
impl Transport {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Ledger>, String> {
        self.ledger.lock().map_err(|_| DENIED.into())
    }
    pub(crate) fn close(&self, window: &str) {
        if window == "main" {
            if let Ok(mut g) = self.lock() {
                g.reset()
            }
        }
    }
    pub(crate) fn expire(&self) {
        if let Ok(mut g) = self.lock() {
            g.expire(Instant::now())
        }
    }
}

#[tauri::command]
fn readonly_configured(webview: Webview, state: State<'_, Transport>) -> bool {
    webview.label() == "main" && state.account.is_some()
}

#[tauri::command(async)]
fn readonly_authorize(
    webview: Webview,
    state: State<'_, Transport>,
    binding: Binding,
) -> Result<Receipt, String> {
    let user = state.account.as_deref().ok_or(UNAVAILABLE)?;
    let generation = state
        .lock()?
        .approve(webview.label(), &binding, Instant::now())?;
    let approved=webview.dialog().message(format!(
        "仅限授权测试邮箱。允许此模块读取最近 20 个邮件编号和所选一封的标志及正文？\n账号：{user}\n目标：imap.qq.com:993，TLS，INBOX\n指定 UID：{}\n模块：{}\n摘要：{}\n作用域：{}\n5 分钟内最多 32 次、每次 1 MiB、累计 4 MiB。不能发送、删除或标记已读。关闭受限视图即可撤销。",
        binding.uid,binding.module_id,binding.digest,binding.scope))
        .title("同页 · 测试收件箱只读授权")
        .buttons(MessageDialogButtons::OkCancelCustom("只读授权".into(),"拒绝".into())).blocking_show();
    let mut ledger = state.lock()?;
    let receipt = ledger.issue(generation, binding, approved, Instant::now());
    eprintln!(
        "net.readonly approval generation={generation} accepted={}",
        receipt.is_ok()
    );
    receipt
}

#[tauri::command]
fn readonly_revoke(
    webview: Webview,
    state: State<'_, Transport>,
    binding: Binding,
    receipt: Receipt,
) -> Result<(), String> {
    let mut ledger = state.lock()?;
    let result = ledger.revoke(webview.label(), &binding, &receipt);
    // Exercise the same pre-I/O gate with the retired receipt. Search has
    // no UID precondition, so only a permission denial satisfies the probe.
    #[cfg(tano_local_seed_dev)]
    if result.is_ok() {
        let retry = ledger.begin(
            webview.label(),
            &binding,
            &receipt,
            Input::Search {},
            Instant::now(),
        );
        if !matches!(retry, Err(ref reason) if reason == DENIED) {
            ledger.reset();
            return Err(DENIED.into());
        }
        eprintln!("net.readonly retired receipt denied before I/O");
    }
    eprintln!(
        "net.readonly revoke generation={} accepted={}",
        receipt.generation,
        result.is_ok()
    );
    result
}

#[tauri::command]
async fn readonly_request(
    webview: Webview,
    state: State<'_, Transport>,
    binding: Binding,
    receipt: Receipt,
    input: Input,
) -> Result<Reply, String> {
    let user = state.account.clone().ok_or(UNAVAILABLE)?;
    let label = webview.label();
    state
        .request(label, &binding, &receipt, input, |quota, permit| {
            exchange(user, input, quota, permit)
        })
        .await
}

// Once begin reserves a slot, every exit must settle that exact receipt.
// Dropping the outer future does not run the code after select!.
struct Reservation<'a> {
    host: &'a Transport,
    label: &'a str,
    binding: &'a Binding,
    receipt: &'a Receipt,
    quota: usize,
    settled: bool,
}

impl Reservation<'_> {
    fn settle(&mut self, bytes: usize, reply: Option<&Reply>) -> Result<(), String> {
        let mut ledger = self.host.lock()?;
        self.settled = true;
        ledger.finish(
            self.label,
            self.binding,
            self.receipt,
            self.quota,
            bytes,
            reply,
        )
    }
}
impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        if !self.settled {
            let _ = self.settle(self.quota, None);
        }
    }
}

impl Transport {
    async fn request<F: std::future::Future<Output = Result<(Reply, usize), String>>>(
        &self,
        label: &str,
        binding: &Binding,
        receipt: &Receipt,
        input: Input,
        send: impl FnOnce(usize, imap::Permit) -> F,
    ) -> Result<Reply, String> {
        let op = match input {
            Input::Search {} => "search",
            Input::Flags { .. } => "flags",
            Input::Peek { .. } => "peek",
        };
        let start = Instant::now();
        let (mut stop, quota, timeout) = self
            .lock()?
            .begin(label, binding, receipt, input, start)
            .inspect_err(|_| eprintln!("net.readonly {op} rejected"))?;
        let mut reservation = Reservation {
            host: self,
            label,
            binding,
            receipt,
            quota,
            settled: false,
        };
        let permit = imap::Permit {
            stop: stop.clone(),
            deadline: start + timeout,
        };
        let result = tokio::select! {
            biased;
            _=stop.changed()=>Err(DENIED.to_owned()),
            result=tokio::time::timeout_at((start+timeout).into(),send(quota, permit))=>result.unwrap_or_else(|_|Err(NETWORK.into())),
        };
        let bytes = result.as_ref().map(|(_, used)| *used).unwrap_or(quota);
        let valid = reservation.settle(bytes, result.as_ref().ok().map(|(reply, _)| reply));
        eprintln!(
            "net.readonly {op} generation={} charged={bytes} success={}",
            receipt.generation,
            valid.is_ok() && result.is_ok()
        );
        valid?;
        result.map(|(reply, _)| reply)
    }
}

#[cfg(test)]
#[path = "cancellation.rs"]
mod cancellation;

pub(crate) fn commands() -> tano_host::CommandModule {
    const COMMANDS: &[&str] = &[
        "readonly_configured",
        "readonly_authorize",
        "readonly_request",
        "readonly_revoke",
    ];
    tano_host::CommandModule {
        id: "native.readonly",
        capabilities: &["native.readonly"],
        commands: COMMANDS,
        matcher: |cmd| COMMANDS.contains(&cmd),
        handler: tauri::generate_handler![
            readonly_configured,
            readonly_authorize,
            readonly_request,
            readonly_revoke
        ],
    }
}
