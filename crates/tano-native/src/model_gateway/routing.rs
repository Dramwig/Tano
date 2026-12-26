// SPDX-License-Identifier: Apache-2.0
use crate::models::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GatewayConfig {
    pub port: u16,
    pub connections: Vec<Upstream>,
    pub routes: Vec<Route>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Upstream {
    #[serde(default)]
    pub protocol: Protocol,
    pub id: String,
    pub base_url: String,
    pub model: String,
    pub provider: String,
    pub pool: String,
    pub context: u64,
    pub tools: bool,
    pub paid: bool,
    /// Explicit user-approved upper bound. Not an inference about provider quota.
    pub budget: u64,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Protocol {
    #[default]
    Chat,
    Responses,
    Messages,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub id: String,
    pub priority: u16,
    pub weight: u16,
}
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Strategy {
    Ordered,
    RoundRobin,
    Weighted,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Route {
    pub alias: String,
    pub strategy: Strategy,
    pub targets: Vec<Target>,
    /// Additional input billed by the upstream but absent from the client
    /// body. Reserve the same amount on every attempt for this alias.
    #[serde(default)]
    pub extra_input_tokens: u64,
    #[serde(default)]
    pub allow_paid: bool,
    #[serde(default)]
    pub allow_cross_provider: bool,
}

pub(super) fn id_ok(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl Upstream {
    pub(super) fn connection(&self) -> Connection {
        Connection {
            protocol: match self.protocol {
                Protocol::Chat => "openai",
                Protocol::Responses => "responses",
                Protocol::Messages => "anthropic",
            }
            .into(),
            base_url: self.base_url.clone(),
            model: self.model.clone(),
        }
    }
    pub(super) fn local(&self) -> bool {
        self.connection()
            .endpoint()
            .is_ok_and(|url| matches!(url.host_str(), Some("127.0.0.1" | "[::1]")))
    }
    pub(super) fn account(&self) -> Result<String, String> {
        Ok(format!("{}:{}", self.id, self.connection().account()?))
    }
}

impl GatewayConfig {
    pub(super) fn minimum_reservation(&self, alias: &str) -> Result<u64, &'static str> {
        self.reservation(alias, 530)
    }

    pub(super) fn reservation(&self, alias: &str, base: u64) -> Result<u64, &'static str> {
        let route = self
            .routes
            .iter()
            .find(|r| r.alias == alias)
            .ok_or("unknown_alias")?;
        base.checked_add(route.extra_input_tokens)
            .ok_or("invalid_budget")
    }

    pub(super) fn validate(&self) -> Result<(), String> {
        let mut ids = HashSet::new();
        let mut aliases = HashSet::new();
        if self.port < 1024
            || !(1..=32).contains(&self.connections.len())
            || !(1..=64).contains(&self.routes.len())
        {
            return Err("端口、连接数或路由数不符合限制".into());
        }
        for c in &self.connections {
            let url = c.connection().endpoint()?;
            if !id_ok(&c.id)
                || !id_ok(&c.provider)
                || !id_ok(&c.pool)
                || !ids.insert(&c.id)
                || !(1..=16_777_216).contains(&c.context)
                || !(1..=1_000_000_000).contains(&c.budget)
                || c.base_url.len() > 512
                || !c.base_url.bytes().all(|b| b.is_ascii_graphic())
                || url.port_or_known_default() == Some(self.port)
            {
                return Err("连接标识、预算或上游地址无效，不能转发到监听端口".into());
            }
        }
        for route in &self.routes {
            let mut distinct = HashSet::new();
            if !id_ok(&route.alias)
                || route.extra_input_tokens > 16_777_216
                || !aliases.insert(&route.alias)
                || route.targets.is_empty()
                || route.targets.iter().any(|t| {
                    !ids.contains(&t.id)
                        || !distinct.insert(&t.id)
                        || !(1..=1000).contains(&t.weight)
                })
            {
                return Err("路由目标或权重无效".into());
            }
            let mut pools = HashMap::new();
            for c in self.connections.iter().filter(|c| distinct.contains(&c.id)) {
                if pools
                    .insert(&c.provider, &c.pool)
                    .is_some_and(|before| before != &c.pool)
                {
                    return Err("同一别名不能在服务商的不同额度池之间切换".into());
                }
            }
        }
        Ok(())
    }
}

pub(super) struct Request<'a> {
    pub protocol: Protocol,
    pub client: &'a str,
    pub alias: &'a str,
    pub session: Option<&'a str>,
    pub local_only: bool,
    pub tools: bool,
    pub reservation: u64,
    pub portable: bool,
}

#[derive(Debug, Copy, Clone, PartialEq)]
pub(super) enum Failure {
    Exhausted(Option<Duration>),
    RateLimited(Duration),
    Unauthorized,
    #[cfg(test)]
    Interrupted,
    Ambiguous,
}
impl Failure {
    // The caller must classify only unambiguous pre-execution refusals as retryable.
    pub fn retry(self, attempt: usize, output: bool, tool_ran: bool, portable: bool) -> bool {
        attempt == 0
            && !output
            && !tool_ran
            && portable
            && matches!(
                self,
                Self::Exhausted(_) | Self::RateLimited(_) | Self::Unauthorized
            )
    }
}

#[derive(Clone, Copy)]
pub(super) enum Health {
    Paused(Instant),
    Exhausted,
    Revoked,
}
impl Health {
    fn ready(self, now: Instant) -> bool {
        matches!(self, Self::Paused(t) if t<=now)
    }
}
#[derive(Default)]
pub(super) struct Router {
    /// One bounded, non-identifying decision per configured alias. No client or session ids.
    pub last_match: HashMap<String, (String, &'static str)>,
    pub health: HashMap<String, Health>,
    pub reserved: HashMap<String, u64>,
    pub calls: HashMap<String, u64>,
    pub usage: HashMap<String, (u64, u64)>,
    credits: HashMap<(String, String), i64>,
    affinity: HashMap<(String, String, String), String>,
}
impl Router {
    pub fn forget_client(&mut self, id: &str) {
        self.affinity.retain(|(owner, _, _), _| owner != id);
    }
    pub fn fail(&mut self, id: &str, reason: Failure, now: Instant) {
        if matches!(self.health.get(id), Some(Health::Revoked)) {
            return;
        }
        let until = match reason {
            Failure::Unauthorized => Health::Revoked,
            Failure::Exhausted(None) => Health::Exhausted,
            Failure::Exhausted(Some(d)) | Failure::RateLimited(d) => now
                .checked_add(d.max(Duration::from_secs(1)))
                .map(Health::Paused)
                .unwrap_or(Health::Exhausted),
            _ => return,
        };
        // A second in-flight request may finish later. Never shorten a hold.
        match (self.health.get(id), until) {
            (Some(Health::Exhausted), Health::Paused(_)) => return,
            (Some(Health::Paused(previous)), Health::Paused(next)) if *previous > next => return,
            _ => {}
        }
        self.health.insert(id.into(), until);
    }

    fn eligible<'a>(
        &self,
        cfg: &'a GatewayConfig,
        req: &Request,
        now: Instant,
    ) -> Result<(&'a Route, &'a Upstream, Vec<&'a Target>), &'static str> {
        let route = cfg
            .routes
            .iter()
            .find(|r| r.alias == req.alias)
            .ok_or("unknown_alias")?;
        let connection = |target: &Target| {
            cfg.connections
                .iter()
                .find(|c| c.id == target.id)
                .expect("validated")
        };
        let first = connection(
            route
                .targets
                .iter()
                .min_by_key(|t| t.priority)
                .expect("validated"),
        );
        let allowed: Vec<_> = route
            .targets
            .iter()
            .filter(|t| {
                let c = connection(t);
                let boundary = if c.provider == first.provider {
                    c.pool == first.pool
                } else {
                    route.allow_cross_provider
                        && t.priority > route.targets.iter().map(|t| t.priority).min().unwrap()
                };
                boundary
                    && c.protocol == req.protocol
                    && (!req.local_only || c.local())
                    && (!req.tools || c.tools)
                    && (!c.paid || route.allow_paid)
                    && req.reservation > 0
                    && req.reservation <= c.context
                    && req.reservation
                        <= c.budget
                            .saturating_sub(*self.reserved.get(&c.id).unwrap_or(&0))
                    && self.health.get(&c.id).is_none_or(|h| h.ready(now))
            })
            .collect();
        Ok((route, first, allowed))
    }

    /// Availability is only local eligibility for the smallest text request,
    /// never a statement about an upstream's subscription or protocol support.
    pub fn available(
        &self,
        cfg: &GatewayConfig,
        alias: &str,
        protocol: Protocol,
        local_only: bool,
    ) -> bool {
        let Ok(reservation) = cfg.minimum_reservation(alias) else {
            return false;
        };
        self.eligible(
            cfg,
            &Request {
                protocol,
                alias,
                client: "",
                session: None,
                local_only,
                tools: false,
                reservation,
                portable: true,
            },
            Instant::now(),
        )
        .is_ok_and(|(_, _, targets)| !targets.is_empty())
    }

    pub fn choose<'a>(
        &mut self,
        cfg: &'a GatewayConfig,
        req: &Request,
        now: Instant,
    ) -> Result<&'a Upstream, &'static str> {
        let (route, first, mut allowed) = self.eligible(cfg, req, now)?;
        let connection = |t: &Target| {
            cfg.connections
                .iter()
                .find(|c| c.id == t.id)
                .expect("validated")
        };
        let key = req
            .session
            .map(|s| (req.client.to_owned(), req.alias.to_owned(), s.to_owned()));
        let previous = key.as_ref().and_then(|k| self.affinity.get(k));
        let sticky = previous.and_then(|id| allowed.iter().copied().find(|t| &t.id == id));
        if !req.portable && sticky.is_none() {
            return Err("session_not_migratable");
        }
        // Picking a target updates shared round-robin credits. Refuse a new
        // binding before that point so a rejected client cannot steer peers.
        if key.is_some() && previous.is_none() && self.affinity.len() >= 4096 {
            return Err("session_limit");
        }
        let target = if let Some(sticky) = sticky {
            sticky
        } else {
            let highest = allowed
                .iter()
                .map(|t| t.priority)
                .min()
                .ok_or("no_eligible_upstream")?;
            allowed.retain(|t| t.priority == highest);
            match route.strategy {
                Strategy::Ordered => allowed[0],
                Strategy::RoundRobin | Strategy::Weighted => {
                    let mut winner = allowed[0];
                    let mut best = i64::MIN;
                    let mut total = 0;
                    for t in allowed {
                        let w = if matches!(route.strategy, Strategy::Weighted) {
                            i64::from(t.weight)
                        } else {
                            1
                        };
                        let score = self
                            .credits
                            .entry((route.alias.clone(), t.id.clone()))
                            .or_default();
                        *score += w;
                        total += w;
                        if *score > best {
                            best = *score;
                            winner = t;
                        }
                    }
                    *self
                        .credits
                        .get_mut(&(route.alias.clone(), winner.id.clone()))
                        .unwrap() -= total;
                    winner
                }
            }
        };
        if let Some(key) = key {
            self.affinity.insert(key, target.id.clone());
        }
        *self.reserved.entry(target.id.clone()).or_default() += req.reservation;
        *self.calls.entry(target.id.clone()).or_default() += 1;
        // Reserve an unknown receipt before any cancellable I/O. Errors,
        // retries and dropped futures never reach the successful settlement.
        self.usage.entry(target.id.clone()).or_default().1 += 1;
        let reason = if sticky.is_some() {
            "affinity"
        } else if connection(target).provider != first.provider {
            "crossProvider"
        } else if target.priority > route.targets.iter().map(|t| t.priority).min().unwrap() {
            "fallback"
        } else {
            match route.strategy {
                Strategy::Ordered => "ordered",
                Strategy::RoundRobin => "roundRobin",
                Strategy::Weighted => "weighted",
            }
        };
        self.last_match
            .insert(route.alias.clone(), (target.id.clone(), reason));
        Ok(connection(target))
    }
}
