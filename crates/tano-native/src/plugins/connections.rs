//! Desktop provider for the shared service-connection API. No secret-read IPC exists.
use super::{
    plugin_connection_types as types,
    plugin_connection_vault::{Store, SystemVault, STATE_LOCK},
    plugin_native::{PluginCall, PluginNativeState},
};
use serde_json::Value;
use std::{path::PathBuf, time::Duration};
use tauri::{Manager, Webview};

pub(crate) fn scope(
    app: &tauri::AppHandle,
    session: &crate::Session,
) -> Result<(PathBuf, SystemVault), String> {
    let directory = crate::app_data(app)?;
    let key = crate::storage::hash(format!("{}\n{}", session.id, session.root_key).as_bytes());
    let service = format!(
        "Tano.Plugins.{}",
        crate::storage::hash(directory.to_string_lossy().as_bytes())
    );
    Ok((
        directory
            .join("plugin-connections")
            .join(format!("{key}.tano.json")),
        SystemVault { service },
    ))
}
fn call(
    app: &tauri::AppHandle,
    webview: &Webview,
    request_id: &str,
    workspace: &str,
) -> Result<PluginCall, String> {
    if !crate::plugin_native::valid_workspace(workspace) {
        return Err("工作区标识无效".into());
    }
    app.state::<PluginNativeState>()
        .begin_control(webview.label(), request_id)
}
// Reserved factory IDs must never fall back to a same-name workspace declaration.
// This only checks the declared capability. The vault still binds user consent to the
// workspace, content digest, origin, method and path.
fn factory_policy(plugin: &str, integrity: &str, origin: &str) -> Result<Option<String>, String> {
    const PINS: &[u8] = include_bytes!("factory-connections.json");
    let pins: Value = serde_json::from_slice(PINS).map_err(|_| "出厂插件连接规则无效")?;
    let Some(pin) = pins.get(plugin) else {
        return Ok(None);
    };
    if pin["integrity"].as_str() != Some(integrity)
        || !pin["origins"]
            .as_array()
            .is_some_and(|origins| origins.iter().any(|o| o.as_str() == Some(origin)))
    {
        return Err("此插件版本没有当前能力授权".into());
    }
    Ok(Some(crate::storage::hash(PINS)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn factory_connections_pin_the_exact_package_and_service() {
        let pins: Value = serde_json::from_str(include_str!("factory-connections.json")).unwrap();
        for (id, service) in [
            ("github-importer", "https://api.github.com"),
            ("zotero-citations", "https://api.zotero.org"),
        ] {
            let digest = pins[id]["integrity"].as_str().unwrap();
            assert!(factory_policy(id, digest, service).unwrap().is_some());
            assert!(factory_policy(id, &"0".repeat(64), service).is_err());
            assert!(factory_policy(id, digest, "https://other.example").is_err());
        }
        assert!(
            factory_policy("other-plugin", &"a".repeat(64), "https://api.github.com")
                .unwrap()
                .is_none()
        );
    }
}

pub(crate) fn policy(session: &crate::Session, config: &types::Config) -> Result<String, String> {
    if let Some(pin) = factory_policy(&config.plugin_id, &config.integrity, &config.origin)? {
        return Ok(pin);
    }
    super::plugin_native::policy_for(
        &session.root,
        &config.plugin_id,
        &config.integrity,
        "connections",
        "networkOrigins",
        &config.origin,
    )
}
#[tauri::command]
pub async fn plugin_connections_list(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    request_id: String,
    workspace_id: String,
) -> Result<Vec<types::Connection>, String> {
    let call = call(&app, &webview, &request_id, &workspace_id)?;
    crate::activation::operation_guard(&webview, &invocation, "plugin_connections_list")()?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::with_plugin_session(&workspace_id, app.state(), |session| {
            let _guard = STATE_LOCK.lock().map_err(|_| "连接服务正忙")?;
            call.check()?;
            let (path, vault) = scope(&app, session)?;
            let mut store = Store::open(&path)?;
            store.cleanup(&vault)?;
            call.check()?;
            Ok(store.list())
        })
    })
    .await
    .map_err(|_| "读取连接失败")?
}
#[tauri::command]
pub async fn plugin_connections_save(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    request_id: String,
    workspace_id: String,
    input: Value,
) -> Result<types::Connection, String> {
    let input = types::input(input)?;
    let call = call(&app, &webview, &request_id, &workspace_id)?;
    crate::activation::operation_guard(&webview, &invocation, "plugin_connections_save")()?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::with_plugin_session(&workspace_id, app.state(), |session| {
            let _guard = STATE_LOCK.lock().map_err(|_| "连接服务正忙")?;
            call.check()?;
            let initial = policy(session, &input.config)?;
            let config = input.config.clone();
            let (path, vault) = scope(&app, session)?;
            Store::open(&path)?.save(input, &vault, || {
                call.check()?;
                if crate::storage::native_key(&session.root) != session.root_key {
                    return Err("工作区根目录已替换，请重新打开".into());
                }
                crate::validate_local_session(session)?;
                if policy(session, &config)? != initial {
                    return Err("插件规则已变化，请重新授权连接".into());
                }
                Ok(())
            })
        })
    })
    .await
    .map_err(|_| "保存连接失败")?
}
#[tauri::command]
pub async fn plugin_connections_remove(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    request_id: String,
    workspace_id: String,
    plugin_id: String,
    origin: String,
    version: String,
) -> Result<(), String> {
    if !types::valid_id(&plugin_id) || uuid::Uuid::parse_str(&version).is_err() {
        return Err("连接标识无效".into());
    }
    types::origin(&origin)?;
    let call = call(&app, &webview, &request_id, &workspace_id)?;
    crate::activation::operation_guard(&webview, &invocation, "plugin_connections_remove")()?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugin_native::with_plugin_session(&workspace_id, app.state(), |session| {
            let _guard = STATE_LOCK.lock().map_err(|_| "连接服务正忙")?;
            call.check()?;
            let (path, vault) = scope(&app, session)?;
            Store::open(&path)?.remove(&plugin_id, &origin, &version, &vault)
        })
    })
    .await
    .map_err(|_| "撤销连接失败")?
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyInput {
    request_id: String,
    workspace_id: String,
    plugin_id: String,
    integrity: String,
    origin: String,
    request: types::Request,
}
enum SavedCredential {
    Key(String),
    OAuth(super::plugin_oauth_types::Grant),
}
#[tauri::command]
pub async fn plugin_connections_request(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    mut input: ProxyInput,
) -> Result<super::plugin_connection_http::Response, String> {
    if !types::valid_id(&input.plugin_id) || !types::valid_hash(&input.integrity) {
        return Err("插件连接请求无效".into());
    }
    types::origin(&input.origin)?;
    if !crate::plugin_native::valid_workspace(&input.workspace_id) {
        return Err("工作区标识无效".into());
    }
    let call = app
        .state::<PluginNativeState>()
        .begin(webview.label(), &input.request_id)?;
    crate::activation::operation_guard(&webview, &invocation, "plugin_connections_request")()?;
    Box::pin(async {
        let app_read = app.clone(); let workspace = input.workspace_id.clone();
        let plugin = input.plugin_id.clone(); let origin = input.origin.clone(); let integrity = input.integrity.clone();
        let stopped = call.stopped.clone();
        let initial = tauri::async_runtime::spawn_blocking(move || crate::plugin_native::with_plugin_session(&workspace, app_read.state(), |session| {
            let _guard = STATE_LOCK.lock().map_err(|_| "连接服务正忙")?;
            if stopped.load(std::sync::atomic::Ordering::SeqCst) { return Err("插件请求已取消".into()); }
            let (path, vault) = scope(&app_read, session)?;
            let record = Store::open(&path)?.find(&plugin, &origin).ok_or("请先在插件中心配置服务连接")?;
            if record.connection.config.integrity != integrity { return Err("插件版本已变化，请重新授权服务连接".into()); }
            let policy_hash = policy(session, &record.connection.config)?;
            let secret = if record.connection.oauth.is_some() { SavedCredential::OAuth(Store::grant(&record, &vault)?) }
                else { SavedCredential::Key(Store::secret(&record, &vault)?) };
            Ok((session.root_key.clone(), policy_hash, record.connection.clone(), secret, record))
        })).await.map_err(|_| "读取系统凭据失败")??;
        input.request.validate(&initial.2.config)?;
        let check = || -> Result<(), String> {
            call.check()?;
            crate::plugin_native::with_plugin_session(&input.workspace_id, app.state(), |session| {
                let _guard = STATE_LOCK.lock().map_err(|_| "连接服务正忙")?;
                if session.root_key != initial.0 || policy(session, &initial.2.config)? != initial.1 { return Err("工作区或插件规则已变化，请重新请求".into()); }
                let (path, _) = scope(&app, session)?;
                if Store::open(&path)?.find(&input.plugin_id, &input.origin).is_none_or(|record| record.connection.version != initial.2.version) { return Err("连接已撤销或更新，请重新请求".into()); }
                Ok(())
            })
        };
        let operation = async {
            let secret = match &initial.3 {
                SavedCredential::Key(secret) => secret.clone(),
                SavedCredential::OAuth(grant) => super::plugin_oauth::access_token(&app, &input.workspace_id, &initial.4, grant.clone(), call.stopped.clone(), &check).await?,
            };
            let client = super::plugin_connection_http::prepare(&initial.2.config).await?;
            check()?;
            super::plugin_connection_http::send(client, &initial.2.config, &secret, &input.request).await
        };
        let mut operation = Box::pin(operation);
        let mut ticker = tokio::time::interval(Duration::from_millis(200));
        let timeout = tokio::time::sleep(Duration::from_secs(15)); tokio::pin!(timeout);
        loop {
            tokio::select! {
                result = &mut operation => { let result = result?; check()?; return Ok(result); },
                _ = ticker.tick() => check()?,
                _ = &mut timeout => return Err("插件服务请求超时；已发送的写入可能已生效，请先核对结果".into()),
            }
        }
    }).await
}
