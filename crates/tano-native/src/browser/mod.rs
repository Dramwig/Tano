// SPDX-License-Identifier: Apache-2.0
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    webview::WebviewBuilder, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, Url,
    WebviewUrl, Window,
};

const MAX_BROWSER_TABS: usize = 16;
pub const BROWSER_STATE_EVENT: &str = "tano:browser-state";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSessionSummary {
    pub instance_id: String,
    pub id: String,
    pub url: String,
    pub title: String,
    pub favicon: Option<String>,
    pub visible: bool,
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserStateEvent {
    pub instance_id: String,
    pub id: String,
    pub url: String,
    pub title: String,
    pub favicon: Option<String>,
}

#[derive(Debug, Clone)]
struct BrowserEntry {
    id: String,
    webview_label: String,
    url: String,
    title: String,
    favicon: Option<String>,
    visible: bool,
    created_at: u64,
}

impl BrowserEntry {
    fn summary(&self) -> BrowserSessionSummary {
        BrowserSessionSummary {
            instance_id: self.webview_label.clone(),
            id: self.id.clone(),
            url: self.url.clone(),
            title: self.title.clone(),
            favicon: self.favicon.clone(),
            visible: self.visible,
            created_at: self.created_at,
        }
    }
}

#[derive(Default, Clone)]
pub struct BrowserState {
    sessions: Arc<Mutex<Tabs>>,
}

#[derive(Default)]
struct Tabs {
    live: HashMap<String, BrowserEntry>,
    closing: HashMap<String, BrowserEntry>,
    opening: HashMap<String, String>,
    // Cancelled creations still occupy capacity until add_child returns.
    cancelled: std::collections::HashSet<String>,
}

impl Tabs {
    fn reserve(&mut self, id: &str, label: &str) -> Result<(), String> {
        if self.live.len() + self.closing.len() + self.opening.len() + self.cancelled.len()
            >= MAX_BROWSER_TABS
        {
            return Err(format!(
                "同时打开的网页标签已达上限（{MAX_BROWSER_TABS}），请先关闭部分网页标签。"
            ));
        }
        if self.live.contains_key(id)
            || self.closing.contains_key(id)
            || self.opening.contains_key(id)
        {
            return Err("浏览器会话已改变".into());
        }
        self.opening.insert(id.into(), label.into());
        Ok(())
    }

    fn permits(&self, id: &str, label: &str) -> bool {
        self.live.get(id).is_some_and(|e| e.webview_label == label)
            || self.opening.get(id).is_some_and(|pending| pending == label)
    }

    fn interrupt(&mut self, id: &str) {
        if let Some(label) = self.opening.remove(id) {
            self.cancelled.insert(label);
        }
    }

    fn finish(&mut self, id: &str, label: &str) -> bool {
        if self.cancelled.remove(label) {
            return false;
        }
        if self.opening.get(id).is_some_and(|current| current == label) {
            self.opening.remove(id);
            return true;
        }
        false
    }

    fn begin_close(&mut self, id: &str) -> Option<String> {
        self.interrupt(id);
        if let Some(entry) = self.live.remove(id) {
            self.closing.insert(id.into(), entry);
        }
        self.closing
            .get(id)
            .map(|entry| entry.webview_label.clone())
    }

    fn finish_close(&mut self, id: &str, label: &str) {
        if self
            .closing
            .get(id)
            .is_some_and(|entry| entry.webview_label == label)
        {
            self.closing.remove(id);
        }
    }

    fn drain(&mut self) -> Vec<BrowserEntry> {
        self.cancelled
            .extend(self.opening.drain().map(|(_, label)| label));
        self.live
            .drain()
            .chain(self.closing.drain())
            .map(|(_, entry)| entry)
            .collect()
    }
}

impl BrowserState {
    // Never hold the sessions lock over add_child or close: they may
    // dispatch to the UI thread. Revalidate the lease at publication.
    fn publish(
        &self,
        entry: BrowserEntry,
        check: impl FnOnce() -> Result<(), String>,
    ) -> Result<BrowserSessionSummary, String> {
        let mut map = self.sessions.lock().map_err(|e| e.to_string())?;
        let reserved = map.finish(&entry.id, &entry.webview_label);
        check()?;
        if !reserved {
            return Err("浏览器会话已改变".to_string());
        }
        let summary = entry.summary();
        map.live.insert(entry.id.clone(), entry);
        Ok(summary)
    }

    pub fn close_all(&self, app: &AppHandle) {
        let entries = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain();
        for entry in entries {
            if let Some(webview) = app.get_webview(&entry.webview_label) {
                let _ = webview.hide();
                if webview.close().is_err() {
                    eprintln!("tano.browser: child close failed during retirement");
                }
            }
        }
    }

    pub fn list(&self) -> Result<Vec<BrowserSessionSummary>, String> {
        let map = self.sessions.lock().map_err(|e| e.to_string())?;
        let mut items: Vec<BrowserSessionSummary> =
            map.live.values().map(BrowserEntry::summary).collect();
        items.sort_by_key(|item| item.created_at);
        Ok(items)
    }

    fn update_metadata(
        &self,
        id: &str,
        label: &str,
        url: Option<String>,
        title: Option<String>,
        favicon: Option<Option<String>>,
    ) -> Option<BrowserStateEvent> {
        let mut map = self.sessions.lock().ok()?;
        let entry = map
            .live
            .get_mut(id)
            .filter(|entry| entry.webview_label == label)?;
        if let Some(next_url) = url {
            if next_url.eq_ignore_ascii_case("about:blank") || !same_origin(&entry.url, &next_url) {
                entry.favicon = None;
            }
            entry.url = next_url;
        }
        if let Some(next_title) = title {
            entry.title = next_title;
        }
        if let Some(next_favicon) = favicon {
            entry.favicon = next_favicon;
        }
        Some(BrowserStateEvent {
            instance_id: entry.webview_label.clone(),
            id: entry.id.clone(),
            url: entry.url.clone(),
            title: entry.title.clone(),
            favicon: entry.favicon.clone(),
        })
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn sanitize_webview_label(id: &str) -> String {
    let suffix: String = id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '-' || *ch == '_')
        .take(40)
        .collect();
    if suffix.is_empty() {
        format!("tano-browser-{}", uuid::Uuid::new_v4().simple())
    } else {
        format!("tano-browser-{suffix}")
    }
}

pub(crate) fn parse_allowed_browser_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Url::parse("about:blank").map_err(|e| e.to_string());
    }
    if trimmed.eq_ignore_ascii_case("about:blank") {
        return Url::parse("about:blank").map_err(|e| e.to_string());
    }
    let candidate = if trimmed.contains("://") || trimmed.starts_with("about:") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = Url::parse(&candidate).map_err(|_| format!("无效的网页地址：{trimmed}"))?;
    if !is_allowed_url(&parsed) {
        return Err(format!(
            "不支持的协议：{}（仅允许 http / https / about:blank）",
            parsed.scheme()
        ));
    }
    Ok(parsed)
}

