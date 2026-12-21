// SPDX-License-Identifier: Apache-2.0
//! Assistant session persistence & external proposal synchronization extracted from `assistant/mod.rs`.
use super::*;

pub(super) fn session_directory(
    app: &tauri::AppHandle,
    workspace_id: &str,
    state: State<crate::AppState>,
) -> Result<PathBuf, String> {
    crate::with_workspace_session(workspace_id, state, |session| {
        let location = format!(
            "{}:{}:{}",
            session.id,
            session.root.to_string_lossy(),
            session.root_key
        );
        Ok(assistant_dir(app)?
            .join("sessions")
            .join(crate::storage::hash(location.as_bytes())))
    })
}

pub(super) fn validate_session(session: &Value, workspace_id: &str) -> Result<String, String> {
    let id = session
        .get("id")
        .and_then(Value::as_str)
        .ok_or("助手会话标识无效")?;
    valid_id(id)?;
    if session.get("version").and_then(Value::as_u64) != Some(1)
        || session.get("workspaceId").and_then(Value::as_str) != Some(workspace_id)
        || session
            .get("messages")
            .and_then(Value::as_array)
            .is_none_or(|messages| messages.len() > 300)
        || serde_json::to_vec(session)
            .map_err(|_| "助手会话无效")?
            .len()
            > 8_000_000
    {
        return Err("助手会话身份或大小无效".into());
    }
    Ok(id.to_string())
}

pub(super) fn external_root_key(key: &str) -> Result<String, String> {
    let parts: Vec<_> = key.split(':').collect();
    if parts.len() == 3 {
        let high = parts[1].parse::<u32>().map_err(|_| "工作区本机身份无效")?;
        let low = parts[2].parse::<u32>().map_err(|_| "工作区本机身份无效")?;
        Ok(format!(
            "{}:{}",
            parts[0],
            (u64::from(high) << 32) | u64::from(low)
        ))
    } else if parts.len() == 2 {
        Ok(key.to_owned())
    } else {
        Err("工作区本机身份不可用".into())
    }
}

#[tauri::command(async)]
pub fn assistant_external_sessions(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
) -> Result<Vec<Value>, String> {
    crate::with_workspace_session(&workspace_id, state, |session| {
        let path = crate::app_data(&app)?
            .join("agents")
            .join(format!("{workspace_id}.sqlite"));
        if !path.exists() {
            return Ok(Vec::new());
        }
        let db =
            rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|_| "无法读取外部提案")?;
        let exists: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_proposals')",
                [],
                |row| row.get(0),
            )
            .map_err(|_| "无法读取外部提案")?;
        if !exists {
            return Ok(Vec::new());
        }
        let root = session
            .root
            .to_string_lossy()
            .trim_start_matches("\\\\?\\")
            .to_string();
        let mut statement = db
            .prepare(
                "SELECT body FROM agent_proposals WHERE root=?1 COLLATE NOCASE AND root_key=?2 AND status='ready' ORDER BY rowid DESC LIMIT 200",
            )
            .map_err(|_| "无法读取外部提案")?;
        let rows = statement
            .query_map(
                rusqlite::params![root, external_root_key(&session.root_key)?],
                |row| row.get::<_, String>(0),
            )
            .map_err(|_| "无法读取外部提案")?;
        let mut values = Vec::new();
        for row in rows {
            let body = row.map_err(|_| "无法读取外部提案")?;
            if body.len() > 2_000_000 {
                return Err("外部提案超过大小限制".into());
            }
            let value: Value =
                serde_json::from_str(&body).map_err(|_| "外部提案格式损坏，原记录已保留")?;
            validate_session(&value, &workspace_id)?;
            values.push(value);
        }
        Ok(values)
    })
}

#[tauri::command(async)]
pub fn assistant_external_result(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
    id: String,
    expected_revision: u64,
) -> Result<(), String> {
    valid_id(&id)?;
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let directory = session_directory(&app, &workspace_id, state.clone())?;
    let value: Value = serde_json::from_slice(
        &std::fs::read(directory.join(format!("{id}.json"))).map_err(|_| "请先保存助手提案结果")?,
    )
    .map_err(|_| "助手结果记录损坏")?;
    if value.get("revision").and_then(Value::as_u64) != Some(expected_revision)
        || value.get("external").and_then(Value::as_bool) != Some(true)
    {
        return Err("助手结果记录已变化".into());
    }
    let proposal = value
        .pointer("/messages/0/proposals/0")
        .ok_or("助手提案结果缺失")?;
    if proposal.get("id").and_then(Value::as_str) != Some(id.as_str()) {
        return Err("外部提案身份无效".into());
    }
    let status = proposal
        .get("status")
        .and_then(Value::as_str)
        .ok_or("提案状态无效")?;
    if !matches!(
        status,
        "applied" | "rejected" | "unknown" | "ready" | "conflicted"
    ) {
        return Err("提案尚未处理完成".into());
    }
    crate::with_workspace_session(&workspace_id, state, |session| {
        let db = rusqlite::Connection::open(
            crate::app_data(&app)?
                .join("agents")
                .join(format!("{workspace_id}.sqlite")),
        )
        .map_err(|_| "无法记录外部提案结果")?;
        db.busy_timeout(Duration::from_secs(3))
            .map_err(|_| "外部提案记录正忙")?;
        let root = session
            .root
            .to_string_lossy()
            .trim_start_matches("\\\\?\\")
            .to_string();
        let changed = db
            .execute(
                "UPDATE agent_proposals SET status=?1,body=?5 WHERE id=?2 AND root=?3 COLLATE NOCASE AND root_key=?4",
                rusqlite::params![
                    status,
                    id,
                    root,
                    external_root_key(&session.root_key)?,
                    value.to_string()
                ],
            )
            .map_err(|_| "无法记录外部提案结果")?;
        if changed != 1 {
            return Err("外部提案已移除或工作区本机身份已变化".into());
        }
        Ok(())
    })
}

