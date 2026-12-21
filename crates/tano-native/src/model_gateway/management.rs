// SPDX-License-Identifier: Apache-2.0
#[cfg(test)]
mod lifecycle_tests;

use super::{
    access::{Access, Client},
    routing::*,
    server::Listener,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{State, Webview};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use uuid::Uuid;

pub(super) const SERVICE: &str = "app.tano.model-gateway";
const DENIED: &str = "未授权或配置已过期";
#[derive(Default)]
struct Manager {
    generation: u64,
    config: Option<Arc<GatewayConfig>>,
    access: Arc<Mutex<Access>>,
    listener: Option<Listener>,
}
impl Manager {
    fn stop(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.listener.take();
    }
    fn config(&self) -> Result<Arc<GatewayConfig>, String> {
        self.config.clone().ok_or("请先配置网关".into())
    }
}
#[derive(Default)]
pub struct GatewayState(Mutex<Manager>);

/// Trusted built-in client. The same HTTP parser, budgets and single retry
/// controller apply. Connect while holding the listener lock to avoid port reuse.
#[tauri::command]
pub async fn model_gateway_complete(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
    token: String,
    body: String,
    session: String,
) -> Result<Value, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let check = crate::activation::operation_guard(&webview, &invocation, "model_gateway_complete");
    check()?;
    if body.len() > 1024 * 1024
        || !id_ok(&session)
        || token.len() != 69
        || !token.starts_with("tano-")
        || !token[5..].bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(DENIED.into());
    }
    let (input, ..) = super::protocol::inspect(body.as_bytes(), Protocol::Chat)?;
    if input["stream"] == true {
        return Err("内部客户端仅支持非流式调用".into());
    }
    let (socket, port) = {
        let mgr = state.manager(&webview)?;
        if !mgr.listener.as_ref().is_some_and(Listener::is_live) {
            return Err("网关不可用，请重新选择连接".into());
        }
        let access = mgr.access.lock().map_err(|_| DENIED)?;
        let hash = access.authenticate(&token)?;
        if !access
            .clients
            .get(&hash)
            .is_some_and(|(id, _)| id == "tano.agent-harness")
        {
            return Err(DENIED.into());
        }
        let port = mgr.config()?.port;
        let socket = std::net::TcpStream::connect_timeout(
            &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
            std::time::Duration::from_secs(1),
        )
        .map_err(|_| DENIED)?;
        socket.set_nonblocking(true).map_err(|_| DENIED)?;
        (socket, port)
    };
    check()?;
    let mut socket = tokio::net::TcpStream::from_std(socket).map_err(|_| DENIED)?;
    let request=format!("POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nX-Tano-Session: {session}\r\nContent-Length: {}\r\n\r\n{body}",body.len());
    let mut response = String::new();
    socket
        .write_all(request.as_bytes())
        .await
        .map_err(|_| DENIED)?;
    socket
        .take(9 * 1024 * 1024)
        .read_to_string(&mut response)
        .await
        .map_err(|_| DENIED)?;
    check()?;
    let (headers, json) = response.split_once("\r\n\r\n").ok_or(DENIED)?;
    if !headers.starts_with("HTTP/1.1 200 ") {
        return Err("网关拒绝请求或上游不可用，请重新选择连接".into());
    }
    serde_json::from_str(json).map_err(|_| "网关响应中断，请检查上游状态".into())
}

