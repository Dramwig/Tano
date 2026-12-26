// SPDX-License-Identifier: Apache-2.0
//! Desktop space metadata lives in app data. Legacy projects are read-only sources.
use crate::{session_storage, storage, SessionMode, PERSONAL_SPACE_ID};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};

pub(crate) const LOCK_ID: &str = "752d9ab2-078b-47ea-b88f-797617ec73db";
const MARKER: &str = ".migrated-v1";

pub(crate) fn root(data: &Path) -> Result<PathBuf, String> {
    let data = data.canonicalize().map_err(|e| e.to_string())?;
    storage::resolve(&data, "unified-space", false)
}

pub(crate) fn init_space_store(
    data: &Path,
    cache: &Path,
) -> Result<(PathBuf, storage::Workspace), String> {
    let root = ensure_space_store(data, cache)?;
    let workspace = storage::scan_mode(&root, PERSONAL_SPACE_ID, cache, SessionMode::SpaceStore)?;
    Ok((root, workspace))
}

pub(crate) fn ensure_space_store(data: &Path, cache: &Path) -> Result<PathBuf, String> {
    let root = root(data)?;
    for dir in [&root, &root.join(".tano")] {
        if !dir.exists() {
            fs::create_dir(dir).map_err(|e| e.to_string())?;
        }
        if !storage::plain_directory(dir) {
            return Err("个人空间目录必须是普通文件夹".into());
        }
    }
    let marker = root.join(MARKER);
    if !marker.exists() {
        // Newest recent root wins a path conflict. Never replace any existing destination.
        for (id, source) in session_storage::recent_local_roots(cache)? {
            if !source.is_absolute()
                || !storage::plain_directory(&source)
                || !storage::plain_directory(&source.join(".tano"))
                || uuid::Uuid::parse_str(&id).is_err()
            {
                continue;
            }
            let source = source.canonicalize().map_err(|e| e.to_string())?;
            if source == root {
                continue;
            }
            let remaps = adopt(cache, &source, &id)?;
            copy_portable(&source, &root, ".tano", &id, &remaps, &mut 0)?;
        }
        storage::create_atomic(&marker, b"1")?;
    }
    let marker = root.join(".migrated-personal-v1");
    if !marker.exists() {
        migrate_personal(data, &root, cache)?;
        storage::create_atomic(&marker, b"1")?;
    }
    Ok(root)
}