#[tauri::command(async)]
pub fn assistant_sessions_load(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
) -> Result<Vec<Value>, String> {
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let directory = session_directory(&app, &workspace_id, state)?;
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let mut sessions = Vec::new();
    for entry in std::fs::read_dir(directory).map_err(|_| "无法读取助手会话")? {
        let entry = entry.map_err(|_| "无法读取助手会话")?;
        if entry.path().extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        if entry
            .file_type()
            .map_err(|_| "无法读取助手会话")?
            .is_symlink()
            || entry.metadata().map_err(|_| "无法读取助手会话")?.len() > 8_000_000
        {
            return Err("助手会话文件无效，原记录已保留".into());
        }
        let value: Value =
            serde_json::from_slice(&std::fs::read(entry.path()).map_err(|_| "无法读取助手会话")?)
                .map_err(|_| "助手会话记录损坏，原记录已保留")?;
        validate_session(&value, &workspace_id)?;
        sessions.push(value);
        if sessions.len() > 200 {
            return Err("助手会话超过 200 条，请清理旧会话".into());
        }
    }
    Ok(sessions)
}

#[tauri::command(async)]
pub fn assistant_session_save(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    mut session: Value,
) -> Result<u64, String> {
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let workspace_id = session
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or("工作区身份无效")?
        .to_string();
    let id = validate_session(&session, &workspace_id)?;
    let directory = session_directory(&app, &workspace_id, state)?;
    let path = directory.join(format!("{id}.json"));
    let expected = session
        .get("revision")
        .and_then(Value::as_u64)
        .ok_or("助手会话版本无效")?;
    let current = if path.exists() {
        let old: Value =
            serde_json::from_slice(&std::fs::read(&path).map_err(|_| "无法读取助手会话")?)
                .map_err(|_| "助手会话记录损坏，原记录已保留")?;
        if validate_session(&old, &workspace_id)? != id {
            return Err("助手会话身份损坏，原记录已保留".into());
        }
        old.get("revision")
            .and_then(Value::as_u64)
            .ok_or("助手会话版本损坏")?
    } else {
        if directory.exists()
            && std::fs::read_dir(&directory)
                .map_err(|_| "无法读取助手会话")?
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry
                        .path()
                        .extension()
                        .is_some_and(|extension| extension == "json")
                })
                .count()
                >= 200
        {
            return Err("助手会话已达到 200 条，请先删除旧会话".into());
        }
        0
    };
    if expected != current {
        return Err("助手会话已在其他窗口更新，请重新打开；当前记录已保留".into());
    }
    session["revision"] = json!(current + 1);
    atomic_json(&path, &session)?;
    Ok(current + 1)
}

#[tauri::command(async)]
pub fn assistant_session_delete(
    app: tauri::AppHandle,
    state: State<crate::AppState>,
    workspace_id: String,
    id: String,
    expected_revision: u64,
) -> Result<(), String> {
    valid_id(&id)?;
    let _guard = SESSION_LOCK.lock().map_err(|_| "助手会话正忙")?;
    let path = session_directory(&app, &workspace_id, state)?.join(format!("{id}.json"));
    if path.exists() {
        let value: Value =
            serde_json::from_slice(&std::fs::read(&path).map_err(|_| "无法读取助手会话")?)
                .map_err(|_| "助手会话记录损坏，原记录已保留")?;
        if validate_session(&value, &workspace_id)? != id {
            return Err("助手会话身份损坏，原记录已保留".into());
        }
        if value.get("revision").and_then(Value::as_u64) != Some(expected_revision) {
            return Err("助手会话已在其他窗口更新，请重新打开后删除".into());
        }
        std::fs::remove_file(path).map_err(|_| "无法删除助手会话")?;
    }
    Ok(())
}
