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

const UNAVAILABLE: &str = "net.readonly: unavailable";
const NETWORK: &str = "net.readonly: network";

fn account(policy: &ReadonlyPolicy) -> Result<String, String> {
    if std::env::var(policy.env_enable).as_deref() != Ok("1") {
        return Err(UNAVAILABLE.into());
    }
    #[cfg(tano_local_seed_dev)]
    let name = crate::models::local_dev::credential_pair(
        policy.env_local_account,
        policy.env_local_secret,
        None,
    )
    .map_err(|_| UNAVAILABLE)?;
    #[cfg(not(tano_local_seed_dev))]
    let name = std::env::var(policy.env_account).map_err(|_| UNAVAILABLE)?;
    let suffix = policy.account_suffix;
    if !valid_credential(&name)
        || !name.ends_with(suffix)
        || name.len() <= suffix.len()
        || !name[..name.len() - suffix.len()]
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(UNAVAILABLE.into());
    }
    Ok(name)
}

#[cfg(tano_local_seed_dev)]
fn password(policy: &ReadonlyPolicy, user: &str) -> Result<Zeroizing<String>, String> {
    let key = Zeroizing::new(
        crate::models::local_dev::credential_pair(
            policy.env_local_account,
            policy.env_local_secret,
            Some(user),
        )
        .map_err(|_| UNAVAILABLE)?,
    );
    if !valid_credential(&key) {
        return Err(DENIED.into());
    }
    Ok(key)
}

#[cfg(not(tano_local_seed_dev))]
fn password(policy: &ReadonlyPolicy, user: &str) -> Result<Zeroizing<String>, String> {
    let entry = keyring::Entry::new_with_target(policy.credential_target, "app.tano.q7", user)
        .map_err(|_| UNAVAILABLE)?;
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
    if !valid_credential(&key) {
        return Err(DENIED.into());
    }
    Ok(key)
}

async fn exchange(
    policy: &'static ReadonlyPolicy,
    user: String,
    input: Input,
    quota: usize,
    permit: Permit,
) -> Result<(Reply, usize), String> {
    // Resolve once and connect by IP only. No redirect, proxy or STARTTLS.
    let endpoints = lookup_host((policy.host, policy.port))
        .await
        .map_err(|_| NETWORK)?
        .take(33)
        .collect::<Vec<_>>();
    if endpoints.is_empty()
        || endpoints.len() > 32
        || endpoints
            .iter()
            .any(|a| !public(a.ip()) || a.port() != policy.port)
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
    let name = rustls::pki_types::ServerName::try_from(policy.host).map_err(|_| DENIED)?;
    let stream = TlsConnector::from(Arc::new(config))
        .connect(name, tcp)
        .await
        .map_err(|_| NETWORK)?;
    let label = user.clone();
    let secret = tauri::async_runtime::spawn_blocking(move || password(policy, &label))
        .await
        .map_err(|_| UNAVAILABLE)??;
    crate::readonly_transport_execute(stream, &user, &secret, input, quota, permit).await
}

pub(crate) struct Transport {
    policy: &'static ReadonlyPolicy,
    ledger: Mutex<Ledger>,
    account: Option<String>,
}
impl Default for Transport {
    fn default() -> Self {
        let policy = crate::readonly_transport_policy();
        Self {
            policy,
            ledger: Mutex::new(Ledger::new(policy)),
            account: account(policy).ok(),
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
    let policy = state.policy;
    let approved = webview
        .dialog()
        .message(format!(
            "{}\n账号：{user}\n目标：{}:{}，TLS\n指定 UID：{}\n模块：{}\n摘要：{}\n作用域：{}\n5 分钟内最多 32 次、每次 1 MiB、累计 4 MiB。仅限只读访问，关闭受限视图即可撤销。",
            policy.dialog_summary,
            policy.host,
            policy.port,
            binding.uid,
            binding.module_id,
            binding.digest,
            binding.scope
        ))
        .title(policy.dialog_title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "只读授权".into(),
            "拒绝".into(),
        ))
        .blocking_show();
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
    let policy = state.policy;
    let label = webview.label();
    state
        .request(label, &binding, &receipt, input, |quota, permit| {
            exchange(policy, user, input, quota, permit)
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
        send: impl FnOnce(usize, Permit) -> F,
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
        let permit = Permit {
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
#[path = "cancellation_tests.rs"]
mod cancellation_tests;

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
