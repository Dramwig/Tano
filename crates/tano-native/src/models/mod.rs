// SPDX-License-Identifier: Apache-2.0
//! Seed transport. Credentials never cross the response channel. A grant binds one
//! window, protocol, endpoint and model and cannot be reconstructed from preferences.
use reqwest::{redirect::Policy, Url};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State, Webview};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::sync::watch;
use uuid::Uuid;

const DENIED: &str = "模型授权无效、已撤销或已超限";
const MAX_BODY: usize = 8 * 1024 * 1024;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Connection {
    pub(crate) protocol: String,
    pub(crate) base_url: String,
    pub(crate) model: String,
}

impl Connection {
    pub(crate) fn endpoint(&self) -> Result<Url, String> {
        let mut url = Url::parse(&self.base_url).map_err(|_| "模型地址无效")?;
        if url.scheme() != "https"
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || self.model.is_empty()
            || self.model.len() > 256
            || !self
                .model
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-/:".contains(&c))
        {
            return Err("需要 HTTPS 模型地址及有效模型名".into());
        }
        let path = match self.protocol.as_str() {
            "openai" => "chat/completions",
            #[cfg(feature = "model-gateway")]
            "responses" => "responses",
            "anthropic" => "messages",
            _ => return Err("不支持的协议".into()),
        };
        let base = url.path().trim_end_matches('/');
        url.set_path(&format!(
            "{}/{path}",
            if base.is_empty() { "/v1" } else { base }
        ));
        Ok(url)
    }

    pub(crate) fn account(&self) -> Result<String, String> {
        let binding = format!("{}\n{}\n{}", self.protocol, self.endpoint()?, self.model);
        Ok(format!("{:x}", Sha256::digest(binding.as_bytes())))
    }

    fn validate(&self, body: &str) -> Result<(), String> {
        if body.len() > MAX_BODY {
            return Err(DENIED.into());
        }
        let request: Value = serde_json::from_str(body).map_err(|_| DENIED)?;
        let fields = request.as_object().ok_or(DENIED)?;
        if fields.keys().any(|k| {
            !matches!(
                k.as_str(),
                "model"
                    | "messages"
                    | "system"
                    | "tools"
                    | "max_tokens"
                    | "stream"
                    | "stream_options"
            )
        }) || request["model"].as_str() != Some(&self.model)
            || !matches!(request["max_tokens"].as_u64(), Some(1..=8192))
            || !request["messages"].is_array()
        {
            return Err(DENIED.into());
        }
        Ok(())
    }
}

struct Grant {
    #[cfg(any(tano_local_seed_dev, test))]
    local_key_hash: Option<[u8; 32]>,
    token: String,
    config: Connection,
    expires: Instant,
    remaining: usize,
    current: Option<(String, watch::Sender<bool>)>,
}

impl Drop for Grant {
    fn drop(&mut self) {
        if let Some((_, tx)) = self.current.take() {
            tx.send_replace(true);
        }
    }
}

#[derive(Default)]
pub(crate) struct ModelState(Mutex<HashMap<String, Grant>>);

impl ModelState {
    pub(crate) fn close(&self, window: &str) {
        if let Ok(mut grants) = self.0.lock() {
            grants.remove(window);
        }
    }
    #[cfg(any(tano_local_seed_dev, test))]
    fn bound_key(
        &self,
        label: &str,
        token: &str,
        current: Result<String, &str>,
    ) -> Result<String, String> {
        let mut grants = self.0.lock().map_err(|_| DENIED)?;
        let expected = grants
            .get(label)
            .filter(|g| g.token == token)
            .and_then(|g| g.local_key_hash)
            .ok_or(DENIED)?;
        if let Ok(key) = current {
            if <[u8; 32]>::from(Sha256::digest(key.as_bytes())) == expected {
                return Ok(key);
            }
        }
        grants.remove(label);
        Err("本地开发凭据已变化，请重新授权".into())
    }
    fn start(
        &self,
        window: &str,
        token: &str,
        request_id: &str,
        body: &str,
    ) -> Result<(Connection, watch::Receiver<bool>), String> {
        let mut grants = self.0.lock().map_err(|_| DENIED)?;
        let grant = grants.get_mut(window).ok_or(DENIED)?;
        // Only the native issuer can mint this prefix. Always compare the
        // entire opaque token, even on the local reviewer.
        let delegated = cfg!(tano_local_seed_dev) && grant.token.starts_with("review-budget:");
        if grant.token != token
            || (!delegated && (grant.expires <= Instant::now() || grant.remaining == 0))
            || grant.current.is_some()
            || Uuid::parse_str(request_id).is_err()
        {
            return Err(DENIED.into());
        }
        grant.config.validate(body)?;
        let (tx, rx) = watch::channel(false);
        grant.current = Some((request_id.into(), tx));
        if !delegated {
            grant.remaining -= 1;
        }
        Ok((grant.config.clone(), rx))
    }
    fn cancel(&self, label: &str, token: &str, request_id: Option<&str>) {
        if let Ok(mut grants) = self.0.lock() {
            let Some(grant) = grants.get_mut(label).filter(|g| g.token == token) else {
                return;
            };
            if let Some(id) = request_id {
                if grant
                    .current
                    .as_ref()
                    .is_some_and(|(current, _)| current == id)
                {
                    if let Some((_, tx)) = grant.current.take() {
                        tx.send_replace(true);
                    }
                }
            } else {
                grants.remove(label);
            }
        }
    }
}

