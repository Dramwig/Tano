use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};
use tauri::State;

fn database(path: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(path.parent().ok_or("机器人数据路径无效")?)
        .map_err(|_| "无法创建机器人数据目录")?;
    let db = Connection::open(path).map_err(|_| "无法打开机器人收件箱")?;
    db.busy_timeout(Duration::from_secs(5))
        .map_err(|_| "无法配置机器人收件箱")?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS inbox (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL);")
        .map_err(|_| "无法初始化机器人收件箱")?;
    Ok(db)
}

fn validate(inbox: &Value, workspace_id: &str) -> Result<u64, String> {
    if inbox.get("version").and_then(Value::as_u64) != Some(1)
        || inbox.get("workspaceId").and_then(Value::as_str) != Some(workspace_id)
        || inbox
            .get("bindings")
            .and_then(Value::as_array)
            .is_none_or(|v| v.len() > 1000)
        || inbox
            .get("tasks")
            .and_then(Value::as_array)
            .is_none_or(|v| v.len() > 10000)
        || serde_json::to_vec(inbox)
            .map_err(|_| "机器人收件箱无效")?
            .len()
            > 32_000_000
    {
        return Err("机器人收件箱身份或大小无效".into());
    }
    inbox
        .get("revision")
        .and_then(Value::as_u64)
        .filter(|revision| *revision <= 9_007_199_254_740_991)
        .ok_or_else(|| "机器人收件箱版本无效".into())
}

fn rewrite_workspace_id(inbox: &mut Value, from_workspace_id: &str, to_workspace_id: &str) {
    if from_workspace_id == to_workspace_id {
        return;
    }
    let Some(object) = inbox.as_object_mut() else {
        return;
    };
    if object.get("workspaceId").and_then(Value::as_str) == Some(from_workspace_id) {
        object.insert("workspaceId".into(), json!(to_workspace_id));
    }
    let Some(tasks) = object.get_mut("tasks").and_then(Value::as_array_mut) else {
        return;
    };
    for task in tasks {
        if let Some(event) = task.get_mut("event").and_then(Value::as_object_mut) {
            if event.get("workspaceId").and_then(Value::as_str) == Some(from_workspace_id) {
                event.insert("workspaceId".into(), json!(to_workspace_id));
            }
        }
    }
}

