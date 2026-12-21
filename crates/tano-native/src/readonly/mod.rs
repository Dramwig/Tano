// SPDX-License-Identifier: Apache-2.0
//! An opt-in host transport. Nothing can access a network until the approval
//! and budget checks below have accepted the original caller and operation.
use serde::{Deserialize, Serialize};
use std::{
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};
use tano_host::activation::{ActivationRegistry, ApprovedActivation, CommandBinding};
use tokio::sync::watch;

pub(crate) const DENIED: &str = "net.readonly: denied";
pub(crate) const QUOTA: &str = "net.readonly: quota";
pub(crate) const INVALID: &str = "net.readonly: protocol";
const MAX_BYTES: usize = 1 << 20;
const MAX_TOTAL: usize = 4 * MAX_BYTES;
const TTL: Duration = Duration::from_secs(300);
const MAX_CALLS: usize = 32;

/// Declarative host-owned policy for a bounded readonly transport profile (ADR 0005 Q7).
#[derive(Clone, Copy)]
pub(crate) struct ReadonlyPolicy {
    pub profile: &'static str,
    pub host: &'static str,
    pub port: u16,
    pub tls: bool,
    pub credential_target: &'static str,
    pub env_enable: &'static str,
    pub env_account: &'static str,
    pub account_suffix: &'static str,
    #[allow(dead_code)]
    pub env_local_account: &'static str,
    #[allow(dead_code)]
    pub env_local_secret: &'static str,
    pub dialog_title: &'static str,
    pub dialog_summary: &'static str,
}

pub(crate) struct Permit {
    pub(crate) stop: watch::Receiver<bool>,
    pub(crate) deadline: Instant,
}

pub(crate) fn valid_credential(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'\\'))
}

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Config {
    profile: String,
    host: String,
    port: u16,
    tls: bool,
}
#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    module_id: String,
    digest: String,
    scope: String,
    uid: u32,
    config: Config,
}
impl Binding {
    fn validate(&self, window: &str, policy: &ReadonlyPolicy) -> Result<(), String> {
        let id = |s: &str| {
            !s.is_empty()
                && s.len() <= 128
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))
        };
        if window != "main"
            || !id(&self.module_id)
            || !id(&self.scope)
            || self.uid == 0
            || self.digest.len() != 64
            || !self
                .digest
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
            || self.config.profile != policy.profile
            || self.config.host != policy.host
            || self.config.port != policy.port
            || self.config.tls != policy.tls
        {
            return Err(DENIED.into());
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Receipt {
    handle: String,
    generation: u64,
}
#[derive(Deserialize, Debug, Clone, Copy)]
#[serde(
    tag = "op",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Input {
    Search {},
    Flags { uid: u32, uid_validity: u32 },
    Peek { uid: u32, uid_validity: u32 },
}
impl Input {
    fn validate(&self, grant: &Grant) -> Result<(), String> {
        match self {
            Self::Search {} => Ok(()),
            Self::Flags { uid, uid_validity } | Self::Peek { uid, uid_validity }
                if *uid == grant.binding.uid
                    && *uid_validity != 0
                    && grant.selected == Some(*uid_validity) =>
            {
                Ok(())
            }
            _ => Err(DENIED.into()),
        }
    }
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reply {
    pub(crate) uid_validity: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) uids: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) uid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) flags: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) body_base64: Option<String>,
}

