// SPDX-License-Identifier: Apache-2.0
use super::manifest::publish_manifest_if_changed;
use super::*;

pub async fn remote_read_document(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
) -> Result<Snapshot, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    let is_code = validate_editable_relative(relative)?;
    let full = ensure_no_symlink_chain(transport, root, relative).await?;
    let limit = if is_code {
        MAX_CODE_BYTES
    } else {
        MAX_DOCUMENT_BYTES
    };
    let (bytes, stat) = transport
        .read_bytes(&full, limit)
        .await
        .map_err(|e| e.to_string())?;
    if is_code && bytes.contains(&0) {
        return Err(NativeError::UnsupportedFormat("检测到二进制文件，无法作为纯文本编辑").into());
    }
    let content = String::from_utf8(bytes.clone())
        .map_err(|_| NativeError::InvalidEncoding("文档必须使用 UTF-8 编码"))?;
    Ok(Snapshot::new(content, hash(&bytes), stat.modified_ms))
}

pub async fn remote_write_document(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
    content: &str,
    expected_hash: &str,
) -> Result<WriteResult, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    let is_code = validate_editable_relative(relative)?;
    let limit = if is_code {
        MAX_CODE_BYTES
    } else {
        MAX_DOCUMENT_BYTES
    };
    if content.len() as u64 > limit {
        return Err(NativeError::SizeLimit("文档超过大小限制").into());
    }
    if is_code && content.as_bytes().contains(&0) {
        return Err(NativeError::InvalidEncoding("纯文本内容不能包含空字节").into());
    }
    let outcome = transport
        .write_atomic_checked(root, relative, content.as_bytes(), Some(expected_hash))
        .await
        .map_err(|e| e.to_string())?;
    match outcome {
        RemoteWriteCheckOutcome::Missing => Ok(WriteResult::Missing),
        RemoteWriteCheckOutcome::Conflict {
            current_bytes,
            current_hash,
            modified_ms,
        } => {
            let disk_content = String::from_utf8(current_bytes)
                .map_err(|_| NativeError::InvalidEncoding("远端文件已不再是有效 UTF-8 文本"))?;
            Ok(WriteResult::Conflict {
                snapshot: Snapshot::new(disk_content, current_hash, modified_ms),
            })
        }
        RemoteWriteCheckOutcome::Saved { modified_ms } => Ok(WriteResult::Saved {
            snapshot: Snapshot::new(content.into(), hash(content.as_bytes()), modified_ms),
        }),
    }
}

pub async fn remote_create_document(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
    content: &str,
    create_parents: bool,
) -> Result<(), String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    if create_parents && (relative == ".tano" || relative.starts_with(".tano/")) {
        return Err(NativeError::InvalidPath("不能在 .tano 内部目录下自动创建文件夹").into());
    }
    let is_code = validate_editable_relative(relative)?;
    let limit = if is_code {
        MAX_CODE_BYTES
    } else {
        MAX_DOCUMENT_BYTES
    };
    if content.len() as u64 > limit {
        return Err(NativeError::SizeLimit("文档超过大小限制").into());
    }
    if is_workspace_data_path(relative) {
        let _ = ensure_remote_parent_dirs(transport, root, relative).await?;
    } else if create_parents {
        let parts: Vec<&str> = relative.split('/').collect();
        if parts.len().saturating_sub(1) > storage::MAX_DOCUMENT_PARENT_DEPTH {
            return Err(NativeError::InvalidPath("目标目录层级超过上限（最多 16 级）").into());
        }
        let _ = ensure_remote_parent_dirs(transport, root, relative).await?;
    } else {
        let _ = ensure_no_symlink_chain(transport, root, relative).await?;
        if let Some((parent, _)) = relative.rsplit_once('/') {
            let parent_abs = join_remote_posix(root, parent).map_err(|e| e.to_string())?;
            match transport
                .lstat(&parent_abs)
                .await
                .map_err(|e| e.to_string())?
            {
                Some(stat) if stat.is_dir && !stat.is_symlink => {}
                Some(stat) if stat.is_symlink => {
                    return Err(
                        NativeError::SymlinkEscape("为保护工作空间，不跟随远端符号链接").into(),
                    );
                }
                Some(_) => {
                    return Err(NativeError::InvalidPath("远端目标父路径不是文件夹").into());
                }
                None => {
                    return Err(NativeError::NotFound("目标文件夹不存在").into());
                }
            }
        }
    }
    transport
        .write_atomic_checked(root, relative, content.as_bytes(), None)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn remote_reserve_reference_id(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    cache: &Path,
    occupied: &[String],
) -> Result<String, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    let remote_manifest = read_manifest(transport, root, workspace_id).await?;
    let (allocated, next_manifest) = {
        let mut connection = database(cache)?;
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        if let Some(m) = &remote_manifest {
            hydrate_manifest_tx(&tx, m, workspace_id)?;
        }
        for id in occupied {
            if is_short_id(id) {
                claim_reference_id(&tx, workspace_id, id)?;
            }
        }
        let allocated = allocate_reference_id(&tx, workspace_id)?;
        let next = build_manifest_from_tx(&tx, workspace_id, remote_manifest.as_ref())?;
        tx.commit().map_err(|e| e.to_string())?;
        (allocated, next)
    };
    publish_manifest_if_changed(
        transport,
        root,
        workspace_id,
        remote_manifest.as_ref(),
        &next_manifest,
    )
    .await?;
    Ok(allocated)
}

