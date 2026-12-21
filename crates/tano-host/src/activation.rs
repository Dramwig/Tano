// SPDX-License-Identifier: Apache-2.0
//! Native-only authority for scoped, revocable access to linked command groups.
//! Host products decide which activations to approve. No approval is deserialized
//! from a WebView. A lease identifies exactly one incarnation of a module.
use crate::{CommandModule, HostError, HostResult};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub const ACTIVATION_HEADER: &str = "x-tano-activation";

/// Compiled into the product. Profiles may select modules, never command groups.
#[derive(Clone, Copy)]
pub struct CommandBinding {
    pub module_id: &'static str,
    pub groups: &'static [&'static str],
}

/// Constructed only after a trusted host decision, consumed by issue().
pub struct ApprovedActivation {
    pub module_id: String,
    pub scope: String,
    pub window: String,
    /// Opaque to the host. The primitive adapter must also validate the requested
    /// operation against this immutable config on every call.
    pub config: serde_json::Value,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivationLease {
    pub token: String,
    pub generation: u64,
    pub scope: String,
    pub commands: Vec<&'static str>,
    pub ttl_ms: u64,
}

struct Live {
    approval: ApprovedActivation,
    lease: ActivationLease,
    expires: Instant,
    // No bearer token is shared with the consumer.
    providers: Vec<u64>,
}

#[derive(Default)]
struct Ledger {
    next_generation: u64,
    active: HashMap<String, Live>,
}

impl Ledger {
    fn valid(&self, instance: &Live, now: Instant) -> bool {
        instance.expires > now
            && instance.providers.iter().all(|&generation| {
                self.active
                    .values()
                    .any(|p| p.lease.generation == generation && p.expires > now)
            })
    }
}

pub struct Retirement {
    pub module_id: String,
    pub window: String,
    pub generation: u64,
    pub last_holder: bool,
}

#[derive(Clone)]
pub struct ActivationRegistry {
    owners: Arc<BTreeMap<&'static str, &'static str>>,
    ledger: Arc<Mutex<Ledger>>,
    ttl: Duration,
}

fn absent(id: &str) -> HostError {
    HostError::CapabilityAbsent(id.to_owned())
}

impl ActivationRegistry {
    pub(crate) fn bind(
        modules: &[CommandModule],
        bindings: &[CommandBinding],
        ttl: Duration,
    ) -> HostResult<Self> {
        if ttl < Duration::from_millis(1) || ttl > Duration::from_secs(86400) {
            return Err(HostError::Message("Invalid activation lifetime".into()));
        }
        let mut owners = BTreeMap::new();
        for binding in bindings {
            if binding.module_id.is_empty() || binding.groups.is_empty() {
                return Err(absent(binding.module_id));
            }
            for &group in binding.groups {
                let mut matches = modules.iter().filter(|m| m.id == group);
                let module = matches.next().ok_or_else(|| absent(group))?;
                if matches.next().is_some() || module.commands.is_empty() {
                    return Err(absent(group));
                }
                for &command in module.commands {
                    if !(module.matcher)(command)
                        || modules
                            .iter()
                            .filter(|m| m.commands.contains(&command))
                            .count()
                            != 1
                        || owners.insert(command, binding.module_id).is_some()
                    {
                        return Err(absent(command));
                    }
                }
            }
        }
        Ok(Self {
            owners: Arc::new(owners),
            ledger: Default::default(),
            ttl,
        })
    }

    pub fn protects(&self, command: &str) -> bool {
        self.owners.contains_key(command)
    }

    pub fn issue(&self, approval: ApprovedActivation) -> HostResult<ActivationLease> {
        self.issue_requiring(approval, &[])
    }

    /// Capture the transitive provider generations at approval. Dispatch and
    /// renewal reject expired or replaced providers before the cleanup timer.
    pub fn issue_requiring(
        &self,
        approval: ApprovedActivation,
        requires: &[&str],
    ) -> HostResult<ActivationLease> {
        let commands: Vec<_> = self
            .owners
            .iter()
            .filter_map(|(&cmd, &owner)| (owner == approval.module_id).then_some(cmd))
            .collect();
        if commands.is_empty() || approval.window.is_empty() || approval.scope.is_empty() {
            return Err(absent(&approval.module_id));
        }
        let mut ledger = self
            .ledger
            .lock()
            .map_err(|_| absent(&approval.module_id))?;
        // Even an expired instance has to be retired before its slot is reused.
        if ledger.active.values().any(|live| {
            live.approval.module_id == approval.module_id && live.approval.window == approval.window
        }) {
            return Err(absent(&approval.module_id));
        }
        let now = Instant::now();
        let mut providers = Vec::new();
        for &required in requires {
            let provider = ledger
                .active
                .values()
                .find(|p| {
                    p.approval.module_id == required
                        && p.approval.window == approval.window
                        && p.approval.scope == approval.scope
                        && ledger.valid(p, now)
                })
                .ok_or_else(|| absent(required))?;
            providers.push(provider.lease.generation);
            providers.extend_from_slice(&provider.providers);
        }
        providers.sort_unstable();
        providers.dedup();
        ledger.next_generation = ledger
            .next_generation
            .checked_add(1)
            .ok_or_else(|| absent(&approval.module_id))?;
        let lease = ActivationLease {
            token: uuid::Uuid::new_v4().to_string(),
            generation: ledger.next_generation,
            scope: approval.scope.clone(),
            commands,
            ttl_ms: self.ttl.as_millis() as u64,
        };
        ledger.active.insert(
            lease.token.clone(),
            Live {
                approval,
                lease: lease.clone(),
                expires: now + self.ttl,
                providers,
            },
        );
        Ok(lease)
    }

