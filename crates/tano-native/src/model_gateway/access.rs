// SPDX-License-Identifier: Apache-2.0
use super::routing::*;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, time::Instant};
use tokio::sync::watch;

pub(super) struct Client {
    pub alias_list: Vec<String>,
    pub remaining: u64,
    pub local_only: bool,
}
#[derive(Default)]
pub(super) struct Access {
    pub router: Router,
    pub clients: HashMap<[u8; 32], (String, Client)>,
    issued: HashMap<[u8; 32], watch::Sender<()>>,
    upstream: HashMap<String, watch::Sender<()>>,
}

impl Access {
    pub fn issue(
        &mut self,
        cfg: &GatewayConfig,
        key: &str,
        id: String,
        client: Client,
    ) -> Result<(), String> {
        if !id_ok(&id)
            || self.clients.len() >= 64
            || !(1..=1_000_000_000).contains(&client.remaining)
            || !(1..=64).contains(&client.alias_list.len())
            || client
                .alias_list
                .iter()
                .any(|a| !cfg.routes.iter().any(|r| r.alias == *a))
        {
            return Err("客户端标识、白名单或预算无效".into());
        }
        self.revoke(&id);
        let hash = Sha256::digest(key.as_bytes()).into();
        self.clients.insert(hash, (id, client));
        self.issued.insert(hash, watch::channel(()).0);
        Ok(())
    }
    pub fn revoke(&mut self, id: &str) {
        self.clients.retain(|_, (name, _)| name != id);
        self.issued
            .retain(|hash, _| self.clients.contains_key(hash));
        self.router.forget_client(id);
    }
    pub fn revoke_connection(&mut self, id: &str) {
        self.router.fail(id, Failure::Unauthorized, Instant::now());
        self.upstream.remove(id);
    }
    #[cfg(test)]
    pub(super) fn active_readers(&self, key: &str) -> usize {
        self.issued[&self.authenticate(key).unwrap()].receiver_count()
    }
    pub fn client_signal(&self, hash: &[u8; 32]) -> Result<watch::Receiver<()>, &'static str> {
        Ok(self.issued.get(hash).ok_or("unauthorized")?.subscribe())
    }
    pub fn upstream_signal(&mut self, id: &str) -> watch::Receiver<()> {
        self.upstream
            .entry(id.to_owned())
            .or_insert_with(|| watch::channel(()).0)
            .subscribe()
    }
    pub fn authenticate(&self, key: &str) -> Result<[u8; 32], &'static str> {
        let hash: [u8; 32] = Sha256::digest(key.as_bytes()).into();
        self.clients
            .contains_key(&hash)
            .then_some(hash)
            .ok_or("unauthorized")
    }
    pub fn settle(
        &mut self,
        id: &str,
        hash: &[u8; 32],
        reservation: u64,
        total: u64,
    ) -> Result<(), &'static str> {
        let (reported, unknown) = self.router.usage.get_mut(id).ok_or("unavailable")?;
        *unknown = unknown.checked_sub(1).ok_or("unavailable")?;
        *reported = reported.saturating_add(total);
        // A provider exceeded the conservative bound. Require a fresh approval
        // for both the upstream and the affected client before more requests.
        if total > reservation {
            self.router
                .fail(id, Failure::Exhausted(None), Instant::now());
            if let Some((_, client)) = self.clients.get_mut(hash) {
                client.remaining = 0;
            }
        }
        Ok(())
    }
    pub fn reserve(
        &mut self,
        cfg: &GatewayConfig,
        hash: &[u8; 32],
        mut req: Request<'_>,
    ) -> Result<Upstream, &'static str> {
        let (name, client) = self.clients.get_mut(hash).ok_or("unauthorized")?;
        if !client.alias_list.iter().any(|a| a == req.alias) {
            return Err("alias_denied");
        }
        if req.reservation > client.remaining {
            return Err("budget_exhausted");
        }
        req.local_only |= client.local_only;
        let target = self.router.choose(
            cfg,
            &Request {
                client: name,
                ..req
            },
            Instant::now(),
        )?;
        client.remaining -= req.reservation;
        Ok(target.clone())
    }
}