pub(crate) fn is_allowed_url(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => true,
        "about" => url.as_str().eq_ignore_ascii_case("about:blank"),
        _ => false,
    }
}

fn same_origin(left: &str, right: &str) -> bool {
    let Ok(a) = Url::parse(left) else {
        return false;
    };
    let Ok(b) = Url::parse(right) else {
        return false;
    };
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

fn default_title_for_url(url: &Url) -> String {
    if url.scheme() == "about" {
        return "新网页".to_string();
    }
    url.host_str()
        .filter(|h| !h.is_empty())
        .map(|h| h.to_string())
        .unwrap_or_else(|| url.to_string())
}

// WebView2 creation must not block the dispatcher that services add_child.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn browser_open(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: Option<bool>,
    window: Window,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<BrowserSessionSummary, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "browser_open");
    check()?;
    let check_navigation = check.clone();
    let check_title = check.clone();
    let check_favicon = check.clone();
    let session_id = id.trim().to_string();
    if session_id.is_empty() {
        return Err("浏览器标签 ID 不能为空".to_string());
    }
    let parsed_url = parse_allowed_browser_url(&url)?;
    let visible = visible.unwrap_or(true);
    let safe_w = width.max(1.0);
    let safe_h = height.max(1.0);

    // If the child webview already exists, update its URL and bounds in place.
    let existing_label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.live
            .get(&session_id)
            .map(|entry| entry.webview_label.clone())
    };
    if let Some(label) = existing_label {
        if let Some(webview) = app.get_webview(&label) {
            check()?;
            let _ = webview.set_position(LogicalPosition::new(x, y));
            let _ = webview.set_size(LogicalSize::new(safe_w, safe_h));
            if visible {
                let _ = webview.show();
            } else {
                let _ = webview.hide();
            }
            if parsed_url.as_str() != "about:blank" {
                let _ = webview.navigate(parsed_url.clone());
            }
            let summary = {
                let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
                check()?;
                if let Some(entry) = map
                    .live
                    .get_mut(&session_id)
                    .filter(|entry| entry.webview_label == label)
                {
                    let next_url = parsed_url.to_string();
                    if next_url.eq_ignore_ascii_case("about:blank")
                        || !same_origin(&entry.url, &next_url)
                    {
                        entry.favicon = None;
                    }
                    entry.visible = visible;
                    entry.url = next_url;
                    entry.title = default_title_for_url(&parsed_url);
                    entry.summary()
                } else {
                    return Err(format!("未找到浏览器会话：{session_id}"));
                }
            };
            return Ok(summary);
        }
    }

    // A tab ID is reusable. A child handle must never be reusable across generations.
    let label = format!(
        "{}-{}",
        sanitize_webview_label(&session_id),
        uuid::Uuid::new_v4().simple()
    );
    let nav_label = label.clone();
    let title_label = label.clone();
    let initial_url = parsed_url.to_string();
    let initial_title = default_title_for_url(&parsed_url);

    let nav_state = state.inner().clone();
    let nav_app = app.clone();
    let nav_id = session_id.clone();

    let title_state = state.inner().clone();
    let title_app = app.clone();
    let title_id = session_id.clone();

    let mut builder = WebviewBuilder::new(label.clone(), WebviewUrl::External(parsed_url))
        .on_navigation(move |target_url| {
            if check_navigation().is_err()
                || !is_allowed_url(target_url)
                || !nav_state
                    .sessions
                    .lock()
                    .is_ok_and(|tabs| tabs.permits(&nav_id, &nav_label))
            {
                return false;
            }
            if let Some(evt) = nav_state.update_metadata(
                &nav_id,
                &nav_label,
                Some(target_url.to_string()),
                None,
                None,
            ) {
                let _ = nav_app.emit(BROWSER_STATE_EVENT, evt);
            }
            true
        })
        .on_document_title_changed(move |_webview, title| {
            let clean = title.trim();
            if check_title().is_err()
                || clean.is_empty()
                || clean.eq_ignore_ascii_case("about:blank")
            {
                return;
            }
            if let Some(evt) = title_state.update_metadata(
                &title_id,
                &title_label,
                None,
                Some(clean.to_string()),
                None,
            ) {
                let _ = title_app.emit(BROWSER_STATE_EVENT, evt);
            }
        });

    if let Ok(app_data_dir) = app.path().app_data_dir() {
        builder = builder.data_directory(app_data_dir.join("browser-profile"));
    }

    {
        let mut tabs = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        tabs.reserve(&session_id, &label)?;
    }
    let child = window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(safe_w, safe_h),
        )
        .map_err(|e| {
            state
                .sessions
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .finish(&session_id, &label);
            format!("无法创建内置浏览器视图：{e}")
        })?;

    if !visible {
        let _ = child.hide();
    }

    let entry = BrowserEntry {
        id: session_id.clone(),
        webview_label: label.clone(),
        url: initial_url,
        title: initial_title,
        favicon: None,
        visible,
        created_at: now_ms(),
    };
    let publish = state.publish(entry, check);
    if publish.is_err() {
        if child.close().is_err() {
            eprintln!("tano.browser: unregistered child close failed");
        }
    } else {
        #[cfg(windows)]
        windows_favicon::attach(
            &child,
            session_id,
            label,
            state.inner().clone(),
            app.clone(),
            check_favicon,
        );
        #[cfg(not(windows))]
        let _ = check_favicon;
    }
    publish
}

