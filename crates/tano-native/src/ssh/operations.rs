// SPDX-License-Identifier: Apache-2.0
//! Serialize connection changes per host. A disconnect or explicit reconnect
//! supersedes queued work even if the first handshake is still asking for input.
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, Weak,
    },
};

#[derive(Default)]
pub(super) struct Operations(Mutex<HashMap<String, Weak<Lane>>>);

#[derive(Default)]
struct Lane {
    gate: tokio::sync::Mutex<()>,
    generation: AtomicU64,
}

#[derive(Clone)]
pub(super) struct Attempt {
    lane: Arc<Lane>,
    generation: u64,
}

impl Operations {
    pub fn begin(
        &self,
        host: &str,
        replace: bool,
        check: &dyn Fn() -> Result<(), String>,
    ) -> Result<Attempt, String> {
        let mut lanes = self.0.lock().map_err(|e| e.to_string())?;
        check()?;
        lanes.retain(|_, lane| lane.strong_count() > 0);
        let lane = lanes.get(host).and_then(Weak::upgrade).unwrap_or_else(|| {
            let lane = Arc::new(Lane::default());
            lanes.insert(host.to_owned(), Arc::downgrade(&lane));
            lane
        });
        if replace {
            lane.generation.fetch_add(1, Ordering::SeqCst);
        }
        Ok(Attempt {
            generation: lane.generation.load(Ordering::SeqCst),
            lane,
        })
    }
}

impl Attempt {
    pub fn check(&self) -> Result<(), String> {
        if self.lane.generation.load(Ordering::SeqCst) != self.generation {
            return Err("SSH 连接请求已被后续操作取消".into());
        }
        Ok(())
    }

    pub async fn enter(&self) -> Result<tokio::sync::MutexGuard<'_, ()>, String> {
        let guard = self.lane.gate.lock().await;
        self.check()?;
        Ok(guard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn disconnect_cancels_running_and_queued_handshakes_without_affecting_other_hosts() {
        let ops = Operations::default();
        let ok = || Ok(());
        let first = ops.begin("a", false, &ok).unwrap();
        let guard = first.enter().await.unwrap();
        let queued = ops.begin("a", false, &ok).unwrap();
        let other = ops.begin("b", false, &ok).unwrap();
        assert!(ops.begin("a", true, &|| Err("retired".into())).is_err());
        first.check().unwrap();
        let next = ops.begin("a", true, &ok).unwrap();
        assert!(first.check().is_err());
        assert!(queued.check().is_err());
        other.check().unwrap();
        drop(guard);
        assert!(queued.enter().await.is_err());
        let _guard = next.enter().await.unwrap();
        let replacement = ops.begin("a", true, &ok).unwrap();
        assert!(next.check().is_err());
        replacement.check().unwrap();
    }
}