// The legacy calendar has its own ID namespace. Keep originals intact and
// persist any file-ID collision remap before copying so a retry uses the same ID.
fn migrate_personal(data: &Path, root: &Path, cache: &Path) -> Result<(), String> {
    let source = data.join("personal");
    let objects = source.join(".tano/objects");
    for dir in [&source, &source.join(".tano"), &objects] {
        match fs::symlink_metadata(dir) {
            Ok(m) if m.is_dir() && !storage::is_link(&m) => (),
            Ok(_) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.to_string()),
        }
    }
    let source = source.canonicalize().map_err(|e| e.to_string())?;
    let mut db = storage::database(cache)?;
    for (i, entry) in fs::read_dir(objects)
        .map_err(|e| e.to_string())?
        .enumerate()
    {
        if i >= storage::MAX_WORKSPACE_ENTRIES {
            return Err("旧个人计划条目过多，已停止迁移".into());
        }
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|n| n.strip_suffix(".tano.json"))
            .filter(|id| storage::is_short_id(id))
        else {
            continue;
        };
        let meta = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
        if !meta.is_file() || storage::is_link(&meta) {
            continue;
        }
        let path = format!(".tano/objects/{id}.tano.json");
        let mut bytes = storage::read_bounded(
            &storage::resolve_storage(&source, &path, true)?,
            storage::MAX_DOCUMENT_BYTES as usize,
        )?;
        let Ok(mut event) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
            continue;
        };
        if event["type"] != "event" || event["id"] != id {
            continue;
        }
        let mut target = storage::ensure_file_parent(root, &path)?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        storage::claim_reference_id(&tx, PERSONAL_SPACE_ID, id)?;
        let collision: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM files WHERE id=?1 AND deleted=0)",
                [id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if collision && !target.exists() {
            use rusqlite::OptionalExtension;
            let mapped: Option<String> = tx
                .query_row(
                    "SELECT new_id FROM unified_id_remaps WHERE workspace_id=?1 AND old_id=?2",
                    [PERSONAL_SPACE_ID, id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let mapped = match mapped {
                Some(id) => id,
                None => {
                    let new_id = storage::allocate_global_reference_id(&tx, PERSONAL_SPACE_ID)?;
                    tx.execute(
                        "INSERT INTO unified_id_remaps VALUES(?1,?2,?3)",
                        [PERSONAL_SPACE_ID, id, &new_id],
                    )
                    .map_err(|e| e.to_string())?;
                    new_id
                }
            };
            target =
                storage::ensure_file_parent(root, &format!(".tano/objects/{mapped}.tano.json"))?;
            event["id"] = mapped.into();
            bytes = serde_json::to_vec(&event).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        if !target.exists() {
            storage::create_atomic(&target, &bytes)?;
        }
    }
    Ok(())
}

fn adopt(cache: &Path, source: &Path, id: &str) -> Result<HashMap<String, String>, String> {
    let mut db = storage::database(cache)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    storage::adopt_mount(&tx, source, id)?;
    tx.commit().map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare("SELECT old_id,new_id FROM unified_id_remaps WHERE workspace_id=?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

fn copy_portable(
    source: &Path,
    root: &Path,
    dir: &str,
    workspace: &str,
    remaps: &HashMap<String, String>,
    count: &mut usize,
) -> Result<(), String> {
    for item in fs::read_dir(source.join(dir)).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        if dir == ".tano"
            && !matches!(
                name.as_str(),
                "objects"
                    | "views"
                    | "templates"
                    | "document-layout"
                    | "annotations"
                    | "discussions"
                    | "suggestions"
                    | "files"
                    | "tables"
                    | "rules"
                    | "conflicts"
                    | "plugins.tano.json"
                    | "relations.tano-relations.json"
                    | "folders.tano.json"
            )
        {
            continue;
        }
        let path = format!("{dir}/{name}");
        if storage::validate_relative_path(&path, true).is_err() {
            continue;
        }
        let meta = fs::symlink_metadata(item.path()).map_err(|e| e.to_string())?;
        if storage::is_link(&meta) {
            continue;
        }
        *count += 1;
        if *count > storage::MAX_WORKSPACE_ENTRIES {
            return Err("旧空间数据条目过多，已停止迁移".into());
        }
        if meta.is_dir() && storage::is_workspace_data_directory(&path) {
            copy_portable(source, root, &path, workspace, remaps, count)?;
        } else if meta.is_file() && storage::is_workspace_data_path(&path) {
            let mut target_path = path.clone();
            if matches!(
                dir,
                ".tano/document-layout"
                    | ".tano/annotations"
                    | ".tano/discussions"
                    | ".tano/suggestions"
                    | ".tano/files"
                    | ".tano/tables"
            ) {
                if let Some(new_id) = name
                    .strip_suffix(".tano.json")
                    .and_then(|id| remaps.get(id))
                {
                    target_path = format!("{dir}/{new_id}.tano.json");
                }
            }
            let target = storage::ensure_file_parent(root, &target_path)?;
            if target.exists() {
                continue;
            }
            let file = storage::resolve_storage(source, &path, true)?;
            let mut bytes = storage::read_bounded(&file, storage::MAX_DOCUMENT_BYTES as usize)?;
            // The protocol verifies the enclosing file ID and, for suggestions,
            // the workspace. Leave arbitrary content and unrelated JSON untouched.
            if target_path != path || dir == ".tano/suggestions" {
                if let Ok(mut record) = serde_json::from_slice::<serde_json::Value>(&bytes) {
                    let mut changed = false;
                    if let Some(id) = record["fileId"].as_str() {
                        if name == format!("{id}.tano.json") {
                            if let Some(new_id) = remaps.get(id) {
                                record["fileId"] = new_id.clone().into();
                                changed = true;
                            }
                            if dir == ".tano/suggestions" && record["workspaceId"] == workspace {
                                record["workspaceId"] = PERSONAL_SPACE_ID.into();
                                changed = true;
                            }
                        }
                    }
                    if changed {
                        bytes = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
                    }
                }
            }
            storage::create_atomic(&target, &bytes)?;
        }
    }
    Ok(())
}