#[tauri::command(async)]
pub fn model_gateway_client_config(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, GatewayState>,
    alias: Option<String>,
    restore: bool,
) -> Result<String, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "model_gateway_client_config");
    check()?;
    let (generation, target) = {
        let mgr = state.manager(&webview)?;
        let target = if restore {
            None
        } else {
            let cfg = mgr.config()?;
            let alias = alias
                .filter(|name| cfg.routes.iter().any(|r| &r.alias == name))
                .ok_or("未配置该别名")?;
            Some((cfg.port, alias))
        };
        (mgr.generation, target)
    };
    let dir = super::client_config::directory(&crate::app_data(&app)?)?;
    let plan = super::client_config::Change::prepare(&dir, target)?;
    let _manager = state.approve(&webview, generation, plan.describe())?;
    check()?;
    plan.commit()
}
impl GatewayState {
    pub fn close(&self) {
        let mut manager = self.0.lock().unwrap_or_else(|e| e.into_inner());
        manager.stop();
    }
    fn manager(&self, view: &Webview) -> Result<std::sync::MutexGuard<'_, Manager>, String> {
        if view.label() != "main" {
            return Err(DENIED.into());
        }
        self.0.lock().map_err(|_| DENIED.into())
    }
    fn approve(
        &self,
        view: &Webview,
        rev: u64,
        text: String,
    ) -> Result<std::sync::MutexGuard<'_, Manager>, String> {
        if !view
            .dialog()
            .message(text)
            .title("同页 · 本机模型网关")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "确认".into(),
                "取消".into(),
            ))
            .blocking_show()
        {
            return Err(DENIED.into());
        }
        let mut mgr = self.manager(view)?;
        if rev != mgr.generation {
            return Err(DENIED.into());
        }
        mgr.generation = mgr.generation.wrapping_add(1);
        Ok(mgr)
    }
}
#[tauri::command(async)]
pub fn model_gateway_configure(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
    config: GatewayConfig,
    keys: HashMap<String, String>,
) -> Result<(), String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "model_gateway_configure");
    check()?;
    config.validate()?;
    let rev = state.manager(&webview)?.generation;
    if keys.iter().any(|(id, key)| {
        !config.connections.iter().any(|c| &c.id == id)
            || key.is_empty()
            || key.len() > 4096
            || !key.bytes().all(|b| b.is_ascii_graphic())
    }) {
        return Err("密钥无效".into());
    }
    let details = serde_json::to_string_pretty(&config).map_err(|_| DENIED)?;
    if details.len() > 6000 {
        return Err("请缩小单次授权范围".into());
    }
    let mut mgr=state.approve(&webview,rev,format!("允许向下列地址发送对话和工具数据并使用系统凭据？仅可填写允许代理和共享额度的连接。paid 为付费，allowCrossProvider 为跨服务商转发，budget 为本次 Token 预留上限。应用将停止监听、重置预算并撤销当前客户端。\n替换密钥：{:?}\n{details}",keys.keys()))?;
    check()?;
    let _lock = super::key_update::KEYRING.write().map_err(|_| DENIED)?;
    match super::key_update::install(&config, &keys, || check().is_ok()) {
        Ok(()) => {}
        Err(super::key_update::Failure::Unchanged(message)) => return Err(message.into()),
        Err(super::key_update::Failure::Inconsistent) => {
            mgr.stop();
            mgr.config = None;
            mgr.access = Arc::default();
            return Err(
                "系统凭据已被其他程序修改或回滚失败，已停止监听，请重新核实所有连接".into(),
            );
        }
    }
    mgr.stop();
    mgr.config = Some(Arc::new(config));
    mgr.access = Arc::default();
    Ok(())
}

#[tauri::command(async)]
pub fn model_gateway_start(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "model_gateway_start");
    check()?;
    let (rev, cfg) = {
        let mgr = state.manager(&webview)?;
        if mgr.listener.is_some() {
            return Err("网关已启动".into());
        }
        (mgr.generation, mgr.config()?)
    };
    let mut mgr=state.approve(&webview,rev,format!("允许在 127.0.0.1:{} 监听？已授权客户端可向已批准的上游发送对话和工具数据，可能产生费用。关闭面板后仍在运行，停止网关或停用模块可释放端口。",cfg.port))?;
    check()?;
    mgr.listener = Some(Listener::start(cfg, mgr.access.clone())?);
    Ok(())
}
#[tauri::command(async)]
pub fn model_gateway_stop(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
) -> Result<(), String> {
    let mut mgr = state.manager(&webview)?;
    crate::activation::operation_guard(&webview, &invocation, "model_gateway_stop")()?;
    mgr.stop();
    Ok(())
}

#[tauri::command(async)]
pub fn model_gateway_issue_client(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
    id: String,
    aliases: Vec<String>,
    budget: u64,
    local_only: bool,
) -> Result<String, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "model_gateway_issue_client");
    check()?;
    if !id_ok(&id) || aliases.len() > 64 || aliases.iter().any(|s| !id_ok(s)) {
        return Err(DENIED.into());
    }
    let rev = state.manager(&webview)?.generation;
    let mgr=state.approve(&webview,rev,format!("签发或替换客户端 {id} 的本机密钥并向当前受信窗口展示一次？\n别名：{}\n预算：{budget} Token\n允许外部上游：{}",aliases.join("、"),if local_only{"否"}else{"是"}))?;
    check()?;
    let cfg = mgr.config()?;
    let key = format!(
        "tano-{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );
    mgr.access.lock().map_err(|_| DENIED)?.issue(
        &cfg,
        &key,
        id,
        Client {
            alias_list: aliases,
            remaining: budget,
            local_only,
        },
    )?;
    Ok(key)
}