fn load_for(
    db: &Connection,
    canonical_workspace_id: &str,
    response_workspace_id: &str,
) -> Result<Value, String> {
    let row: Option<(u64, String)> = db
        .query_row("SELECT revision,data FROM inbox WHERE id=1", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()
        .map_err(|_| "无法读取机器人收件箱")?;
    let Some((revision, data)) = row else {
        return Ok(
            json!({"version":1,"workspaceId":response_workspace_id,"revision":0,"bindings":[],"tasks":[]}),
        );
    };
    let mut value = serde_json::from_str(&data).map_err(|_| "机器人收件箱损坏，原记录已保留")?;
    let stored_workspace_id =
        super::sessions::accepted_workspace_id(&value, canonical_workspace_id)
            .ok_or_else(|| "机器人收件箱身份或大小无效".to_string())?;
    if validate(&value, stored_workspace_id)? != revision {
        return Err("机器人收件箱版本损坏，原记录已保留".into());
    }
    rewrite_workspace_id(&mut value, stored_workspace_id, response_workspace_id);
    Ok(value)
}

#[cfg(test)]
fn load(db: &Connection, workspace_id: &str) -> Result<Value, String> {
    load_for(db, workspace_id, workspace_id)
}

fn save(db: &Connection, inbox: &Value, workspace_id: &str, expected: u64) -> Result<bool, String> {
    let revision = validate(inbox, workspace_id)?;
    if expected.checked_add(1) != Some(revision) {
        return Err("机器人收件箱版本无效".into());
    }
    let data = serde_json::to_string(inbox).map_err(|_| "机器人收件箱无效")?;
    let changed = if expected == 0 {
        db.execute(
            "INSERT OR IGNORE INTO inbox(id,revision,data) VALUES(1,?1,?2)",
            params![revision, data],
        )
    } else {
        db.execute(
            "UPDATE inbox SET revision=?1,data=?2 WHERE id=1 AND revision=?3",
            params![revision, data, expected],
        )
    }
    .map_err(|_| "无法保存机器人收件箱")?;
    Ok(changed == 1)
}

fn save_for(
    db: &Connection,
    mut inbox: Value,
    caller_workspace_id: &str,
    canonical_workspace_id: &str,
    expected: u64,
) -> Result<bool, String> {
    validate(&inbox, caller_workspace_id)?;
    rewrite_workspace_id(&mut inbox, caller_workspace_id, canonical_workspace_id);
    save(db, &inbox, canonical_workspace_id, expected)
}

#[tauri::command(async)]
pub fn assistant_inbox_load(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
) -> Result<Value, String> {
    let storage = super::session_storage(&app, &workspace_id, state)?;
    load_for(
        &database(&storage.directory.join("inbox.sqlite"))?,
        &storage.workspace_id,
        &workspace_id,
    )
}

#[tauri::command(async)]
pub fn assistant_inbox_save(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    inbox: Value,
    expected_revision: u64,
) -> Result<bool, String> {
    let workspace_id = inbox
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or("工作区身份无效")?
        .to_string();
    let storage = super::session_storage(&app, &workspace_id, state)?;
    save_for(
        &database(&storage.directory.join("inbox.sqlite"))?,
        inbox,
        &workspace_id,
        &storage.workspace_id,
        expected_revision,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inbox_compare_exchange_survives_reopen_and_rejects_stale_writers() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("inbox.sqlite");
        let first = database(&path).unwrap();
        let second = database(&path).unwrap();
        let mut value = load(&first, "workspace").unwrap();
        value["revision"] = json!(1);
        assert!(save(&first, &value, "workspace", 0).unwrap());
        assert!(!save(&second, &value, "workspace", 0).unwrap());
        value["revision"] = json!(2);
        assert!(save(&second, &value, "workspace", 1).unwrap());
        assert!(!save(&first, &value, "workspace", 1).unwrap());
        drop(first);
        drop(second);
        assert_eq!(
            load(&database(&path).unwrap(), "workspace").unwrap()["revision"],
            2
        );
        assert!(load(&database(&path).unwrap(), "other").is_err());
    }

    #[test]
    fn inbox_projects_between_canonical_mount_and_personal_space() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("inbox.sqlite");
        let db = database(&path).unwrap();

        // 1. Existing workspace inbox stored with its canonical UUID loads cleanly under PERSONAL_SPACE_ID.
        let canonical = "3b4a8048-8b31-47ea-b3c8-d357e044974d";
        let initial = json!({
            "version": 1,
            "workspaceId": canonical,
            "revision": 1,
            "bindings": [],
            "tasks": [{"id": "task-1", "event": {"workspaceId": canonical}}]
        });
        assert!(save(&db, &initial, canonical, 0).unwrap());

        let personal = load_for(&db, canonical, crate::PERSONAL_SPACE_ID).unwrap();
        assert_eq!(personal["workspaceId"], crate::PERSONAL_SPACE_ID);
        assert_eq!(
            personal["tasks"][0]["event"]["workspaceId"],
            crate::PERSONAL_SPACE_ID
        );

        // 2. Saving under PERSONAL_SPACE_ID canonicalizes back to the real mount UUID on disk.
        let mut updated = personal;
        updated["revision"] = json!(2);
        assert!(save_for(&db, updated, crate::PERSONAL_SPACE_ID, canonical, 1).unwrap());
        let on_disk = load(&db, canonical).unwrap();
        assert_eq!(on_disk["revision"], 2);
        assert_eq!(on_disk["workspaceId"], canonical);
        assert_eq!(on_disk["tasks"][0]["event"]["workspaceId"], canonical);

        // 3. Legacy rows written under PERSONAL_SPACE_ID self-heal for both personal space and canonical callers.
        let legacy_path = temp.path().join("legacy.sqlite");
        let legacy_db = database(&legacy_path).unwrap();
        let legacy = json!({
            "version": 1,
            "workspaceId": crate::PERSONAL_SPACE_ID,
            "revision": 1,
            "bindings": [],
            "tasks": [{"id": "task-2", "event": {"workspaceId": crate::PERSONAL_SPACE_ID}}]
        });
        assert!(save(&legacy_db, &legacy, crate::PERSONAL_SPACE_ID, 0).unwrap());

        let healed = load_for(&legacy_db, canonical, canonical).unwrap();
        assert_eq!(healed["workspaceId"], canonical);
        assert_eq!(healed["tasks"][0]["event"]["workspaceId"], canonical);

        // 4. Foreign workspace UUIDs are still strictly rejected.
        assert!(load_for(&db, "other-workspace", crate::PERSONAL_SPACE_ID).is_err());
        assert!(load_for(&db, "other-workspace", "other-workspace").is_err());
    }

    // The workspace-only driver runs the real TypeScript queue. Terminate the
    // client after SQLite commits but before returning its CAS receipt.
    #[test]
    #[ignore = "requires repository Node dependencies and queue crash driver"]
    fn inbox_fences_interrupted_runner_across_sqlite_reopen() {
        use std::io::{BufRead, BufReader, Write};
        use std::process::{Command, Stdio};

        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("inbox.sqlite");
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        for (phase, stop_revision) in [("reserve", 3), ("begin", 5), ("recover", 6)] {
            let db = database(&path).unwrap();
            let initial = load(&db, "workspace").unwrap();
            let mut child = Command::new("node")
                .args(["scripts/bench/composition/inbox-crash.mjs", phase])
                .current_dir(&root)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let mut input = child.stdin.take().unwrap();
            let mut output = BufReader::new(child.stdout.take().unwrap());
            writeln!(input, "{initial}").unwrap();
            loop {
                let mut line = String::new();
                assert_ne!(output.read_line(&mut line).unwrap(), 0);
                let row: Value = serde_json::from_str(&line).unwrap();
                let revision = row["revision"].as_u64().unwrap();
                assert!(save(&db, &row, "workspace", revision - 1).unwrap());
                if revision == stop_revision {
                    if phase == "recover" {
                        writeln!(input, "true").unwrap();
                        assert!(child.wait().unwrap().success());
                    } else {
                        child.kill().unwrap();
                        assert!(!child.wait().unwrap().success());
                    }
                    drop(db);
                    let reopened = load(&database(&path).unwrap(), "workspace").unwrap();
                    assert_eq!(reopened, row);
                    let task = &row["tasks"][0];
                    match phase {
                        "reserve" => assert_eq!(task["claim"]["executionPhase"], "reserved"),
                        "begin" => {
                            assert_eq!(task["status"], "running");
                            assert_eq!(task["claim"]["executionPhase"], "started");
                            assert_eq!(task["attempts"], 2);
                        }
                        _ => assert_eq!(task["status"], "uncertain"),
                    }
                    eprintln!("inbox crash probe {phase} revision {revision} reopened");
                    break;
                }
                assert!(revision < stop_revision);
                writeln!(input, "true").unwrap();
            }
        }
    }
}