pub async fn remote_create_agent_record(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    cache: &Path,
    relative: &str,
    content: &str,
) -> Result<(), String> {
    let object: serde_json::Value = serde_json::from_str(content).map_err(|_| "对象 JSON 无效")?;
    let id = object
        .get("id")
        .and_then(serde_json::Value::as_str)
        .ok_or("对象身份缺失")?;
    if !is_short_id(id)
        || !(relative == format!(".tano/objects/{id}.tano.json")
            || (!relative.starts_with('.') && relative.ends_with(".table.json")))
    {
        return Err(NativeError::InvalidPath("对象路径无效").into());
    }
    assert_workspace_identity(transport, root, workspace_id).await?;
    let target = ensure_remote_parent_dirs(transport, root, relative).await?;
    if transport
        .lstat(&target)
        .await
        .map_err(|e| e.to_string())?
        .is_some()
    {
        return Err(NativeError::AlreadyExists("对象路径已存在").into());
    }
    let remote_manifest = read_manifest(transport, root, workspace_id).await?;
    let next_manifest = {
        let mut connection = database(cache)?;
        let tx = connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        if let Some(m) = &remote_manifest {
            hydrate_manifest_tx(&tx, m, workspace_id)?;
        }
        if !claim_reference_id(&tx, workspace_id, id)? {
            return Err("对象 ID 已被使用或预留，请重新生成建议".into());
        }
        let next = build_manifest_from_tx(&tx, workspace_id, remote_manifest.as_ref())?;
        tx.commit().map_err(|e| e.to_string())?;
        next
    };
    publish_manifest_if_changed(
        transport,
        root,
        workspace_id,
        remote_manifest.as_ref(),
        &next_manifest,
    )
    .await?;
    transport
        .write_atomic_checked(root, relative, content.as_bytes(), None)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn remote_create_folder(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
) -> Result<(), String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    storage::validate_relative_path(relative, false)?;
    let target = ensure_no_symlink_chain(transport, root, relative).await?;
    transport.mkdir(&target).await.map_err(|e| e.to_string())
}

pub async fn remote_remove_empty_folder(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
) -> Result<(), String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    storage::validate_relative_path(relative, false)?;
    let target = ensure_no_symlink_chain(transport, root, relative).await?;
    let stat = transport
        .lstat(&target)
        .await
        .map_err(|e| e.to_string())?
        .ok_or(NativeError::NotFound("文件夹已不存在"))?;
    if stat.is_symlink {
        return Err(NativeError::SymlinkEscape("不能转换符号链接文件夹").into());
    }
    if !stat.is_dir {
        return Err(NativeError::InvalidPath("只能移除空文件夹").into());
    }
    transport.rmdir(&target).await.map_err(|e| e.to_string())
}