#[tauri::command]
pub fn model_gateway_revoke_client(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
    id: String,
) -> Result<(), String> {
    let mut mgr = state.manager(&webview)?;
    crate::activation::operation_guard(&webview, &invocation, "model_gateway_revoke_client")()?;
    mgr.generation = mgr.generation.wrapping_add(1);
    mgr.access.lock().map_err(|_| DENIED)?.revoke(&id);
    Ok(())
}

#[tauri::command(async)]
pub fn model_gateway_revoke_connection(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
    id: String,
) -> Result<(), String> {
    let mut mgr = state.manager(&webview)?;
    crate::activation::operation_guard(&webview, &invocation, "model_gateway_revoke_connection")()?;
    let cfg = mgr.config()?;
    let c = cfg.connections.iter().find(|c| c.id == id).ok_or(DENIED)?;
    mgr.generation = mgr.generation.wrapping_add(1);
    mgr.access
        .lock()
        .map_err(|_| DENIED)?
        .revoke_connection(&id);
    crate::credentials::delete_secret(SERVICE, &c.account()?)
        .map_err(|_| "已停用，但系统凭据删除失败".into())
}

#[tauri::command]
pub fn model_gateway_status(
    webview: Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, GatewayState>,
) -> Result<Value, String> {
    let mgr = state.manager(&webview)?;
    crate::activation::operation_guard(&webview, &invocation, "model_gateway_status")()?;
    let access = mgr.access.lock().map_err(|_| DENIED)?;
    let connections:Vec<_>=mgr.config.iter().flat_map(|cfg|cfg.connections.iter()).map(|c|{
        let health=match access.router.health.get(&c.id){
            Some(Health::Revoked)=>"revoked",Some(Health::Exhausted)=>"exhausted",
            Some(Health::Paused(t)) if *t>Instant::now()=>"paused",
            _ if c.budget.saturating_sub(access.router.reserved.get(&c.id).copied().unwrap_or_default())<530=>"exhausted",_=>"ready",
        };
        let (reported,unknown)=access.router.usage.get(&c.id).copied().unwrap_or_default();
        json!({"id":c.id,"protocol":c.protocol,"health":health,"reportedTokens":reported,"unreported":unknown,"reserved":access.router.reserved.get(&c.id).copied().unwrap_or(0),"calls":access.router.calls.get(&c.id).copied().unwrap_or(0),"budget":c.budget})
    }).collect();
    let routes: Vec<_> = mgr
        .config
        .iter()
        .flat_map(|cfg| {
            cfg.routes.iter().map(|r| {
                let mut protocols = Vec::new();
                for c in &cfg.connections {
                    if !protocols.contains(&c.protocol) && access.router.available(cfg,&r.alias,c.protocol,false) {
                        protocols.push(c.protocol)
                    }
                }
                let decision = access.router.last_match.get(&r.alias)
                    .map(|(id, reason)| json!({"id":id,"reason":reason}));
                json!({"alias":r.alias,"strategy":r.strategy,"protocols":protocols,"lastMatch":decision})
            })
        })
        .collect();
    let aliases: Vec<_> = mgr
        .config
        .iter()
        .flat_map(|cfg| cfg.routes.iter().map(|r| &r.alias))
        .collect();
    let clients: Vec<_> = access
        .clients
        .values()
        .map(|(id, c)| {
            let aliases: Vec<_> = c
                .alias_list
                .iter()
                .filter(|alias| {
                    c.remaining >= 530
                        && mgr.config.as_ref().is_some_and(|cfg| {
                            access
                                .router
                                .available(cfg, alias, Protocol::Chat, c.local_only)
                        })
                })
                .collect();
            json!({"id":id,"remaining":c.remaining,"aliases":aliases})
        })
        .collect();
    Ok(
        json!({"running":mgr.listener.as_ref().is_some_and(Listener::is_live),"port":mgr.config.as_ref().map(|c|c.port),"aliases":aliases,"routes":routes,"connections":connections,"clients":clients}),
    )
}
