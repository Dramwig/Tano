// SPDX-License-Identifier: Apache-2.0
//! Audio transcription upload & parsing extracted from `assistant/mod.rs`.
use super::*;

const MAX_AUDIO_TRANSCRIPTION_BYTES: usize = 25 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptionPayload {
    audio_base64: String,
    mime_type: String,
    file_name: Option<String>,
    language: Option<String>,
    model: Option<String>,
}

fn sanitize_multipart_token(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .chars()
        .filter(|ch| !matches!(ch, '\r' | '\n' | '"'))
        .take(120)
        .collect();
    if cleaned.trim().is_empty() {
        fallback.into()
    } else {
        cleaned
    }
}

pub(super) fn build_transcription_multipart(
    boundary: &str,
    audio_bytes: &[u8],
    mime_type: &str,
    file_name: &str,
    model: &str,
    language: Option<&str>,
) -> Vec<u8> {
    let mut body = Vec::with_capacity(audio_bytes.len() + 512);
    let safe_name = sanitize_multipart_token(file_name, "voice.webm");
    let safe_mime = sanitize_multipart_token(mime_type, "audio/webm");
    let safe_model = sanitize_multipart_token(model, "whisper-1");

    let _ = write!(
        body,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{safe_name}\"\r\nContent-Type: {safe_mime}\r\n\r\n"
    );
    body.extend_from_slice(audio_bytes);
    body.extend_from_slice(b"\r\n");

    let _ = write!(
        body,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{safe_model}\r\n"
    );
    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
        let safe_lang = sanitize_multipart_token(lang, "");
        if !safe_lang.is_empty() {
            let _ = write!(
                body,
                "--{boundary}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n{safe_lang}\r\n"
            );
        }
    }
    let _ = write!(
        body,
        "--{boundary}\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n--{boundary}--\r\n"
    );
    body
}

pub(super) fn parse_transcription_response(bytes: &[u8]) -> Result<String, String> {
    if let Ok(value) = serde_json::from_slice::<Value>(bytes) {
        if let Some(text) = value.get("text").and_then(Value::as_str) {
            return Ok(text.trim().to_string());
        }
        return Err("语音转录响应缺少 text 字段".into());
    }
    let raw = String::from_utf8(bytes.to_vec()).map_err(|_| "语音转录响应格式无效")?;
    Ok(raw.trim().to_string())
}

#[tauri::command]
pub async fn assistant_transcribe(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    window: WebviewWindow,
    state: State<'_, CatalogState>,
    connection_id: String,
    request_id: String,
    request: TranscriptionPayload,
) -> Result<String, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_transcribe");
    valid_id(&request_id)?;
    let config = load_connection(&app, &connection_id)?;
    if config.config.kind != crate::assistant_cli::Kind::Api {
        return Err(
            "当前连接为 CLI 模式，不支持语音转录接口；请切换 API 连接或使用浏览器语音识别".into(),
        );
    }
    let audio_bytes = STANDARD
        .decode(request.audio_base64.trim())
        .map_err(|_| "音频数据编码无效")?;
    if audio_bytes.is_empty() {
        return Err("未录到有效音频".into());
    }
    if audio_bytes.len() > MAX_AUDIO_TRANSCRIPTION_BYTES {
        return Err("录音文件超过 25 MB 上限，请分段录制".into());
    }
    let owner = format!("{}:{request_id}", window.label());
    let mut cancelled = state
        .requests
        .lock()
        .map_err(|_| "助手运行正忙")?
        .start_scoped(&owner, &check)?;
    let result = async {
        let url = service_endpoint(&config.config.endpoint, "audio/transcriptions")?;
        let boundary = format!("tano-voice-{}", uuid::Uuid::new_v4().simple());
        let file_name = request.file_name.as_deref().unwrap_or("voice.webm");
        let model = request
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("whisper-1");
        let body = build_transcription_multipart(
            &boundary,
            &audio_bytes,
            &request.mime_type,
            file_name,
            model,
            request.language.as_deref(),
        );
        let http_request = authenticate(
            http_client(Duration::from_secs(60))?
                .post(url)
                .header(
                    reqwest::header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body),
            &config,
        )?;
        let mut response = tokio::select! {
            _ = cancelled.changed() => return Err("已取消语音转录".into()),
            response = http_request.send() => response.map_err(|_| "语音转录请求失败或超时，请检查网络与服务地址")?,
        };
        if !response.status().is_success() {
            return Err(match response.status().as_u16() {
                401 | 403 => "API 密钥无效或无权访问语音转录接口".into(),
                404 | 405 | 501 => "当前模型服务不支持 /audio/transcriptions 语音转录接口".into(),
                429 => "语音转录服务限流或额度不足，请稍后重试".into(),
                status => format!("语音转录返回 HTTP {status}"),
            });
        }
        let mut bytes = Vec::new();
        loop {
            let chunk = tokio::select! {
                _ = cancelled.changed() => return Err("已取消语音转录".into()),
                chunk = response.chunk() => chunk.map_err(|_| "语音转录响应中断或超时")?,
            };
            let Some(chunk) = chunk else { break };
            if bytes.len() + chunk.len() > 1_000_000 {
                return Err("语音转录响应超过大小限制".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        parse_transcription_response(&bytes)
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
