//! Personal calendar operations share the desktop metadata session and its lock.
use crate::{
    ipc::documents::BatchReadItem, storage, workspace::space_store, workspace_lock, AppState,
    SessionMode, PERSONAL_SPACE_ID,
};
use std::{collections::HashMap, path::PathBuf};
use tauri::Manager;

struct PersonalSpace {
    root: PathBuf,
    cache: PathBuf,
}

struct Plans<'a> {
    data: PathBuf,
    state: &'a AppState,
}

fn plans(app: &tauri::AppHandle) -> Result<Plans<'_>, String> {
    Ok(Plans {
        data: crate::app_data(app)?,
        state: app.state::<AppState>().inner(),
    })
}

impl Plans<'_> {
    fn with_space<T>(
        &self,
        run: impl FnOnce(&PersonalSpace) -> Result<T, String>,
    ) -> Result<T, String> {
        let guard = self.state.session.lock().map_err(|e| e.to_string())?;
        let cache = self.data.join("index.sqlite");
        let _lock;
        let root = if let Some(session) = guard.space_store() {
            crate::validate_local_session(session)?;
            session.root.clone()
        } else {
            _lock = workspace_lock::acquire(&self.data.join("locks"), space_store::LOCK_ID)?;
            space_store::ensure_space_store(&self.data, &cache)?
        };
        run(&PersonalSpace { root, cache })
    }
}
fn check_path(path: &str) -> Result<(), String> {
    SessionMode::SpaceStore.check_path(path)?;
    let id = path
        .strip_prefix(".tano/objects/")
        .and_then(|name| name.strip_suffix(".tano.json"))
        .ok_or("无效的个人事项路径")?;
    if id.len() != 6
        || !id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return Err("无效的个人事项 ID".into());
    }
    Ok(())
}
fn check_content(path: &str, content: &str) -> Result<(), String> {
    check_path(path)?;
    let value: serde_json::Value = serde_json::from_str(content).map_err(|e| e.to_string())?;
    let id = value["id"].as_str().ok_or("个人事项缺少 ID")?;
    if value["version"] != 1
        || value["type"] != "event"
        || path != format!(".tano/objects/{id}.tano.json")
        || !value["name"].is_string()
        || !value["description"].is_string()
        || !value["archived"].is_boolean()
        || !value["properties"].is_object()
    {
        return Err("个人计划仅支持有效的事件对象".into());
    }
    Ok(())
}
impl Plans<'_> {
    fn list(&self) -> Result<storage::Workspace, String> {
        self.with_space(|space| {
            let mut result = storage::scan_mode(
                &space.root,
                PERSONAL_SPACE_ID,
                &space.cache,
                SessionMode::SpaceStore,
            )?;
            result.files.retain(|file| check_path(&file.path).is_ok());
            result.name = "个人".into();
            Ok(result)
        })
    }
    fn read(&self, path: &str) -> Result<storage::Snapshot, String> {
        check_path(path)?;
        self.with_space(|space| storage::read(&storage::resolve_storage(&space.root, path, true)?))
    }
    fn read_batch(&self, paths: &[String]) -> Result<HashMap<String, BatchReadItem>, String> {
        if paths.is_empty() {
            return Ok(HashMap::new());
        }
        self.with_space(|space| {
            let results = storage::object_cache::read_batch_cached(
                &space.root,
                PERSONAL_SPACE_ID,
                &space.cache,
                paths,
                &|path| {
                    check_path(path)?;
                    storage::read(&storage::resolve_storage(&space.root, path, true)?)
                },
            )?;
            Ok(results
                .into_iter()
                .map(|(path, item)| (path, BatchReadItem::from_result(item)))
                .collect())
        })
    }
    fn reserve(&self, occupied: &[String]) -> Result<String, String> {
        self.with_space(|space| {
            storage::reserve_reference_id(&space.cache, PERSONAL_SPACE_ID, occupied)
        })
    }
    fn create(&self, path: &str, content: &str) -> Result<(), String> {
        check_content(path, content)?;
        self.with_space(|space| {
            let target = storage::ensure_file_parent(&space.root, path)?;
            let id = &path[".tano/objects/".len()..][..6];
            let db = storage::database(&space.cache)?;
            if db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM files WHERE id=?1 AND deleted=0)",
                    [id],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(|e| e.to_string())?
            {
                return Err("个人事项 ID 已被文件占用".into());
            }
            storage::claim_reference_id(&db, PERSONAL_SPACE_ID, id)?;
            storage::create(&target, content)
        })
    }
    fn write(
        &self,
        path: &str,
        content: &str,
        expected: &str,
    ) -> Result<storage::WriteResult, String> {
        check_content(path, content)?;
        self.with_space(|space| {
            let target = storage::resolve_storage(&space.root, path, false)?;
            if target.exists() {
                let current = storage::read(&target)?;
                if current.hash == expected {
                    check_content(path, &current.content)?;
                }
            }
            storage::write(&target, content, expected)
        })
    }
}