pub(crate) const SERVICE: &str = "app.tano.seed.models";
pub(crate) mod document;
#[cfg(any(tano_local_seed_dev, all(test, windows)))]
pub(crate) mod local_dev;
#[cfg(any(tano_local_seed_dev, all(test, windows)))]
mod review_budget;

#[tauri::command(async)]
pub(crate) fn models_authorize(
    webview: Webview,
    state: State<'_, ModelState>,
    config: Connection,
    key: Option<String>,
) -> Result<String, String> {
    authorize(webview, &state, config, key, SERVICE, || Ok(()))
}
fn authorize(
    webview: Webview,
    state: &ModelState,
    config: Connection,
    key: Option<String>,
    service: &str,
    check: impl Fn() -> Result<(), String>,
) -> Result<String, String> {
    check()?;
    if webview.label() != "main" || !matches!(config.protocol.as_str(), "openai" | "anthropic") {
        return Err(DENIED.into());
    }
    let endpoint = config.endpoint()?;
    let account = config.account()?;
    #[cfg(tano_local_seed_dev)]
    let local = service == SERVICE;
    #[cfg(not(tano_local_seed_dev))]
    let local = false;
    #[cfg(tano_local_seed_dev)]
    let local_key_hash = if local {
        let k = zeroize::Zeroizing::new(local_dev::model(&config)?);
        Some(<[u8; 32]>::from(Sha256::digest(k.as_bytes())))
    } else {
        None
    };
    #[cfg(all(test, not(tano_local_seed_dev)))]
    let local_key_hash = None;
    let action = if local {
        if key.is_some() {
            return Err("请直接编辑本地开发凭据文件".into());
        }
        "使用本地开发文件 .env.local 中的凭据"
    } else if key.is_some() {
        "保存或替换系统凭据"
    } else {
        "使用系统凭据"
    };
    #[cfg(tano_local_seed_dev)]
    let budget = if local && config.model == "deepseek-flash" {
        review_budget::notice()?
    } else {
        String::new()
    };
    #[cfg(not(tano_local_seed_dev))]
    let budget = "";
    #[cfg(tano_local_seed_dev)]
    let delegated = local && review_budget::claim(&config)?;
    #[cfg(not(tano_local_seed_dev))]
    let delegated = false;
    if !delegated && !webview.dialog().message(format!("{action}并允许发送对话、工具描述和工具结果？\n{endpoint}\n模型：{}\n本次最多 12 次请求，每次最多输出 8192 Token，30 分钟内有效。可能产生费用。{budget}",config.model))
        .title("同页 · 模型授权").buttons(MessageDialogButtons::OkCancelCustom("授权".into(),"取消".into())).blocking_show() {
        return Err(DENIED.into());
    }
    let mut grants = state.0.lock().map_err(|_| DENIED)?;
    check()?;
    if local {
        #[cfg(tano_local_seed_dev)]
        {
            let k = zeroize::Zeroizing::new(local_dev::model(&config)?);
            if Some(<[u8; 32]>::from(Sha256::digest(k.as_bytes()))) != local_key_hash {
                return Err("本地开发凭据已变化，请重新授权".into());
            }
        }
    } else if let Some(key) = key {
        if key.is_empty() || key.len() > 4096 || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(DENIED.into());
        }
        crate::credentials::set_secret(service, &account, &key).map_err(|_| "系统凭据写入失败")?;
    } else if crate::credentials::get_secret(service, &account)
        .map_err(|_| DENIED)?
        .is_none()
    {
        return Err("没有匹配的系统凭据".into());
    }
    let token = if delegated {
        format!("review-budget:{}", Uuid::new_v4())
    } else {
        Uuid::new_v4().to_string()
    };
    check()?;
    grants.insert(
        webview.label().into(),
        Grant {
            #[cfg(any(tano_local_seed_dev, test))]
            local_key_hash,
            token: token.clone(),
            config,
            expires: Instant::now() + Duration::from_secs(1800),
            remaining: 12,
            current: None,
        },
    );
    Ok(token)
}

#[tauri::command(async)]
pub(crate) fn models_forget(
    webview: Webview,
    state: State<'_, ModelState>,
    config: Connection,
) -> Result<(), String> {
    #[cfg(tano_local_seed_dev)]
    {
        let _ = (webview, state, config);
        Err("请直接编辑本地开发凭据文件".into())
    }
    #[cfg(not(tano_local_seed_dev))]
    forget(webview, &state, config, SERVICE, || Ok(()))
}
fn forget(
    webview: Webview,
    state: &ModelState,
    config: Connection,
    service: &str,
    check: impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    check()?;
    if webview.label() != "main" {
        return Err(DENIED.into());
    }
    let endpoint = config.endpoint()?;
    if !webview
        .dialog()
        .message(format!(
            "删除此地址和模型保存的系统凭据？\n{endpoint}\n{}",
            config.model
        ))
        .title("同页 · 删除模型凭据")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "删除".into(),
            "取消".into(),
        ))
        .blocking_show()
    {
        return Err(DENIED.into());
    }
    let account = config.account()?;
    let mut grants = state.0.lock().map_err(|_| DENIED)?;
    check()?;
    grants.remove(webview.label());
    crate::credentials::delete_secret(service, &account).map_err(|_| "系统凭据删除失败".into())
}

