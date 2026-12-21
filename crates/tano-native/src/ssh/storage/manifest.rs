// SPDX-License-Identifier: Apache-2.0
use super::*;

pub async fn existing_workspace_identity(
    transport: &dyn RemoteTransport,
    root: &str,
) -> Result<Option<String>, String> {
    let tano_dir = join_remote_posix(root, ".tano").map_err(|e| e.to_string())?;
    let Some(dir_stat) = transport
        .lstat(&tano_dir)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    if dir_stat.is_symlink || !dir_stat.is_dir {
        return Err(NativeError::SymlinkEscape(".tano 必须是普通文件夹，不能是符号链接").into());
    }
    let config_path = join_remote_posix(root, ".tano/config.json").map_err(|e| e.to_string())?;
    let Some(cfg_stat) = transport
        .lstat(&config_path)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Err(
            NativeError::NotFound(".tano/config.json 缺失，已停止打开，未改动远端文件").into(),
        );
    };
    if cfg_stat.is_symlink || !cfg_stat.is_file {
        return Err(
            NativeError::SymlinkEscape("工作空间配置必须是普通文件，不能是符号链接").into(),
        );
    }
    let (bytes, _) = transport
        .read_bytes(&config_path, 262_144)
        .await
        .map_err(|e| e.to_string())?;
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| format!("工作空间配置损坏：{e}"))?;
    if value
        .get("format")
        .is_some_and(|format| format.as_u64() != Some(1))
    {
        return Err(NativeError::UnsupportedFormat(
            "此远端工作区的数据格式不受当前版本支持，请升级 Tano；已停止打开和写入，原文件已保留",
        )
        .into());
    }
    let id = value
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or(NativeError::UnsupportedFormat("工作空间配置缺少 id"))?;
    uuid::Uuid::parse_str(id)
        .map_err(|_| NativeError::UnsupportedFormat("工作空间 id 必须是 UUID"))?;
    Ok(Some(id.to_owned()))
}

pub async fn assert_workspace_identity(
    transport: &dyn RemoteTransport,
    root: &str,
    expected_id: &str,
) -> Result<(), String> {
    match existing_workspace_identity(transport, root).await? {
        Some(id) if id == expected_id => Ok(()),
        _ => Err(NativeError::WorkspaceSwitched(
            "远端工作区身份已丢失或改变，已停止写入；请检查 .tano 数据",
        )
        .into()),
    }
}

