use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowDescriptor {
    pub label: String,
    pub title: String,
    pub focused: bool,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSnapshotPayload {
    pub window_label: String,
    pub mime: String,
    pub base64: String,
}

#[tauri::command]
pub fn window_list_descriptors(app: AppHandle) -> Result<Vec<WindowDescriptor>, String> {
    let mut windows = Vec::new();
    for (label, win) in app.webview_windows() {
        let title = win.title().unwrap_or_else(|_| label.clone());
        let focused = win.is_focused().unwrap_or(false);
        let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
        let size = win
            .inner_size()
            .map(|s| {
                (
                    ((s.width as f64) / scale).round() as u32,
                    ((s.height as f64) / scale).round() as u32,
                )
            })
            .unwrap_or((0, 0));
        windows.push(WindowDescriptor {
            label,
            title,
            focused,
            width: size.0,
            height: size.1,
        });
    }
    windows.sort_by(|a, b| a.label.cmp(&b.label));
    Ok(windows)
}

#[tauri::command]
pub async fn window_capture_snapshot(
    app: AppHandle,
    window: WebviewWindow,
    window_label: Option<String>,
) -> Result<WindowSnapshotPayload, String> {
    let target = match window_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(label) => app
            .get_webview_window(label)
            .ok_or_else(|| format!("未找到指定窗口「{label}」"))?,
        None => window,
    };
    let resolved_label = target.label().to_owned();

    #[cfg(windows)]
    {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        target
            .with_webview(move |webview| {
                if let Err(error) = windows_capture::capture_png(webview, sender) {
                    eprintln!("Window capture failed: {error}");
                }
            })
            .map_err(|error| error.to_string())?;
        let png_bytes = receiver
            .await
            .map_err(|_| "窗口画面截取未完成".to_string())??;
        return Ok(WindowSnapshotPayload {
            window_label: resolved_label,
            mime: "image/png".into(),
            base64: STANDARD.encode(png_bytes),
        });
    }

    #[cfg(not(windows))]
    {
        let _ = resolved_label;
        Err("当前平台暂不支持原生 WebView 画面截取".into())
    }
}

#[cfg(windows)]
mod windows_capture {
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::Win32::System::Com::{
        IStream, StructuredStorage::CreateStreamOnHGlobal, STATFLAG_NONAME, STATSTG,
        STREAM_SEEK_SET,
    };

    unsafe fn read_stream_bytes(stream: &IStream) -> Result<Vec<u8>, String> {
        unsafe {
            let mut stat = STATSTG::default();
            stream
                .Stat(&mut stat, STATFLAG_NONAME)
                .map_err(|error| error.to_string())?;
            if stat.cbSize > 32 * 1024 * 1024 {
                return Err("窗口截图体积超过上限".into());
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
                    return Err("窗口截图数据不完整".into());
                }
                offset += read as usize;
            }
            Ok(bytes)
        }
    }

    pub fn capture_png(
        webview: tauri::webview::PlatformWebview,
        sender: tokio::sync::oneshot::Sender<Result<Vec<u8>, String>>,
    ) -> windows::core::Result<()> {
        unsafe {
            let view = webview.controller().CoreWebView2()?;
            let stream = CreateStreamOnHGlobal(Default::default(), true)?;
            let stream_for_read = stream.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                let output = result
                    .map_err(|error| error.to_string())
                    .and_then(|_| read_stream_bytes(&stream_for_read));
                let _ = sender.send(output);
                Ok(())
            }));
            view.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &handler,
            )
        }
    }
}