#[tauri::command]
pub(crate) fn models_cancel(
    webview: Webview,
    state: State<'_, ModelState>,
    token: String,
    request_id: Option<String>,
) {
    state.cancel(webview.label(), &token, request_id.as_deref());
}

async fn send(
    #[cfg(tano_local_seed_dev)] binding: (&ModelState, &str, &str),
    service: &str,
    config: &Connection,
    body: String,
    channel: Channel<Vec<u8>>,
) -> Result<u16, String> {
    #[cfg(tano_local_seed_dev)]
    if service == SERVICE {
        let (state, label, token) = binding;
        let key = state.bound_key(label, token, local_dev::model(config))?;
        if config.model == "deepseek-flash" {
            return review_budget::send(config, body, key, channel).await;
        }
        return dispatch(config, body, key, |bytes| {
            channel.send(bytes).map_err(|_| "模型会话已关闭".into())
        })
        .await;
    }
    let key = crate::credentials::get_secret(service, &config.account()?)
        .map_err(|_| DENIED)?
        .ok_or(DENIED)?;
    dispatch(config, body, key, |bytes| {
        channel.send(bytes).map_err(|_| "模型会话已关闭".into())
    })
    .await
}

impl Connection {
    /// Shared trusted transport. A gateway request already passed the stricter
    /// HTTP edge, so only the host supplies its output limit and destination.
    pub(crate) async fn send_bound(
        &self,
        body: String,
        key: String,
        direct: bool,
    ) -> Result<reqwest::Response, String> {
        let data: Value = serde_json::from_str(&body).map_err(|_| DENIED)?;
        let responses = self.protocol == "responses";
        if body.len() > MAX_BODY
            || data["model"].as_str() != Some(self.model.as_str())
            || !matches!(
                data[if responses {
                    "max_output_tokens"
                } else {
                    "max_tokens"
                }]
                .as_u64(),
                Some(1..=8192)
            )
            || if responses {
                !direct || !(data["input"].is_string() || data["input"].is_array())
            } else {
                !data["messages"].is_array()
            }
        {
            return Err(DENIED.into());
        }
        let mut builder = reqwest::Client::builder()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(300));
        if direct {
            builder = builder.no_proxy()
        }
        let client = builder.build().map_err(|_| "无法初始化模型连接")?;
        let request = client
            .post(self.endpoint()?)
            .header("content-type", "application/json")
            .body(body);
        let request = if self.protocol != "anthropic" {
            request.bearer_auth(key)
        } else {
            request
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01")
        };
        request.send().await.map_err(|_| "模型连接失败".into())
    }
}

async fn dispatch(
    config: &Connection,
    body: String,
    key: String,
    emit: impl FnMut(Vec<u8>) -> Result<(), String>,
) -> Result<u16, String> {
    config.validate(&body)?;
    dispatch_validated(config, body, key, emit).await
}

async fn dispatch_validated(
    config: &Connection,
    body: String,
    key: String,
    mut emit: impl FnMut(Vec<u8>) -> Result<(), String>,
) -> Result<u16, String> {
    let mut response = config.send_bound(body, key, false).await?;
    let status = response.status();
    if !status.is_success() {
        return Ok(status.as_u16());
    }
    let mut bytes = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "上游响应中断")? {
        bytes += chunk.len();
        if bytes > MAX_BODY {
            return Err(DENIED.into());
        }
        if !chunk.is_empty() {
            emit(chunk.to_vec())?;
        }
    }
    Ok(status.as_u16())
}

#[tauri::command]
pub(crate) async fn models_complete(
    webview: Webview,
    state: State<'_, ModelState>,
    token: String,
    request_id: String,
    body: String,
    channel: Channel<Vec<u8>>,
) -> Result<u16, String> {
    complete(
        webview.label(),
        &state,
        token,
        request_id,
        body,
        channel,
        SERVICE,
    )
    .await
}
async fn complete(
    label: &str,
    state: &ModelState,
    token: String,
    request_id: String,
    body: String,
    channel: Channel<Vec<u8>>,
    service: &str,
) -> Result<u16, String> {
    let (config, mut cancelled) = state.start(label, &token, &request_id, &body)?;
    let pending = send(
        #[cfg(tano_local_seed_dev)]
        (state, label, &token),
        service,
        &config,
        body,
        channel.clone(),
    );
    let result = tokio::select! {
        biased;
        _ = cancelled.changed() => Err(DENIED.into()),
        result = pending => result,
    };
    state.cancel(label, &token, Some(&request_id));
    let _ = channel.send(Vec::new());
    result
}

#[cfg(all(test, windows))]
mod desktop_test;
#[cfg(test)]
mod tests;