#[tauri::command]
pub fn browser_navigate(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    url: String,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<BrowserSessionSummary, String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_navigate");
    let parsed_url = parse_allowed_browser_url(&url)?;
    let label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.live
            .get(&id)
            .map(|entry| entry.webview_label.clone())
            .ok_or_else(|| format!("未找到浏览器会话：{id}"))?
    };
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("浏览器视图不存在：{id}"))?;
    check()?;
    webview
        .navigate(parsed_url.clone())
        .map_err(|e| format!("页面跳转失败：{e}"))?;

    let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
    check()?;
    let entry = map
        .live
        .get_mut(&id)
        .filter(|entry| entry.webview_label == label)
        .ok_or_else(|| format!("未找到浏览器会话：{id}"))?;
    let next_url = parsed_url.to_string();
    if next_url.eq_ignore_ascii_case("about:blank") || !same_origin(&entry.url, &next_url) {
        entry.favicon = None;
    }
    entry.url = next_url;
    entry.title = default_title_for_url(&parsed_url);
    Ok(entry.summary())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn browser_set_bounds(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_set_bounds");
    let label = {
        let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        let Some(entry) = map.live.get_mut(&id) else {
            return Ok(());
        };
        entry.visible = visible;
        entry.webview_label.clone()
    };
    let Some(webview) = app.get_webview(&label) else {
        return Ok(());
    };
    check()?;
    if visible && width > 1.0 && height > 1.0 {
        let _ = webview.set_position(LogicalPosition::new(x, y));
        let _ = webview.set_size(LogicalSize::new(width, height));
        let _ = webview.show();
    } else {
        let _ = webview.hide();
    }
    Ok(())
}

