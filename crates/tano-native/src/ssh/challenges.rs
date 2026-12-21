// SPDX-License-Identifier: Apache-2.0
//! Interactive SSH host-key verification and authentication prompt bridge.
//! Decouples `SshSftpTransport` from Tauri UI events so tests can drive prompts
//! deterministically without a WebView.

use super::types::{SshAuthPromptEvent, SshChallengeResponse, SshHostKeyPromptEvent};
use async_trait::async_trait;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::Emitter;
use tokio::sync::oneshot;

const CHALLENGE_TIMEOUT: Duration = Duration::from_secs(180);

#[async_trait]
pub trait SshChallengePrompter: Send + Sync {
    async fn prompt_host_key(&self, event: SshHostKeyPromptEvent) -> Result<bool, String>;
    async fn prompt_auth(
        &self,
        event: SshAuthPromptEvent,
    ) -> Result<Option<(Vec<String>, bool)>, String>;
}

#[derive(Default)]
pub struct SshChallengeRegistry {
    pending: Mutex<HashMap<String, oneshot::Sender<SshChallengeResponse>>>,
}

impl SshChallengeRegistry {
    pub(super) async fn ask(
        &self,
        check: &(dyn Fn() -> Result<(), String> + Sync),
        send: impl FnOnce(String) -> Result<(), String>,
        timeout: &str,
    ) -> Result<SshChallengeResponse, String> {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.pending.lock().map_err(|_| "SSH 认证队列不可用")?;
            // Serialize admission with cancel_all. A delayed handshake cannot
            // register an old generation after the queue has been drained.
            check()?;
            if guard.len() >= 16 {
                return Err("待处理的 SSH 认证请求过多，请先完成或取消现有弹窗".into());
            }
            guard.insert(id.clone(), tx);
        }
        let _pending = Pending {
            registry: self,
            id: &id,
        };
        check()?;
        send(id.clone())?;
        let response = tokio::time::timeout(CHALLENGE_TIMEOUT, rx)
            .await
            .map_err(|_| timeout.to_owned())?
            .map_err(|_| "SSH 认证请求已取消")?;
        check()?;
        Ok(response)
    }

    pub fn respond(&self, response: SshChallengeResponse) -> Result<(), String> {
        let sender = {
            let mut guard = self.pending.lock().map_err(|_| "SSH 认证队列不可用")?;
            guard.remove(&response.challenge_id)
        };
        let Some(sender) = sender else {
            return Err("该 SSH 认证请求已过期或取消".into());
        };
        let _ = sender.send(response);
        Ok(())
    }

    pub fn cancel(&self, challenge_id: &str) {
        if let Ok(mut guard) = self.pending.lock() {
            guard.remove(challenge_id);
        }
    }

    pub fn cancel_all(&self) {
        if let Ok(mut guard) = self.pending.lock() {
            guard.clear();
        }
    }
}

// Cancellation of the outer operation drops its future without completing
// the await. A failed emit or cancelled task must not consume a prompt slot.
struct Pending<'a> {
    registry: &'a SshChallengeRegistry,
    id: &'a str,
}

impl Drop for Pending<'_> {
    fn drop(&mut self) {
        self.registry.cancel(self.id);
    }
}

pub struct TauriChallengePrompter {
    app: tauri::AppHandle,
    registry: Arc<SshChallengeRegistry>,
    check: Box<dyn Fn() -> Result<(), String> + Send + Sync>,
}

impl TauriChallengePrompter {
    pub fn new(
        app: tauri::AppHandle,
        registry: Arc<SshChallengeRegistry>,
        check: impl Fn() -> Result<(), String> + Send + Sync + 'static,
    ) -> Self {
        Self {
            app,
            registry,
            check: Box::new(check),
        }
    }
}

#[async_trait]
impl SshChallengePrompter for TauriChallengePrompter {
    async fn prompt_host_key(&self, mut event: SshHostKeyPromptEvent) -> Result<bool, String> {
        let resp = self
            .registry
            .ask(
                &*self.check,
                |id| {
                    event.challenge_id = id;
                    self.app
                        .emit("ssh-host-key-prompt", &event)
                        .map_err(|e| format!("无法弹出主机指纹确认窗口：{e}"))
                },
                "等待主机指纹确认超时",
            )
            .await?;
        if resp.cancelled {
            return Err("已取消连接（未信任主机指纹）".into());
        }
        Ok(resp.trust_host_key)
    }

    async fn prompt_auth(
        &self,
        mut event: SshAuthPromptEvent,
    ) -> Result<Option<(Vec<String>, bool)>, String> {
        let resp = self
            .registry
            .ask(
                &*self.check,
                |id| {
                    event.challenge_id = id;
                    self.app
                        .emit("ssh-auth-prompt", &event)
                        .map_err(|e| format!("无法弹出 SSH 认证窗口：{e}"))
                },
                "等待 SSH 认证输入超时",
            )
            .await?;
        Ok((!resp.cancelled).then_some((resp.secrets, resp.save_secret)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn failed_or_dropped_prompt_returns_capacity_and_rechecks_response() {
        let registry = SshChallengeRegistry::default();
        let ok = || Ok(());
        for _ in 0..20 {
            assert_eq!(
                registry
                    .ask(&ok, |_| Err("emit".into()), "timeout")
                    .await
                    .err()
                    .as_deref(),
                Some("emit")
            );
            let task = registry.ask(&ok, |_| Ok(()), "timeout");
            tokio::select! {
                biased;
                _ = task => panic!("response without user input"),
                _ = std::future::ready(()) => {}
            }
            assert!(registry.pending.lock().unwrap().is_empty());
        }
        let live = std::sync::atomic::AtomicBool::new(true);
        let check = || {
            live.load(std::sync::atomic::Ordering::SeqCst)
                .then_some(())
                .ok_or("retired".to_owned())
        };
        let result = registry
            .ask(
                &check,
                |challenge_id| {
                    registry.respond(SshChallengeResponse {
                        challenge_id,
                        cancelled: false,
                        trust_host_key: true,
                        secrets: vec![],
                        save_secret: false,
                    })?;
                    live.store(false, std::sync::atomic::Ordering::SeqCst);
                    Ok(())
                },
                "timeout",
            )
            .await;
        assert_eq!(result.err().as_deref(), Some("retired"));
    }

    #[tokio::test]
    async fn disconnect_drops_prompt_before_next_handshake_enters() {
        let ops = super::super::operations::Operations::default();
        let registry = SshChallengeRegistry::default();
        let current = ops.begin("test", false, &|| Ok(())).unwrap();
        let replacement = async {
            let _guard = current.enter().await?;
            let check = || current.check();
            crate::activation::while_active(check, registry.ask(&check, |_| Ok(()), "timeout"))
                .await
        };
        let disconnect = async {
            assert_eq!(registry.pending.lock().unwrap().len(), 1);
            let next = ops.begin("test", true, &|| Ok(())).unwrap();
            let _guard = next.enter().await.unwrap();
            assert!(registry.pending.lock().unwrap().is_empty());
        };
        let (answer, ()) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(biased;replacement,disconnect)
        })
        .await
        .unwrap();
        assert!(answer.is_err());
    }
}