#[tauri::command(async)]
pub fn personal_plans_list(app: tauri::AppHandle) -> Result<storage::Workspace, String> {
    plans(&app)?.list()
}
#[tauri::command(async)]
pub fn personal_plans_read(
    app: tauri::AppHandle,
    path: String,
) -> Result<storage::Snapshot, String> {
    plans(&app)?.read(&path)
}
#[tauri::command]
pub(crate) async fn personal_plans_read_batch(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<HashMap<String, BatchReadItem>, String> {
    tauri::async_runtime::spawn_blocking(move || plans(&app)?.read_batch(&paths))
        .await
        .map_err(|e| format!("批量读取个人计划任务失败：{e}"))?
}
#[tauri::command(async)]
pub fn personal_plans_reserve(
    app: tauri::AppHandle,
    occupied: Vec<String>,
) -> Result<String, String> {
    plans(&app)?.reserve(&occupied)
}
#[tauri::command(async)]
pub fn personal_plans_create(
    app: tauri::AppHandle,
    path: String,
    content: String,
) -> Result<(), String> {
    plans(&app)?.create(&path, &content)
}
#[tauri::command(async)]
pub fn personal_plans_write(
    app: tauri::AppHandle,
    path: String,
    content: String,
    expected_hash: String,
) -> Result<storage::WriteResult, String> {
    plans(&app)?.write(&path, &content, &expected_hash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn personal_plans_uses_unified_space_store_and_migrates_legacy_personal_dir() {
        let data = tempfile::tempdir().unwrap();
        let plans = Plans {
            data: data.path().to_owned(),
            state: &AppState::default(),
        };
        let legacy = data.path().join("personal/.tano/objects");
        let target = data.path().join("unified-space/.tano/objects");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::write(legacy.join("abcdef.tano.json"), event("abcdef", "old")).unwrap();
        fs::write(legacy.join("123456.tano.json"), event("123456", "old")).unwrap();
        fs::write(target.join("123456.tano.json"), event("123456", "new")).unwrap();
        fs::write(target.parent().unwrap().join("plugins.tano.json"), "{}").unwrap();
        let db = storage::database(&data.path().join("index.sqlite")).unwrap();
        db.execute(
            "INSERT INTO files(workspace_id,path,id,hash) VALUES('mount','doc.md','ff0000','hash')",
            [],
        )
        .unwrap();
        fs::write(
            legacy.join("ff0000.tano.json"),
            event("ff0000", "collision"),
        )
        .unwrap();
        let space = plans.list().unwrap();
        let remap: String = db
            .query_row(
                "SELECT new_id FROM unified_id_remaps WHERE workspace_id=?1 AND old_id='ff0000'",
                [PERSONAL_SPACE_ID],
                |r| r.get(0),
            )
            .unwrap();
        assert_ne!(remap, "ff0000");
        let copied = fs::read_to_string(target.join(format!("{remap}.tano.json"))).unwrap();
        assert_eq!(copied, event(&remap, "collision"));
        assert_eq!(space.id, PERSONAL_SPACE_ID);
        assert_eq!(space.files.len(), 3);
        assert_eq!(
            fs::read(target.join("abcdef.tano.json")).unwrap(),
            fs::read(legacy.join("abcdef.tano.json")).unwrap()
        );
        assert_eq!(
            fs::read_to_string(target.join("123456.tano.json")).unwrap(),
            event("123456", "new")
        );
        assert!(data
            .path()
            .join("unified-space/.migrated-personal-v1")
            .is_file());
        fs::write(legacy.join("aaaaaa.tano.json"), event("aaaaaa", "late")).unwrap();
        let db = storage::database(&data.path().join("index.sqlite")).unwrap();
        assert!(!storage::claim_reference_id(&db, PERSONAL_SPACE_ID, "abcdef").unwrap());
        let id = plans.reserve(&["000001".into()]).unwrap();
        assert!(!["abcdef", "123456", "000001"].contains(&id.as_str()));
        let path = format!(".tano/objects/{id}.tano.json");
        plans.create(&path, &event(&id, "created")).unwrap();
        let before = plans.read(&path).unwrap();
        plans
            .write(&path, &event(&id, "saved"), &before.hash)
            .unwrap();
        assert_eq!(
            fs::read_to_string(data.path().join("unified-space").join(&path)).unwrap(),
            event(&id, "saved")
        );
        assert!(!data.path().join("personal").join(path).exists());
        assert_eq!(plans.list().unwrap().files.len(), 4);
        assert!(!data.path().join("personal-index.sqlite").exists());
    }

    fn event(id: &str, name: &str) -> String {
        serde_json::json!({"version":1,"id":id,"type":"event","name":name,"description":"","archived":false,"properties":{"checkable":true}}).to_string()
    }
    #[test]
    fn persists_independently_and_rejects_stale_writes_and_path_escape() {
        let data = tempfile::tempdir().unwrap();
        let plans = Plans {
            data: data.path().to_owned(),
            state: &AppState::default(),
        };
        let workspace = tempfile::tempdir().unwrap();
        let first = plans.list().unwrap();
        let id = plans.reserve(&[]).unwrap();
        let path = format!(".tano/objects/{id}.tano.json");
        plans.create(&path, &event(&id, "个人事项")).unwrap();
        let before = plans.read(&path).unwrap();
        fs::write(
            data.path().join("unified-space").join(&path),
            event(&id, "外部修改"),
        )
        .unwrap();
        assert!(matches!(
            plans
                .write(&path, &event(&id, "本次修改"), &before.hash)
                .unwrap(),
            storage::WriteResult::Conflict { .. }
        ));
        assert_eq!(plans.read(&path).unwrap().content, event(&id, "外部修改"));
        let current = plans.read(&path).unwrap();
        assert!(matches!(
            plans
                .write(&path, &event(&id, "保存"), &current.hash)
                .unwrap(),
            storage::WriteResult::Saved { .. }
        ));
        assert_eq!(plans.list().unwrap().id, first.id);
        assert!(plans
            .list()
            .unwrap()
            .files
            .iter()
            .any(|entry| entry.path == path));
        assert!(!workspace.path().join(".tano").exists());
        assert!(plans.create(&path, &event(&id, "覆盖")).is_err());
        assert!(plans.read("../outside").is_err());
        assert!(plans.create(".tano/config.json", "{}").is_err());
        assert!(plans
            .create(".tano/objects/000001.tano.json", &event(&id, "错位"))
            .is_err());
        assert!(!data.path().join("personal").exists());
    }
    #[test]
    fn does_not_follow_an_objects_directory_symlink() {
        let data = tempfile::tempdir().unwrap();
        let plans = Plans {
            data: data.path().to_owned(),
            state: &AppState::default(),
        };
        let outside = tempfile::tempdir().unwrap();
        plans.list().unwrap();
        let target = data.path().join("unified-space/.tano/objects");
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), &target).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(outside.path(), &target).is_err() {
            return;
        }
        assert!(plans
            .create(".tano/objects/000001.tano.json", &event("000001", "外部"))
            .is_err());
        assert!(!outside.path().join("000001.tano.json").exists());
    }
}