type EdgeSamples = [Option<[u8; 3]>; 5];

// This result comes from an untrusted document. Only accept the fixed-size
// colour tuple produced by our script, even if the page replaced DOM methods.
fn parse_edge_samples(json: &str) -> Option<EdgeSamples> {
    if json.len() > 256 {
        return None;
    }
    serde_json::from_str(json).ok()
}

#[tauri::command]
pub async fn browser_sample_edge(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    instance_id: String,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<Option<EdgeSamples>, String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_sample_edge");
    let current_url = || {
        let map = state.sessions.lock().ok()?;
        let entry = map.live.get(&id)?;
        (entry.visible && entry.webview_label == instance_id && entry.url != "about:blank")
            .then(|| entry.url.clone())
    };
    check()?;
    let Some(url) = current_url() else {
        return Ok(None);
    };
    let Some(child) = app.get_webview(&instance_id) else {
        return Ok(None);
    };
    let (tx, mut rx) = tokio::sync::mpsc::channel(1);
    check()?;
    child
        .eval_with_callback(include_str!("sample_edge.js"), move |result| {
            let _ = tx.try_send(parse_edge_samples(&result));
        })
        .map_err(|e| e.to_string())?;
    let result = tokio::time::timeout(std::time::Duration::from_millis(800), rx.recv()).await;
    check()?;
    if current_url().as_ref() != Some(&url) {
        return Ok(None);
    }
    Ok(result.ok().flatten().flatten())
}

#[tauri::command]
pub fn browser_reload(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_reload");
    let label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.live
            .get(&id)
            .map(|entry| entry.webview_label.clone())
            .ok_or_else(|| format!("未找到浏览器会话：{id}"))?
    };
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("浏览器视图不存在：{id}"))?;
    check()?;
    webview.reload().map_err(|e| format!("刷新页面失败：{e}"))
}