    /// IPC dispatch uses the actual WebView label, never a payload field.
    /// Primitive adapters additionally check scope and constrained config here.
    pub fn permits(
        &self,
        window: &str,
        token: &str,
        command: &str,
        check: impl FnOnce(&str, &serde_json::Value) -> bool,
    ) -> bool {
        let Some(owner) = self.owners.get(command) else {
            return false;
        };
        let Ok(ledger) = self.ledger.lock() else {
            return false;
        };
        ledger.active.get(token).is_some_and(|live| {
            live.approval.window == window
                && live.approval.module_id == *owner
                && ledger.valid(live, Instant::now())
                && check(&live.approval.scope, &live.approval.config)
        })
    }

    /// For a host-owned URI handler which cannot attach an IPC header.
    /// This returns only a generation, never the command invocation secret.
    pub fn window_generation(&self, window: &str, command: &str) -> Option<u64> {
        let owner = self.owners.get(command)?;
        let ledger = self.ledger.lock().ok()?;
        ledger.active.values().find_map(|live| {
            (live.approval.window == window
                && live.approval.module_id == *owner
                && ledger.valid(live, Instant::now()))
            .then_some(live.lease.generation)
        })
    }

    pub fn renew(&self, window: &str, token: &str) -> HostResult<ActivationLease> {
        let mut ledger = self.ledger.lock().map_err(|_| absent("renew"))?;
        let now = Instant::now();
        if !ledger
            .active
            .get(token)
            .is_some_and(|live| live.approval.window == window && ledger.valid(live, now))
        {
            return Err(absent("renew"));
        }
        let live = ledger
            .active
            .get_mut(token)
            .ok_or_else(|| absent("renew"))?;
        live.expires = now + self.ttl;
        Ok(live.lease.clone())
    }

    fn retire(&self, matches: impl Fn(&Live) -> bool) -> HostResult<Vec<Retirement>> {
        let mut ledger = self.ledger.lock().map_err(|_| absent("release"))?;
        let tokens: Vec<_> = ledger
            .active
            .iter()
            .filter_map(|(token, live)| matches(live).then_some(token.clone()))
            .collect();
        Ok(tokens
            .into_iter()
            .filter_map(|token| {
                let live = ledger.active.remove(&token)?;
                Some(Retirement {
                    last_holder: !ledger
                        .active
                        .values()
                        .any(|other| other.approval.module_id == live.approval.module_id),
                    module_id: live.approval.module_id,
                    window: live.approval.window,
                    generation: live.lease.generation,
                })
            })
            .collect())
    }

