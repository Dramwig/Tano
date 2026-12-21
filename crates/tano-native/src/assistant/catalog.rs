// SPDX-License-Identifier: Apache-2.0
//! Model catalog discovery and CLI model probing extracted from `assistant/mod.rs`.
use super::*;

#[derive(Default)]
#[cfg(feature = "models-extensions")]
pub struct CatalogState {
    pub(super) requests: Mutex<Requests>,
}

#[cfg(feature = "models-extensions")]
impl CatalogState {
    pub fn stop_window(&self, label: &str) {
        if let Ok(requests) = self.requests.lock() {
            requests.stop_window(label);
        }
    }
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub fn assistant_catalog_cancel(
    window: WebviewWindow,
    state: State<CatalogState>,
    request_id: String,
) -> Result<(), String> {
    valid_id(&request_id)?;
    let owner = format!("{}:{request_id}", window.label());
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .stop(owner)
}

#[cfg(feature = "models-extensions")]
#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CatalogFormat {
    Model,
    Name,
    Id,
}

#[cfg(feature = "models-extensions")]
pub(super) fn parse_catalog(
    value: Value,
    formats: &[CatalogFormat],
) -> Result<Vec<String>, String> {
    // Never reinterpret a malformed standard response via a less restrictive schema.
    if value.get("data").is_some() || formats.is_empty() {
        return parse_models(value);
    }
    let entries = value
        .get("models")
        .and_then(Value::as_array)
        .ok_or("模型列表格式无效")?;
    if entries.len() > 1000 || formats.len() > 3 {
        return Err("模型列表超出限制".into());
    }
    let mut models = std::collections::BTreeSet::new();
    for entry in entries {
        let id = formats
            .iter()
            .find_map(|format| {
                entry.get(match format {
                    CatalogFormat::Model => "model",
                    CatalogFormat::Name => "name",
                    CatalogFormat::Id => "id",
                })
            })
            .and_then(Value::as_str)
            .filter(|id| valid_model_id(id))
            .ok_or("模型列表包含无效 ID")?;
        models.insert(id.to_owned());
    }
    Ok(models.into_iter().collect())
}

#[cfg(feature = "models-extensions")]
pub(super) fn parse_models(value: Value) -> Result<Vec<String>, String> {
    let entries = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or("模型列表格式无效")?;
    if entries.len() > 1000 {
        return Err("模型列表超过 1000 项".into());
    }
    let mut models = std::collections::BTreeSet::new();
    for entry in entries {
        let id = entry
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| valid_model_id(id))
            .ok_or("模型列表包含无效 ID")?;
        models.insert(id.to_owned());
    }
    Ok(models.into_iter().collect())
}

#[tauri::command]
#[cfg(feature = "models-extensions")]
pub async fn assistant_models(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, CatalogState>,
    connection_id: String,
    request_id: String,
    catalog_formats: Option<Vec<CatalogFormat>>,
) -> Result<Vec<String>, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_models");
    valid_id(&request_id)?;
    let config = load_connection(&app, &connection_id)?;
    let owner = format!("{}:{request_id}", window.label());
    let mut cancelled = state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .start_scoped(&owner, &check)?;
    let result = async {
        if config.config.kind != crate::assistant_cli::Kind::Api {
            return Err("[tano:cli-catalog]".into());
        }
        let url = service_endpoint(&config.config.endpoint, "models")?;
        let request = authenticate(http_client(Duration::from_secs(30))?.get(url), &config)?;
        let mut response = tokio::select! {
            _ = cancelled.changed() => return Err("已取消读取模型列表".into()),
            response = request.send() => response.map_err(|_| "模型列表读取失败或超时，请检查网络与服务地址")?,
        };
        if !response.status().is_success() {
            return Err(match response.status().as_u16() {
                401 | 403 => "API 密钥无效或无权读取模型列表".into(),
                404 | 405 => "服务不支持模型列表".into(),
                429 => "模型服务限流或额度不足，请稍后重试".into(),
                status => format!("模型列表返回 HTTP {status}"),
            });
        }
        let mut bytes = Vec::new();
        loop {
            let chunk = tokio::select! {
                _ = cancelled.changed() => return Err("已取消读取模型列表".into()),
                chunk = response.chunk() => chunk.map_err(|_| "模型列表响应中断或超时")?,
            };
            let Some(chunk) = chunk else { break; };
            if bytes.len() + chunk.len() > 1_000_000 {
                return Err("模型列表响应超过大小限制".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let value = serde_json::from_slice(&bytes).map_err(|_| "模型列表不是有效 JSON")?;
        parse_catalog(value, catalog_formats.as_deref().unwrap_or_default())
    }
    .await;
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .active
        .remove(&owner);
    result
}

#[tauri::command]
#[cfg(feature = "agent-harness")]
pub async fn assistant_cli_models(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, AssistantState>,
    connection_id: String,
    request_id: String,
) -> Result<Vec<String>, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_cli_models");
    valid_id(&request_id)?;
    let config = load_connection(&app, &connection_id)?;
    let owner = format!("{}:{request_id}", window.label());
    let cancelled = state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .start_scoped(&owner, &check)?;
    let result = async {
        if config.config.kind != crate::assistant_cli::Kind::Api {
            if !config.config.execution_target.is_local() {
                #[cfg(not(feature = "ssh"))]
                return Err("当前构建没有 SSH 远端执行能力".into());
                #[cfg(feature = "ssh")]
                let transport =
                    resolve_remote_cli_transport(&app, &config.config.execution_target).await?;
                #[cfg(feature = "ssh")]
                return crate::ssh::remote_cli::probe_remote_cli_models(
                    transport.as_ref(),
                    config.config.kind,
                    &config.config.cli_path,
                )
                .await;
            }
            return crate::assistant_cli::models(
                config.config.kind,
                &config.config.cli_path,
                &assistant_dir(&app)?,
                cancelled,
            )
            .await;
        }
        Err("模型目录只允许查询 CLI 连接".into())
    }
    .await;
    state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .active
        .remove(&owner);
    result
}
