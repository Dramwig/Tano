// SPDX-License-Identifier: Apache-2.0
use super::*;

pub async fn remote_import_attachment(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    name: &str,
    bytes: &[u8],
    require_image: bool,
) -> Result<assets::ImportedAsset, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    if bytes.len() as u64 > MAX_ASSET_BYTES {
        return Err("附件不能超过 50 MiB".into());
    }
    let image = assets::image_type(bytes);
    if require_image && image.is_none() {
        return Err("图片支持 PNG、JPEG、GIF 和 WebP；SVG 等格式请作为附件导入".into());
    }
    let basename = name.rsplit(['/', '\\']).next().unwrap_or("attachment");
    let (stem, extension) = basename.rsplit_once('.').unwrap_or((basename, ""));
    let stem: String = stem
        .chars()
        .filter(|c| !c.is_control() && !"<>:\"/\\|?*.".contains(*c))
        .take(40)
        .collect::<String>()
        .trim()
        .into();
    let extension = image.map(|(_, ext)| ext.to_owned()).unwrap_or_else(|| {
        extension
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(12)
            .collect()
    });
    let assets_dir = ensure_no_symlink_chain(transport, root, "assets").await?;
    match transport
        .lstat(&assets_dir)
        .await
        .map_err(|e| e.to_string())?
    {
        Some(stat) if stat.is_dir && !stat.is_symlink => {}
        Some(_) => return Err("assets 已存在且不是文件夹".into()),
        None => transport
            .mkdir(&assets_dir)
            .await
            .map_err(|e| e.to_string())?,
    }
    let filename = format!(
        "{}-{}{}",
        if stem.is_empty() { "attachment" } else { &stem },
        uuid::Uuid::new_v4(),
        if extension.is_empty() {
            String::new()
        } else {
            format!(".{extension}")
        }
    );
    let relative = format!("assets/{filename}");
    transport
        .write_atomic_checked(root, &relative, bytes, None)
        .await
        .map_err(|e| e.to_string())?;
    Ok(assets::ImportedAsset::new(
        relative,
        basename.into(),
        image.is_some(),
    ))
}

pub async fn remote_read_attachment(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
) -> Result<Vec<u8>, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    storage::validate_relative_path(relative, false)?;
    let full = ensure_no_symlink_chain(transport, root, relative).await?;
    let (bytes, _) = transport
        .read_bytes(&full, MAX_ASSET_BYTES)
        .await
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}

pub async fn remote_write_spreadsheet(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
    bytes: &[u8],
    expected_hash: &str,
    local_backups: &Path,
) -> Result<String, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    storage::validate_relative_path(relative, false)?;
    let ext = Path::new(relative)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(ext.as_str(), "xls" | "xlsx") || bytes.len() as u64 > MAX_ASSET_BYTES {
        return Err("仅支持保存 50 MiB 以内的 Excel 工作簿".into());
    }
    if !(ext == "xlsx" && bytes.starts_with(b"PK\x03\x04")
        || ext == "xls" && bytes.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"))
    {
        return Err("工作簿内容与扩展名不符".into());
    }
    let original = remote_read_attachment(transport, root, workspace_id, relative).await?;
    if hash(&original) != expected_hash {
        return Err("远端工作簿已被外部修改，本地草稿已保留；请重新打开后处理冲突".into());
    }
    std::fs::create_dir_all(local_backups).map_err(|e| e.to_string())?;
    let backup = local_backups.join(format!("{}.{}", uuid::Uuid::new_v4(), ext));
    storage::create_atomic(&backup, &original)?;

    match transport
        .write_atomic_checked(root, relative, bytes, Some(expected_hash))
        .await
        .map_err(|e| e.to_string())?
    {
        RemoteWriteCheckOutcome::Saved { .. } => Ok(backup.to_string_lossy().into_owned()),
        RemoteWriteCheckOutcome::Conflict { .. } => {
            Err("远端工作簿已被外部修改，本地草稿与原文件备份已保留".into())
        }
        RemoteWriteCheckOutcome::Missing => Err("远端工作簿已被移除，本地备份已保留".into()),
    }
}

pub async fn remote_respond_asset(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    cache: &Mutex<AssetCache>,
    request: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let result = async {
        if request.method() != "GET" {
            return Err(StatusCode::METHOD_NOT_ALLOWED);
        }
        let decoded =
            percent_encoding::percent_decode_str(request.uri().path().trim_start_matches('/'))
                .decode_utf8()
                .map_err(|_| StatusCode::BAD_REQUEST)?;
        let (id, path) = decoded.split_once('/').ok_or(StatusCode::BAD_REQUEST)?;
        if id != workspace_id {
            return Err(StatusCode::NOT_FOUND);
        }
        if storage::validate_relative_path(path, false).is_err() {
            return Err(StatusCode::NOT_FOUND);
        }
        let cache_key = format!(
            "{workspace_id}:{path}:{}",
            request.uri().query().unwrap_or("")
        );
        let bytes = if let Some(hit) = cache.lock().ok().and_then(|mut c| c.get(&cache_key)) {
            hit
        } else {
            let full = ensure_no_symlink_chain(transport, root, path)
                .await
                .map_err(|_| StatusCode::NOT_FOUND)?;
            let (data, _) = transport
                .read_bytes(&full, MAX_ASSET_BYTES)
                .await
                .map_err(|_| StatusCode::NOT_FOUND)?;
            if let Ok(mut guard) = cache.lock() {
                guard.insert(cache_key, data.clone());
            }
            data
        };
        let (mime, _) = assets::image_type(&bytes).ok_or(StatusCode::UNSUPPORTED_MEDIA_TYPE)?;
        Ok((mime, bytes))
    }
    .await;

    let (status, mime, bytes) = match result {
        Ok((mime, bytes)) => (StatusCode::OK, mime, bytes),
        Err(status) => (status, "text/plain", b"Image unavailable".to_vec()),
    };
    let mut response = Response::builder()
        .status(status)
        .header("Content-Type", mime)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .body(bytes)
        .expect("static response headers");
    if let Some(origin) = request.headers().get("Origin") {
        if origin
            .to_str()
            .ok()
            .and_then(|value| tauri::Url::parse(value).ok())
            .is_some_and(|url| {
                matches!(url.scheme(), "http" | "https" | "tauri")
                    && matches!(
                        url.host_str(),
                        Some("localhost" | "127.0.0.1" | "tauri.localhost")
                    )
            })
        {
            response
                .headers_mut()
                .insert("Access-Control-Allow-Origin", origin.clone());
            response
                .headers_mut()
                .insert("Vary", "Origin".parse().unwrap());
        }
    }
    response
}