fn update_moved_paths_in_db(
    cache: &Path,
    workspace_id: &str,
    from: &str,
    to: &str,
    is_dir: bool,
) -> Result<(), String> {
    let mut conn = database(cache)?;
    let tx = conn
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if !is_dir {
        tx.execute(
            "UPDATE files SET path=?3 WHERE workspace_id=?1 AND path=?2",
            params![workspace_id, from, to],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE scan_fingerprints SET path=?3 WHERE workspace_id=?1 AND path=?2",
            params![workspace_id, from, to],
        )
        .ok();
    } else {
        let prefix = format!("{from}/");
        let rows: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT path FROM files WHERE workspace_id=?1 AND path LIKE ?2")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map(params![workspace_id, format!("{prefix}%")], |r| {
                    r.get::<_, String>(0)
                })
                .map_err(|e| e.to_string())?;
            mapped
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        for old_path in rows {
            if let Some(rest) = old_path.strip_prefix(&prefix) {
                let new_path = format!("{to}/{rest}");
                tx.execute(
                    "UPDATE files SET path=?3 WHERE workspace_id=?1 AND path=?2",
                    params![workspace_id, old_path, new_path],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn remote_move_entry(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    cache: &Path,
    from: &str,
    to: &str,
) -> Result<(), String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    storage::validate_relative_path(from, false)?;
    storage::validate_relative_path(to, false)?;
    if from == to || to.starts_with(&format!("{from}/")) {
        return Err("不能将文件夹移动到自身或子文件夹".into());
    }
    let src = ensure_no_symlink_chain(transport, root, from).await?;
    let dst = ensure_no_symlink_chain(transport, root, to).await?;
    let stat = transport
        .lstat(&src)
        .await
        .map_err(|e| e.to_string())?
        .ok_or(NativeError::NotFound("文件或文件夹已不存在"))?;
    transport
        .rename_noclobber(&src, &dst)
        .await
        .map_err(|e| e.to_string())?;
    let _ = update_moved_paths_in_db(cache, workspace_id, from, to, stat.is_dir);
    Ok(())
}

pub async fn remote_duplicate_entry(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
) -> Result<String, String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    storage::validate_relative_path(relative, false)?;
    let src = ensure_no_symlink_chain(transport, root, relative).await?;
    let stat = transport
        .lstat(&src)
        .await
        .map_err(|e| e.to_string())?
        .ok_or(NativeError::NotFound("文件已不存在"))?;
    if stat.is_dir {
        return Err("SSH 远程工作区暂仅支持复制单个文件".into());
    }
    let (bytes, _) = transport
        .read_bytes(&src, MAX_ASSET_BYTES)
        .await
        .map_err(|e| e.to_string())?;
    let (parent, name) = match relative.rsplit_once('/') {
        Some((p, n)) => (Some(p), n),
        None => (None, relative),
    };
    let (stem, ext) = if let Some(s) = name.strip_suffix(".table.json") {
        (s, ".table.json")
    } else if let Some((s, _e)) = name.rsplit_once('.') {
        (s, &name[s.len()..])
    } else {
        (name, "")
    };
    for index in 1..=200 {
        let suffix = if index == 1 {
            " 副本".to_owned()
        } else {
            format!(" 副本 {index}")
        };
        let candidate_name = format!("{stem}{suffix}{ext}");
        let candidate_rel = match parent {
            Some(p) => format!("{p}/{candidate_name}"),
            None => candidate_name,
        };
        let candidate_abs = ensure_no_symlink_chain(transport, root, &candidate_rel).await?;
        if transport
            .lstat(&candidate_abs)
            .await
            .map_err(|e| e.to_string())?
            .is_none()
        {
            transport
                .write_atomic_checked(root, &candidate_rel, &bytes, None)
                .await
                .map_err(|e| e.to_string())?;
            return Ok(candidate_rel);
        }
    }
    Err("无法生成可用的副本文件名".into())
}

pub async fn remote_remove_entry(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    relative: &str,
    trash_mode: RemoteTrashMode,
) -> Result<(), String> {
    assert_workspace_identity(transport, root, workspace_id).await?;
    let data_path = is_workspace_data_path(relative);
    storage::validate_relative_path(relative, data_path)?;
    let target = ensure_no_symlink_chain(transport, root, relative).await?;
    let stat = transport
        .lstat(&target)
        .await
        .map_err(|e| e.to_string())?
        .ok_or(NativeError::NotFound("文件或文件夹已不存在"))?;

    if trash_mode == RemoteTrashMode::RemoteTrash {
        if let Ok(home) = transport.home_dir().await {
            let trash_dir = format!("{home}/.tano/trash/{workspace_id}");
            if transport.mkdir_all(&trash_dir).await.is_ok() {
                let ts = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let base = relative.rsplit('/').next().unwrap_or("entry");
                let dest = format!(
                    "{trash_dir}/{ts}-{}-{}",
                    &uuid::Uuid::new_v4().simple().to_string()[..6],
                    base
                );
                if transport.rename_noclobber(&target, &dest).await.is_ok() {
                    return Ok(());
                }
            }
        }
    }

    if stat.is_dir {
        transport
            .remove_dir_recursive(&target)
            .await
            .map_err(|e| e.to_string())
    } else {
        transport
            .remove_file(&target)
            .await
            .map_err(|e| e.to_string())
    }
}

pub async fn remote_change_assistant_file(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    cache: &Path,
    request: &FileChangeRequest,
    trash_mode: RemoteTrashMode,
    object_delete: bool,
) -> Result<WriteResult, String> {
    if request.workspace_id != workspace_id {
        return Err("工作区已切换".into());
    }
    assert_workspace_identity(transport, root, workspace_id).await?;
    if object_delete {
        let name = request.path.strip_prefix(".tano/objects/");
        if request.destination.is_some()
            || !name.is_some_and(|n| !n.contains('/') && n.ends_with(".tano.json"))
        {
            return Err("对象删除路径无效".into());
        }
    } else {
        storage::validate_relative_path(&request.path, false)?;
        let p = Path::new(&request.path);
        if !(is_markdown(p) || storage::is_structured_doc(p)) {
            return Err("只能操作普通 Markdown 文档或数据表".into());
        }
    }

    // Verify stable file identity from local cache (synced with remote manifest).
    let expected_id: Option<String> = {
        let conn = database(cache)?;
        conn.query_row(
            "SELECT id FROM files WHERE workspace_id=?1 AND path=?2 AND deleted=0",
            params![workspace_id, request.path],
            |row| row.get(0),
        )
        .ok()
    };
    if expected_id.as_deref() != Some(request.file_id.as_str()) {
        return Err("文件身份已变化，请重新审阅".into());
    }

    let snapshot = match remote_read_document(transport, root, workspace_id, &request.path).await {
        Ok(s) => s,
        Err(_) => return Ok(WriteResult::Missing),
    };
    if snapshot.hash != request.expected_hash {
        return Ok(WriteResult::Conflict { snapshot });
    }

    if let Some(dest) = &request.destination {
        storage::validate_relative_path(dest, false)?;
        let src_p = Path::new(&request.path);
        let dst_p = Path::new(dest);
        if !(is_markdown(dst_p) || storage::is_structured_doc(dst_p))
            || storage::is_structured_doc(src_p) != storage::is_structured_doc(dst_p)
            || dest == &request.path
        {
            return Err("目标文档路径无效".into());
        }
        remote_move_entry(transport, root, workspace_id, cache, &request.path, dest).await?;
    } else {
        remote_remove_entry(transport, root, workspace_id, &request.path, trash_mode).await?;
    }
    Ok(WriteResult::Saved { snapshot })
}