    pub fn release(&self, window: &str, token: &str) -> HostResult<Retirement> {
        self.retire(|live| live.approval.window == window && live.lease.token == token)?
            .pop()
            .ok_or_else(|| absent("release"))
    }
    pub fn revoke_module(&self, module_id: &str) -> HostResult<Vec<Retirement>> {
        self.retire(|live| live.approval.module_id == module_id)
    }
    pub fn revoke_window(&self, window: &str) -> HostResult<Vec<Retirement>> {
        self.retire(|live| live.approval.window == window)
    }
    pub fn expire(&self) -> HostResult<Vec<Retirement>> {
        let now = Instant::now();
        self.retire(|live| live.expires <= now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const BINDING: CommandBinding = CommandBinding {
        module_id: "owner",
        groups: &["group"],
    };
    fn group() -> CommandModule {
        CommandModule {
            id: "group",
            commands: &["read"],
            capabilities: &[],
            matcher: |cmd| cmd == "read",
            handler: |_| false,
        }
    }
    fn approval(window: &str) -> ApprovedActivation {
        ApprovedActivation {
            module_id: "owner".into(),
            window: window.into(),
            scope: "profile:one".into(),
            config: serde_json::json!({"limit": 3}),
        }
    }
    fn registry() -> ActivationRegistry {
        ActivationRegistry::bind(&[group()], &[BINDING], Duration::from_secs(60)).unwrap()
    }
    #[test]
    fn rejects_unlinked_ambiguous_or_unapproved_groups() {
        let ttl = Duration::from_secs(60);
        assert!(ActivationRegistry::bind(&[], &[BINDING], ttl).is_err());
        let mut unmatched = group();
        unmatched.matcher = |_| false;
        assert!(ActivationRegistry::bind(&[unmatched], &[BINDING], ttl).is_err());
        assert!(ActivationRegistry::bind(&[group(), group()], &[BINDING], ttl).is_err());
        assert!(ActivationRegistry::bind(&[group()], &[BINDING, BINDING], ttl).is_err());
        let mut bad = approval("main");
        bad.module_id = "other".into();
        assert!(registry().issue(bad).is_err());
    }
    #[test]
    fn binds_window_scope_config_generation_and_expiry() {
        let r = registry();
        let old = r.issue(approval("main")).unwrap();
        assert!(r.issue(approval("main")).is_err());
        assert!(r.permits("main", &old.token, "read", |scope, cfg| scope
            == "profile:one"
            && cfg["limit"] == 3));
        assert!(!r.permits("main", &old.token, "read", |_, cfg| cfg["limit"] == 4));
        assert!(!r.permits("main", &old.token, "read", |scope, _| scope
            == "profile:two"));
        assert!(!r.permits("other", &old.token, "read", |_, _| true));
        assert!(!r.permits("main", &old.token, "write", |_, _| true));
        assert!(r.release("other", &old.token).is_err());
        assert!(r.renew("other", &old.token).is_err());
        assert_eq!(
            r.renew("main", &old.token).unwrap().generation,
            old.generation
        );
        assert!(r.release("main", &old.token).unwrap().last_holder);
        let new = r.issue(approval("main")).unwrap();
        assert!(new.generation > old.generation);
        assert!(!r.permits("main", &old.token, "read", |_, _| true));
        assert!(r.release("main", &old.token).is_err());
        r.ledger
            .lock()
            .unwrap()
            .active
            .get_mut(&new.token)
            .unwrap()
            .expires = Instant::now();
        assert!(!r.permits("main", &new.token, "read", |_, _| true));
        assert!(r.renew("main", &new.token).is_err());
        assert_eq!(r.expire().unwrap().len(), 1);
        assert!(r.expire().unwrap().is_empty());
    }
    #[test]
    fn expired_or_replaced_provider_invalidates_consumer_before_reaping() {
        let child = CommandModule {
            id: "other",
            commands: &["compute"],
            matcher: |cmd| cmd == "compute",
            ..group()
        };
        let r = ActivationRegistry::bind(
            &[group(), child],
            &[
                BINDING,
                CommandBinding {
                    module_id: "consumer",
                    groups: &["other"],
                },
            ],
            Duration::from_secs(60),
        )
        .unwrap();
        let claim = |label| {
            r.issue_requiring(
                ApprovedActivation {
                    module_id: "consumer".into(),
                    ..approval(label)
                },
                &["owner"],
            )
        };
        assert!(claim("main").is_err());
        let p = r.issue(approval("main")).unwrap();
        assert!(claim("second").is_err());
        let c = claim("main").unwrap();
        assert!(r.permits("main", &c.token, "compute", |_, _| true));
        r.ledger
            .lock()
            .unwrap()
            .active
            .get_mut(&p.token)
            .unwrap()
            .expires = Instant::now();
        assert!(!r.permits("main", &c.token, "compute", |_, _| true));
        assert!(r.renew("main", &c.token).is_err());
        assert!(r.window_generation("main", "compute").is_none());
        r.release("main", &p.token).unwrap();
        r.issue(approval("main")).unwrap();
        assert!(!r.permits("main", &c.token, "compute", |_, _| true));
        assert!(r.renew("main", &c.token).is_err());
    }
    #[test]
    fn window_loss_retains_shared_resources_until_last_holder_or_disable() {
        let r = registry();
        r.issue(approval("one")).unwrap();
        let second = r.issue(approval("two")).unwrap();
        assert!(!r.revoke_window("one").unwrap()[0].last_holder);
        assert!(r.permits("two", &second.token, "read", |_, _| true));
        r.issue(approval("three")).unwrap();
        let gone = r.revoke_module("owner").unwrap();
        assert_eq!(gone.len(), 2);
        assert_eq!(gone.iter().filter(|item| item.last_holder).count(), 1);
        assert!(!r.permits("two", &second.token, "read", |_, _| true));
    }
}
