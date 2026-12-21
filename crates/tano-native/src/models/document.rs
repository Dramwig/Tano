// SPDX-License-Identifier: Apache-2.0
//! The recovery seed may be mounted in the same WebView as the document
//! product. Never reuse its approval, bearer token, or stored credential.
use super::{Connection, ModelState};
use tauri::{
    ipc::{Channel, Request},
    State, Webview,
};

const SERVICE: &str = "app.tano.document.models";

#[derive(Default)]
pub(crate) struct DocumentModels(pub ModelState);

#[tauri::command(async)]
pub(crate) fn document_models_authorize(
    webview: Webview,
    invocation: Request<'_>,
    state: State<'_, DocumentModels>,
    config: Connection,
    key: Option<String>,
) -> Result<String, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "document_models_authorize");
    super::authorize(webview, &state.0, config, key, SERVICE, check)
}

#[tauri::command(async)]
pub(crate) fn document_models_forget(
    webview: Webview,
    invocation: Request<'_>,
    state: State<'_, DocumentModels>,
    config: Connection,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "document_models_forget");
    super::forget(webview, &state.0, config, SERVICE, check)
}

#[tauri::command]
pub(crate) fn document_models_cancel(
    webview: Webview,
    state: State<'_, DocumentModels>,
    token: String,
    request_id: Option<String>,
) {
    state
        .0
        .cancel(webview.label(), &token, request_id.as_deref());
}

#[tauri::command]
pub(crate) async fn document_models_complete(
    webview: Webview,
    invocation: Request<'_>,
    state: State<'_, DocumentModels>,
    token: String,
    request_id: String,
    body: String,
    channel: Channel<Vec<u8>>,
) -> Result<u16, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "document_models_complete");
    check()?;
    super::complete(
        webview.label(),
        &state.0,
        token,
        request_id,
        body,
        channel,
        SERVICE,
    )
    .await
}