#[tauri::command]
pub fn browser_history(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    direction: String,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_history");
    let script = match direction.as_str() {
        "back" => "window.history.back()",
        "forward" => "window.history.forward()",
        _ => return Err(format!("不支持的历史导航方向：{direction}")),
    };
    let label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.live
            .get(&id)
            .map(|entry| entry.webview_label.clone())
            .ok_or_else(|| format!("未找到浏览器会话：{id}"))?
    };
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("浏览器视图不存在：{id}"))?;
    check()?;
    webview
        .eval(script)
        .map_err(|e| format!("页面历史导航失败：{e}"))
}

#[tauri::command]
pub fn browser_set_zoom(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    zoom: f64,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<f64, String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_set_zoom");
    let clamped = if zoom.is_finite() {
        zoom.clamp(0.25, 3.0)
    } else {
        1.0
    };
    let label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.live
            .get(&id)
            .map(|entry| entry.webview_label.clone())
            .ok_or_else(|| format!("未找到浏览器会话：{id}"))?
    };
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("浏览器视图不存在：{id}"))?;
    check()?;
    webview
        .set_zoom(clamped)
        .map_err(|e| format!("设置页面缩放失败：{e}"))?;
    Ok(clamped)
}

#[tauri::command]
pub fn browser_print(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_print");
    let label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.live
            .get(&id)
            .map(|entry| entry.webview_label.clone())
            .ok_or_else(|| format!("未找到浏览器会话：{id}"))?
    };
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("浏览器视图不存在：{id}"))?;
    check()?;
    webview
        .print()
        .map_err(|e| format!("打印页面失败：{e}"))
}

#[tauri::command]
pub fn browser_find(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    query: String,
    backwards: Option<bool>,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_find");
    let label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.live
            .get(&id)
            .map(|entry| entry.webview_label.clone())
            .ok_or_else(|| format!("未找到浏览器会话：{id}"))?
    };
    let webview = app
        .get_webview(&label)
        .ok_or_else(|| format!("浏览器视图不存在：{id}"))?;
    check()?;
    let script = if query.is_empty() {
        "window.getSelection && window.getSelection().removeAllRanges();".to_string()
    } else {
        let encoded = serde_json::to_string(&query).map_err(|e| e.to_string())?;
        let backward_flag = if backwards.unwrap_or(false) {
            "true"
        } else {
            "false"
        };
        format!("window.find && window.find({encoded}, false, {backward_flag}, true, false, false, false);")
    };
    webview
        .eval(&script)
        .map_err(|e| format!("页面查找失败：{e}"))
}

#[tauri::command]
pub fn browser_clear_data(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: Option<String>,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_clear_data");
    let label = {
        let map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        id.as_deref()
            .and_then(|target| map.live.get(target))
            .or_else(|| map.live.values().next())
            .map(|entry| entry.webview_label.clone())
    };
    let Some(label) = label else {
        return Ok(());
    };
    let Some(webview) = app.get_webview(&label) else {
        return Ok(());
    };
    check()?;
    webview
        .clear_all_browsing_data()
        .map_err(|e| format!("清除浏览数据失败：{e}"))
}

#[tauri::command]
pub fn browser_close(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    id: String,
    app: AppHandle,
    state: State<'_, BrowserState>,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_close");
    let label = {
        let mut map = state.sessions.lock().map_err(|e| e.to_string())?;
        check()?;
        map.begin_close(&id)
    };
    if let Some(label) = label {
        if let Some(webview) = app.get_webview(&label) {
            let _ = webview.hide();
            webview
                .close()
                .map_err(|_| "无法关闭浏览器视图".to_string())?;
        }
        // Failed closes remain quarantined for retry or module retirement.
        state
            .sessions
            .lock()
            .map_err(|e| e.to_string())?
            .finish_close(&id, &label);
    }
    Ok(())
}

#[tauri::command]
pub fn browser_list(
    invoker: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    state: State<'_, BrowserState>,
) -> Result<Vec<BrowserSessionSummary>, String> {
    let check = crate::activation::operation_guard(&invoker, &invocation, "browser_list");
    let result = state.list()?;
    check()?;
    Ok(result)
}