struct Grant {
    binding: Binding,
    receipt: Receipt,
    expires: Instant,
    remaining: usize,
    bytes: usize,
    busy: bool,
    selected: Option<u32>,
    stop: watch::Sender<bool>,
}
impl Drop for Grant {
    fn drop(&mut self) {
        self.stop.send_replace(true);
    }
}
struct Ledger {
    policy: &'static ReadonlyPolicy,
    generation: u64,
    pending: Option<Binding>,
    grant: Option<Grant>,
    authority: Option<ActivationRegistry>,
}
impl Default for Ledger {
    fn default() -> Self {
        Self::new(crate::readonly_transport_policy())
    }
}
impl Ledger {
    fn new(policy: &'static ReadonlyPolicy) -> Self {
        Self {
            policy,
            generation: 0,
            pending: None,
            grant: None,
            authority: None,
        }
    }
    fn reset(&mut self) {
        self.generation = self.generation.saturating_add(1);
        self.pending = None;
        if let Some(authority) = &self.authority {
            let _ = authority.revoke_window("main");
        }
        self.grant = None;
    }
    fn expire(&mut self, now: Instant) {
        if self.grant.as_ref().is_some_and(|g| now >= g.expires) {
            self.reset()
        }
    }
    fn approve(&mut self, window: &str, binding: &Binding, now: Instant) -> Result<u64, String> {
        binding.validate(window, self.policy)?;
        self.expire(now);
        if self.pending.is_some() || self.grant.is_some() {
            return Err(DENIED.into());
        }
        self.generation = self.generation.checked_add(1).ok_or(DENIED)?;
        self.pending = Some(binding.clone());
        Ok(self.generation)
    }
    fn issue(
        &mut self,
        generation: u64,
        binding: Binding,
        confirmed: bool,
        now: Instant,
    ) -> Result<Receipt, String> {
        if self.pending.as_ref() != Some(&binding) || generation != self.generation {
            return Err(DENIED.into());
        }
        self.pending = None;
        if !confirmed {
            return Err(DENIED.into());
        }
        // D6: the privileged provider has a sealed command group. Its consumer
        // identity and exact scope live in the immutable per-approval config.
        if self.authority.is_none() {
            let mut registry = tano_host::HostCommandRegistry::new();
            registry.register_module(desktop::commands());
            self.authority = Some(
                registry
                    .bind_activations(
                        &[CommandBinding {
                            module_id: "seed.private",
                            groups: &["native.readonly"],
                        }],
                        TTL,
                    )
                    .map_err(|_| DENIED)?,
            );
        }
        let activation = self
            .authority
            .as_ref()
            .ok_or(DENIED)?
            .issue(ApprovedActivation {
                module_id: "seed.private".into(),
                scope: binding.scope.clone(),
                window: "main".into(),
                config: serde_json::to_value(&binding).map_err(|_| DENIED)?,
            })
            .map_err(|_| DENIED)?;
        let receipt = Receipt {
            handle: activation.token,
            generation: activation.generation,
        };
        self.grant = Some(Grant {
            binding,
            receipt: receipt.clone(),
            expires: now + TTL,
            remaining: MAX_CALLS,
            bytes: 0,
            busy: false,
            selected: None,
            stop: watch::channel(false).0,
        });
        Ok(receipt)
    }
    fn get(
        &mut self,
        command: &str,
        window: &str,
        binding: &Binding,
        receipt: &Receipt,
        now: Instant,
    ) -> Result<&mut Grant, String> {
        binding.validate(window, self.policy)?;
        self.expire(now);
        let approved = serde_json::to_value(binding).map_err(|_| DENIED)?;
        if !self.authority.as_ref().is_some_and(|registry| {
            registry.permits(window, &receipt.handle, command, |scope, config| {
                scope == binding.scope && *config == approved
            })
        }) {
            return Err(DENIED.into());
        }
        self.grant
            .as_mut()
            .filter(|g| g.binding == *binding && g.receipt == *receipt)
            .ok_or_else(|| DENIED.into())
    }
    fn begin(
        &mut self,
        window: &str,
        binding: &Binding,
        receipt: &Receipt,
        input: Input,
        now: Instant,
    ) -> Result<(watch::Receiver<bool>, usize, Duration), String> {
        let g = self.get("readonly_request", window, binding, receipt, now)?;
        input.validate(g)?;
        if g.busy || g.remaining == 0 || g.bytes >= MAX_TOTAL {
            return Err(QUOTA.into());
        }
        g.busy = true;
        g.remaining -= 1;
        let quota = MAX_BYTES.min(MAX_TOTAL - g.bytes);
        // Reserve before I/O. Cancellation and malformed replies cannot refund it.
        g.bytes += quota;
        Ok((
            g.stop.subscribe(),
            quota,
            (g.expires - now).min(Duration::from_secs(20)),
        ))
    }
    fn finish(
        &mut self,
        window: &str,
        binding: &Binding,
        receipt: &Receipt,
        quota: usize,
        received: usize,
        reply: Option<&Reply>,
    ) -> Result<(), String> {
        let g = self.get("readonly_request", window, binding, receipt, Instant::now())?;
        if !g.busy {
            return Err(DENIED.into());
        }
        g.busy = false;
        if received > quota {
            return Err(QUOTA.into());
        }
        if let Some(reply) = reply {
            g.bytes -= quota - received;
            if g.selected.is_some_and(|v| v != reply.uid_validity) {
                self.reset();
                return Err(DENIED.into());
            }
            if let Some(ids) = &reply.uids {
                // Never let an absent UID become readable later in this grant,
                // even if a new mailbox reuses the same number.
                if !ids.contains(&binding.uid) {
                    self.reset();
                    return Ok(());
                }
                g.selected = Some(reply.uid_validity);
            }
        } else if g.selected.is_some() {
            // An unsuccessful FETCH may indicate a changed UIDVALIDITY.
            self.reset();
        }
        Ok(())
    }
    fn revoke(&mut self, window: &str, binding: &Binding, receipt: &Receipt) -> Result<(), String> {
        self.get("readonly_revoke", window, binding, receipt, Instant::now())?;
        self.reset();
        Ok(())
    }
}

fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(a == 0
                || a == 10
                || a == 127
                || a >= 224
                || a == 169 && b == 254
                || a == 172 && (16..=31).contains(&b)
                || a == 100 && (64..=127).contains(&b)
                || a == 192 && (b == 168 || b == 0 || b == 88 && c == 99)
                || a == 198 && (b == 18 || b == 19 || b == 51 && c == 100)
                || a == 203 && b == 0 && c == 113)
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..0x3fff).contains(&a)
                && a != 0x2002
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
        }
    }
}

pub(crate) mod desktop;
#[cfg(test)]
mod tests;