pub async fn ensure_workspace_identity(
    transport: &dyn RemoteTransport,
    root: &str,
) -> Result<(String, bool), String> {
    if let Some(existing) = existing_workspace_identity(transport, root).await? {
        return Ok((existing, false));
    }
    let tano_dir = join_remote_posix(root, ".tano").map_err(|e| e.to_string())?;
    transport
        .mkdir(&tano_dir)
        .await
        .map_err(|e| format!("无法在远端创建 .tano 目录：{e}"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    let content = serde_json::to_string_pretty(&serde_json::json!({
        "id": id,
        "format": 1,
        "name": "Tano",
        "createdAt": created_at,
    }))
    .map_err(|e| e.to_string())?;
    let config_path = join_remote_posix(root, ".tano/config.json").map_err(|e| e.to_string())?;
    transport
        .write_atomic_replace(&config_path, content.as_bytes())
        .await
        .map_err(|e| format!("无法在远端写入 .tano/config.json：{e}"))?;
    Ok((id, true))
}

pub async fn read_manifest(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
) -> Result<Option<IdentityManifest>, String> {
    let manifest_path =
        join_remote_posix(root, ".tano/identities.json").map_err(|e| e.to_string())?;
    let Some(stat) = transport
        .lstat(&manifest_path)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    if !stat.is_file || stat.is_symlink || stat.size > MAX_MANIFEST_BYTES {
        return Err("远端工作区身份清单必须是不超过 16 MiB 的普通文件".into());
    }
    let (bytes, _) = transport
        .read_bytes(&manifest_path, MAX_MANIFEST_BYTES)
        .await
        .map_err(|e| e.to_string())?;
    let manifest: IdentityManifest = serde_json::from_slice(&bytes)
        .map_err(|e| format!("远端工作区身份清单损坏，原文件已保留：{e}"))?;
    identity_manifest::validate(&manifest, workspace_id)?;
    Ok(Some(manifest))
}

pub(super) fn hydrate_manifest_tx(
    tx: &Transaction,
    manifest: &IdentityManifest,
    workspace_id: &str,
) -> Result<(), String> {
    for reserved in &manifest.reserved_ids {
        claim_reference_id(tx, workspace_id, reserved)?;
    }
    for file in &manifest.files {
        claim_reference_id(tx, workspace_id, &file.id)?;
        let existing: Option<(String, i64, i64)> = tx
            .query_row(
                "SELECT id, version, deleted FROM files WHERE workspace_id=?1 AND path=?2",
                params![workspace_id, file.path],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .ok();
        let should_apply = match existing {
            None => true,
            Some((old_id, old_ver, _)) => old_id != file.id || file.version > old_ver,
        };
        if should_apply {
            tx.execute(
                "INSERT INTO files (workspace_id, path, id, hash, version, deleted, native_key)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, '')
                 ON CONFLICT(workspace_id, path) DO UPDATE SET
                   id=excluded.id, hash=excluded.hash, version=excluded.version, deleted=excluded.deleted",
                params![
                    workspace_id,
                    file.path,
                    file.id,
                    file.hash,
                    file.version,
                    i64::from(file.deleted)
                ],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub(super) fn build_manifest_from_tx(
    tx: &Transaction,
    workspace_id: &str,
    previous: Option<&IdentityManifest>,
) -> Result<IdentityManifest, String> {
    let mut files = Vec::new();
    {
        let mut stmt = tx
            .prepare(
                "SELECT path, id, hash, version, deleted FROM files WHERE workspace_id=?1 ORDER BY path",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([workspace_id], |row| {
                Ok(IdentityFile {
                    path: row.get(0)?,
                    id: row.get(1)?,
                    hash: row.get(2)?,
                    version: row.get(3)?,
                    deleted: row.get::<_, i64>(4)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let item = row.map_err(|e| e.to_string())?;
            if is_short_id(&item.id) {
                files.push(item);
            }
        }
    }
    let mut reserved_set: HashSet<String> = HashSet::new();
    {
        let mut stmt = tx
            .prepare("SELECT id FROM reference_ids WHERE workspace_id=?1 ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([workspace_id], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for row in rows {
            let id = row.map_err(|e| e.to_string())?;
            if is_short_id(&id) {
                reserved_set.insert(id);
            }
        }
    }
    for file in &files {
        reserved_set.insert(file.id.clone());
    }
    let mut reserved_ids: Vec<String> = reserved_set.into_iter().collect();
    reserved_ids.sort();

    let prev_rev = previous.map(|m| m.revision).unwrap_or(0);
    let unchanged = previous.is_some_and(|m| m.files == files && m.reserved_ids == reserved_ids);
    let revision = if unchanged && prev_rev > 0 {
        prev_rev
    } else {
        prev_rev.saturating_add(1).max(1)
    };
    let manifest = IdentityManifest {
        format: 1,
        workspace_id: workspace_id.to_owned(),
        revision,
        files,
        reserved_ids,
    };
    identity_manifest::validate(&manifest, workspace_id)?;
    Ok(manifest)
}

pub(super) async fn publish_manifest_if_changed(
    transport: &dyn RemoteTransport,
    root: &str,
    workspace_id: &str,
    previous: Option<&IdentityManifest>,
    next: &IdentityManifest,
) -> Result<(), String> {
    if previous.is_some_and(|prev| {
        prev.files == next.files
            && prev.reserved_ids == next.reserved_ids
            && prev.revision == next.revision
    }) {
        return Ok(());
    }
    assert_workspace_identity(transport, root, workspace_id).await?;
    let bytes = serde_json::to_vec_pretty(next).map_err(|e| e.to_string())?;
    let manifest_path =
        join_remote_posix(root, ".tano/identities.json").map_err(|e| e.to_string())?;
    transport
        .write_atomic_replace(&manifest_path, &bytes)
        .await
        .map_err(|e| format!("无法同步远端身份清单 .tano/identities.json：{e}"))?;
    Ok(())
}
