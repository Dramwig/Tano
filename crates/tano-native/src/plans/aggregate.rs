//! Read-only object loader for recent local workspaces participating in Home multi-workspace planning.
use crate::storage::{self, session as session_storage};
use serde::Serialize;
use std::{fs, path::Path};

const MAX_OBJECTS_PER_WORKSPACE: usize = 2000;
const MAX_OBJECT_BYTES: u64 = 512 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePlanObject {
    pub path: String,
    pub content: String,
    pub hash: String,
    pub modified: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePlansSnapshot {
    pub workspace_id: String,
    pub workspace_name: String,
    pub workspace_path: String,
    pub objects: Vec<WorkspacePlanObject>,
}

fn read_workspace_objects(root: &Path) -> Result<Vec<WorkspacePlanObject>, String> {
    let canonical_root = fs::canonicalize(root).map_err(|_| "工作区目录不可访问")?;
    let tano_dir = canonical_root.join(".tano");
    let Ok(tano_meta) = fs::symlink_metadata(&tano_dir) else {
        return Ok(Vec::new());
    };
    if tano_meta.file_type().is_symlink() || !tano_meta.is_dir() {
        return Ok(Vec::new());
    }
    let objects_dir = tano_dir.join("objects");
    let Ok(objects_meta) = fs::symlink_metadata(&objects_dir) else {
        return Ok(Vec::new());
    };
    if objects_meta.file_type().is_symlink() || !objects_meta.is_dir() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(&objects_dir).map_err(|_| "无法读取工作区计划对象")?;
    let mut items = Vec::new();
    for entry in entries.flatten() {
        if items.len() >= MAX_OBJECTS_PER_WORKSPACE {
            break;
        }
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !name_str.ends_with(".tano.json") {
            continue;
        }
        let rel = format!(".tano/objects/{name_str}");
        let Ok(resolved) = storage::resolve_storage(&canonical_root, &rel, true) else {
            continue;
        };
        let Ok(meta) = fs::metadata(&resolved) else {
            continue;
        };
        if !meta.is_file() || meta.len() > MAX_OBJECT_BYTES {
            continue;
        }
        if let Ok(snapshot) = storage::read(&resolved) {
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            items.push(WorkspacePlanObject {
                path: rel,
                content: snapshot.content,
                hash: snapshot.hash,
                modified,
            });
        }
    }
    Ok(items)
}

#[tauri::command]
pub async fn workspace_plans_read_recent(
    app: tauri::AppHandle,
    workspace_id: String,
) -> Result<WorkspacePlansSnapshot, String> {
    let cache = crate::cache_path(&app)?;
    let data = crate::app_data(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let space = crate::workspace::space_store::root(&data)?;
        if workspace_id == crate::PERSONAL_SPACE_ID {
            return Ok(WorkspacePlansSnapshot {
                workspace_id,
                workspace_name: "我的空间".into(),
                workspace_path: storage::display_path(&space),
                objects: read_workspace_objects(&space)?,
            });
        }
        let recent = session_storage::recent(&cache)?;
        let entry = recent
            .into_iter()
            .find(|item| item.id == workspace_id && Path::new(&item.path).is_absolute())
            .ok_or_else(|| "未找到对应的本地工作区".to_string())?;
        let mut objects = read_workspace_objects(Path::new(&entry.path))?;
        if space.is_dir() {
            // The active unified workspace already contributes these records.
            objects.retain(|object| storage::resolve_storage(&space, &object.path, true).is_err());
        }
        Ok(WorkspacePlansSnapshot {
            workspace_id: entry.id,
            workspace_name: entry.name,
            workspace_path: entry.path,
            objects,
        })
    })
    .await
    .map_err(|e| format!("读取工作区计划失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_tano_object_files_and_handles_missing_dir() {
        let dir =
            std::env::temp_dir().join(format!("tano-aggregate-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        assert!(read_workspace_objects(&dir).unwrap().is_empty());

        let objects = dir.join(".tano").join("objects");
        fs::create_dir_all(&objects).unwrap();
        fs::write(
            objects.join("a00001.tano.json"),
            r#"{"version":1,"id":"a00001","type":"event","name":"里程碑","description":"","archived":false,"properties":{"date":"2026-11-30"}}"#,
        )
        .unwrap();
        fs::write(objects.join("notes.md"), "ignored").unwrap();

        let loaded = read_workspace_objects(&dir).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].path, ".tano/objects/a00001.tano.json");
        assert!(loaded[0].content.contains("里程碑"));

        let _ = fs::remove_dir_all(&dir);
    }
}