#[cfg(windows)]
mod windows_favicon {
    use super::{BrowserState, BROWSER_STATE_EVENT};
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use tauri::{AppHandle, Emitter};
    use webview2_com::{
        take_pwstr, FaviconChangedEventHandler, GetFaviconCompletedHandler,
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_15, COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
        },
    };
    use windows::{
        core::{Interface, PWSTR},
        Win32::System::Com::{IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET},
    };

    const MAX_FAVICON_BYTES: u64 = 512 * 1024;

    fn sanitize_fallback_favicon_uri(raw: &str) -> Option<String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("https://") || lower.starts_with("data:image/") {
            Some(trimmed.to_string())
        } else {
            None
        }
    }

    unsafe fn read_favicon_stream_bytes(stream: &IStream) -> Result<Vec<u8>, String> {
        unsafe {
            let mut stat = STATSTG::default();
            stream
                .Stat(&mut stat, STATFLAG_NONAME)
                .map_err(|error| error.to_string())?;
            if stat.cbSize == 0 || stat.cbSize > MAX_FAVICON_BYTES {
                return Err("favicon stream empty or exceeds limit".into());
            }
            stream
                .Seek(0, STREAM_SEEK_SET, None)
                .map_err(|error| error.to_string())?;
            let mut bytes = vec![0u8; stat.cbSize as usize];
            let mut offset = 0;
            while offset < bytes.len() {
                let mut read = 0;
                stream
                    .Read(
                        bytes.as_mut_ptr().add(offset).cast(),
                        (bytes.len() - offset) as u32,
                        Some(&mut read),
                    )
                    .ok()
                    .map_err(|error| error.to_string())?;
                if read == 0 {
                    break;
                }
                offset += read as usize;
            }
            bytes.truncate(offset);
            Ok(bytes)
        }
    }

    pub fn attach<F>(
        child: &tauri::Webview,
        id: String,
        label: String,
        state: BrowserState,
        app: AppHandle,
        check: F,
    ) where
        F: Fn() -> Result<(), String> + Send + Sync + Clone + 'static,
    {
        let _ = child.with_webview(move |webview| {
            let _ = attach_inner(webview, id, label, state, app, check);
        });
    }

    fn attach_inner<F>(
        webview: tauri::webview::PlatformWebview,
        id: String,
        label: String,
        state: BrowserState,
        app: AppHandle,
        check: F,
    ) -> windows::core::Result<()>
    where
        F: Fn() -> Result<(), String> + Send + Sync + Clone + 'static,
    {
        unsafe {
            let core = webview.controller().CoreWebView2()?;
            let view15: ICoreWebView2_15 = core.cast()?;

            let fetch_and_emit = move |v15: &ICoreWebView2_15| {
                if check().is_err()
                    || !state
                        .sessions
                        .lock()
                        .is_ok_and(|tabs| tabs.permits(&id, &label))
                {
                    return;
                }
                let mut uri_ptr = PWSTR::null();
                let uri = if v15.FaviconUri(&mut uri_ptr).is_ok() {
                    take_pwstr(uri_ptr)
                } else {
                    String::new()
                };
                let trimmed_uri = uri.trim().to_string();
                if trimmed_uri.is_empty() {
                    if let Some(evt) =
                        state.update_metadata(&id, &label, None, None, Some(None))
                    {
                        let _ = app.emit(BROWSER_STATE_EVENT, evt);
                    }
                    return;
                }

                let cb_state = state.clone();
                let cb_app = app.clone();
                let cb_id = id.clone();
                let cb_label = label.clone();
                let cb_check = check.clone();
                let fallback_uri = trimmed_uri.clone();
                let completed = GetFaviconCompletedHandler::create(Box::new(
                    move |error_code, stream| {
                        if cb_check().is_err() {
                            return Ok(());
                        }
                        let data_url = error_code
                            .ok()
                            .and_then(|_| stream.as_ref())
                            .and_then(|s| read_favicon_stream_bytes(s).ok())
                            .filter(|bytes| !bytes.is_empty())
                            .map(|bytes| {
                                format!("data:image/png;base64,{}", STANDARD.encode(bytes))
                            })
                            .or_else(|| sanitize_fallback_favicon_uri(&fallback_uri));
                        if let Some(evt) = cb_state.update_metadata(
                            &cb_id,
                            &cb_label,
                            None,
                            None,
                            Some(data_url),
                        ) {
                            let _ = cb_app.emit(BROWSER_STATE_EVENT, evt);
                        }
                        Ok(())
                    },
                ));
                let _ = v15.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &completed);
            };

            let on_changed = fetch_and_emit.clone();
            let handler = FaviconChangedEventHandler::create(Box::new(move |sender, _args| {
                if let Some(sender) = sender {
                    if let Ok(v15) = sender.cast::<ICoreWebView2_15>() {
                        on_changed(&v15);
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            view15.add_FaviconChanged(&handler, &mut token)?;
            fetch_and_emit(&view15);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retirement_rejects_late_child_without_replacing_a_new_session() {
        let state = BrowserState::default();
        let entry = |created_at| BrowserEntry {
            id: "tab".into(),
            webview_label: "test".into(),
            url: "about:blank".into(),
            title: "blank".into(),
            favicon: None,
            visible: false,
            created_at,
        };
        let expired = || Err("retired".to_string());
        assert_eq!(state.publish(entry(1), expired).unwrap_err(), "retired");
        assert!(state.list().unwrap().is_empty());
        state
            .sessions
            .lock()
            .unwrap()
            .reserve("tab", "test")
            .unwrap();
        state.publish(entry(2), || Ok(())).unwrap();
        assert_eq!(state.publish(entry(1), expired).unwrap_err(), "retired");
        assert!(state.publish(entry(3), || Ok(())).is_err());
        let active = state.list().unwrap();
        assert_eq!(active.len(), 1);
        assert_eq!(active[0].created_at, 2);
        assert!(state
            .update_metadata("tab", "obsolete", None, Some("late".into()), None)
            .is_none());
        assert_eq!(state.list().unwrap()[0].title, "blank");
        assert!(state
            .update_metadata("tab", "test", None, Some("live".into()), None)
            .is_some());
    }

    #[test]
    fn failed_close_blocks_reuse_until_the_same_child_is_gone() {
        let mut tabs = Tabs::default();
        tabs.live.insert(
            "tab".into(),
            BrowserEntry {
                id: "tab".into(),
                webview_label: "old".into(),
                url: "https://example.com".into(),
                title: String::new(),
                favicon: None,
                visible: true,
                created_at: 0,
            },
        );
        assert_eq!(tabs.begin_close("tab").as_deref(), Some("old"));
        assert!(!tabs.permits("tab", "old"));
        assert!(tabs.live.is_empty());
        tabs.finish_close("tab", "other");
        assert!(tabs.reserve("tab", "replacement").is_err());
        assert_eq!(tabs.begin_close("tab").as_deref(), Some("old"));
        tabs.finish_close("tab", "old");
        tabs.reserve("tab", "replacement").unwrap();
    }

    #[test]
    fn pending_tabs_share_capacity_and_cannot_publish_after_close() {
        let state = BrowserState::default();
        let entry = |label: &str| BrowserEntry {
            id: "tab".into(),
            webview_label: label.into(),
            url: "about:blank".into(),
            title: String::new(),
            favicon: None,
            visible: false,
            created_at: 0,
        };
        {
            let mut tabs = state.sessions.lock().unwrap();
            tabs.reserve("tab", "first").unwrap();
            assert!(tabs.reserve("tab", "second").is_err());
            assert!(tabs.permits("tab", "first"));
            tabs.interrupt("tab");
            assert!(!tabs.permits("tab", "first"));
            tabs.reserve("tab", "second").unwrap();
            for i in 2..MAX_BROWSER_TABS {
                tabs.reserve(&i.to_string(), &format!("label{i}")).unwrap();
            }
            assert!(tabs.reserve("extra", "extra").is_err());
        }
        assert!(state.list().unwrap().is_empty());
        assert!(state.publish(entry("first"), || Ok(())).is_err());
        state
            .sessions
            .lock()
            .unwrap()
            .reserve("last", "extra")
            .unwrap();
        state.publish(entry("second"), || Ok(())).unwrap();
        let mut tabs = state.sessions.lock().unwrap();
        assert!(tabs.reserve("extra", "extra").is_err());
        assert_eq!(tabs.drain().len(), 1);
        tabs.reserve("tab", "third").unwrap();
        tabs.drain();
        drop(tabs);
        assert!(state.publish(entry("third"), || Ok(())).is_err());
        assert!(state.list().unwrap().is_empty());
    }

    #[test]
    fn validates_and_normalizes_browser_urls() {
        assert_eq!(
            parse_allowed_browser_url("example.com/docs")
                .unwrap()
                .as_str(),
            "https://example.com/docs"
        );
        assert_eq!(
            parse_allowed_browser_url("http://localhost:5173")
                .unwrap()
                .as_str(),
            "http://localhost:5173/"
        );
        assert_eq!(
            parse_allowed_browser_url("").unwrap().as_str(),
            "about:blank"
        );
        assert!(parse_allowed_browser_url("file:///C:/Windows/System32").is_err());
        assert!(parse_allowed_browser_url("javascript:alert(1)").is_err());
        assert!(parse_allowed_browser_url("tauri://localhost").is_err());
        assert!(parse_allowed_browser_url("data:text/html,<h1>hi</h1>").is_err());
    }

    #[test]
    fn validates_edge_samples_from_the_child_document() {
        let samples =
            parse_edge_samples("[[250,250,250],null,null,[0,0,0],[255,255,255]]").unwrap();
        assert_eq!(samples[0], Some([250; 3]));
        assert_eq!(samples[1], None);
        for invalid in [
            "null",
            "[[256,0,0],null,null,null,null]",
            "[null,null]",
            r#"["content",null,null,null,null]"#,
            "[null,null,null,null,null,null]",
        ] {
            assert!(parse_edge_samples(invalid).is_none());
        }
    }

    #[test]
    fn sanitizes_webview_labels() {
        assert_eq!(
            sanitize_webview_label("abc-123_x"),
            "tano-browser-abc-123_x"
        );
        assert_eq!(sanitize_webview_label("a/b:c?d"), "tano-browser-abcd");
        assert!(sanitize_webview_label("///").starts_with("tano-browser-"));
    }

    #[test]
    fn updates_favicon_metadata_and_clears_on_origin_change() {
        let state = BrowserState::default();
        state
            .sessions
            .lock()
            .unwrap()
            .reserve("tab", "label-1")
            .unwrap();
        state
            .publish(
                BrowserEntry {
                    id: "tab".into(),
                    webview_label: "label-1".into(),
                    url: "https://chatgpt.com/".into(),
                    title: "ChatGPT".into(),
                    favicon: None,
                    visible: true,
                    created_at: 1,
                },
                || Ok(()),
            )
            .unwrap();

        let evt = state
            .update_metadata(
                "tab",
                "label-1",
                None,
                None,
                Some(Some("data:image/png;base64,abc".into())),
            )
            .unwrap();
        assert_eq!(evt.favicon.as_deref(), Some("data:image/png;base64,abc"));

        // Same-origin navigation preserves existing favicon until WebView2 reports a new one.
        let same_origin_evt = state
            .update_metadata(
                "tab",
                "label-1",
                Some("https://chatgpt.com/c/123".into()),
                None,
                None,
            )
            .unwrap();
        assert_eq!(
            same_origin_evt.favicon.as_deref(),
            Some("data:image/png;base64,abc")
        );

        // Cross-origin navigation clears stale favicon.
        let cross_origin_evt = state
            .update_metadata(
                "tab",
                "label-1",
                Some("http://127.0.0.1:5173/".into()),
                None,
                None,
            )
            .unwrap();
        assert_eq!(cross_origin_evt.favicon, None);
    }
}
