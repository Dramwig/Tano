// SPDX-License-Identifier: Apache-2.0
use super::*;

pub(super) fn init_schema(conn: &Connection) -> Result<(), String> {
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if version > SCHEMA_VERSION {
        return Err("本地邮件数据库版本较新，请升级 Tano".into());
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS mail_folders (
            id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            remote_name TEXT NOT NULL,
            display_name TEXT NOT NULL,
            special_use TEXT,
            delimiter TEXT,
            uid_validity INTEGER,
            uid_next INTEGER,
            unread_count INTEGER NOT NULL DEFAULT 0,
            total_count INTEGER NOT NULL DEFAULT 0,
            synced_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_mail_folders_account ON mail_folders(account_id);

        CREATE TABLE IF NOT EXISTS mail_messages (
            id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            folder_id TEXT NOT NULL REFERENCES mail_folders(id) ON DELETE CASCADE,
            uid INTEGER NOT NULL,
            message_id TEXT NOT NULL DEFAULT '',
            thread_key TEXT NOT NULL DEFAULT '',
            subject TEXT NOT NULL DEFAULT '',
            from_json TEXT NOT NULL DEFAULT '[]',
            to_json TEXT NOT NULL DEFAULT '[]',
            cc_json TEXT NOT NULL DEFAULT '[]',
            reply_to_json TEXT NOT NULL DEFAULT '[]',
            in_reply_to TEXT,
            references_json TEXT NOT NULL DEFAULT '[]',
            from_text TEXT NOT NULL DEFAULT '',
            to_text TEXT NOT NULL DEFAULT '',
            date_ts INTEGER NOT NULL DEFAULT 0,
            snippet TEXT NOT NULL DEFAULT '',
            flags INTEGER NOT NULL DEFAULT 0,
            has_attachments INTEGER NOT NULL DEFAULT 0,
            has_ics INTEGER NOT NULL DEFAULT 0,
            body_fetched INTEGER NOT NULL DEFAULT 0,
            text_body TEXT NOT NULL DEFAULT '',
            html_sanitized TEXT NOT NULL DEFAULT '',
            has_remote_images INTEGER NOT NULL DEFAULT 0,
            body_size INTEGER NOT NULL DEFAULT 0,
            last_accessed_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_mail_messages_folder_uid ON mail_messages(folder_id, uid);
        CREATE INDEX IF NOT EXISTS idx_mail_messages_folder_date ON mail_messages(folder_id, date_ts DESC);
        CREATE INDEX IF NOT EXISTS idx_mail_messages_account_date ON mail_messages(account_id, date_ts DESC);

        CREATE TABLE IF NOT EXISTS mail_attachments (
            id TEXT PRIMARY KEY,
            message_id TEXT NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
            part_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            content_type TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            cid TEXT,
            is_inline INTEGER NOT NULL DEFAULT 0,
            cache_path TEXT,
            downloaded_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_mail_attachments_msg ON mail_attachments(message_id);

        CREATE TABLE IF NOT EXISTS mail_calendar_invites (
            id TEXT PRIMARY KEY,
            message_id TEXT NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
            ics_uid TEXT NOT NULL,
            method TEXT NOT NULL,
            summary TEXT NOT NULL,
            raw_ics TEXT NOT NULL,
            imported_object_id TEXT,
            rsvp_status TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_mail_invites_msg ON mail_calendar_invites(message_id);

        CREATE TABLE IF NOT EXISTS mail_drafts (
            id TEXT PRIMARY KEY,
            account_id TEXT NOT NULL,
            to_json TEXT NOT NULL DEFAULT '[]',
            cc_json TEXT NOT NULL DEFAULT '[]',
            bcc_json TEXT NOT NULL DEFAULT '[]',
            subject TEXT NOT NULL DEFAULT '',
            markdown_body TEXT NOT NULL DEFAULT '',
            in_reply_to TEXT,
            references_json TEXT NOT NULL DEFAULT '[]',
            updated_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS mail_messages_fts USING fts5(
            subject, from_text, to_text, text_body,
            content='mail_messages', content_rowid='rowid'
        );

        CREATE TRIGGER IF NOT EXISTS mail_messages_ai AFTER INSERT ON mail_messages BEGIN
            INSERT INTO mail_messages_fts(rowid, subject, from_text, to_text, text_body)
            VALUES (new.rowid, new.subject, new.from_text, new.to_text, new.text_body);
        END;
        CREATE TRIGGER IF NOT EXISTS mail_messages_ad AFTER DELETE ON mail_messages BEGIN
            INSERT INTO mail_messages_fts(mail_messages_fts, rowid, subject, from_text, to_text, text_body)
            VALUES ('delete', old.rowid, old.subject, old.from_text, old.to_text, old.text_body);
        END;
        CREATE TRIGGER IF NOT EXISTS mail_messages_au AFTER UPDATE OF subject, from_text, to_text, text_body ON mail_messages BEGIN
            INSERT INTO mail_messages_fts(mail_messages_fts, rowid, subject, from_text, to_text, text_body)
            VALUES ('delete', old.rowid, old.subject, old.from_text, old.to_text, old.text_body);
            INSERT INTO mail_messages_fts(rowid, subject, from_text, to_text, text_body)
            VALUES (new.rowid, new.subject, new.from_text, new.to_text, new.text_body);
        END;",
    )
    .map_err(|e| e.to_string())?;
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)
        .map_err(|e| e.to_string())?;
    ensure_mail_folders_delimiter_column(conn)?;
    Ok(())
}

pub(super) fn ensure_mail_folders_delimiter_column(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn
        .prepare("PRAGMA table_info(mail_folders)")
        .map_err(|e| e.to_string())?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    if !cols.iter().any(|col| col == "delimiter") {
        conn.execute("ALTER TABLE mail_folders ADD COLUMN delimiter TEXT", [])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub(super) fn map_folder_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MailFolder> {
    let remote_name: String = row.get(2)?;
    let decoded_path = decode_modified_utf7(&remote_name);
    Ok(MailFolder {
        id: row.get(0)?,
        account_id: row.get(1)?,
        remote_name,
        decoded_path,
        display_name: row.get(3)?,
        special_use: row.get(4)?,
        delimiter: row.get(5)?,
        uid_validity: row.get(6)?,
        uid_next: row.get(7)?,
        unread_count: row.get(8)?,
        total_count: row.get(9)?,
        synced_at: row.get(10)?,
    })
}

pub(super) fn map_summary_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MailMessageSummary> {
    let from_raw: String = row.get(7)?;
    let to_raw: String = row.get(8)?;
    let flags: u32 = row.get(11)?;
    Ok(MailMessageSummary {
        id: row.get(0)?,
        account_id: row.get(1)?,
        folder_id: row.get(2)?,
        uid: row.get(3)?,
        message_id: row.get(4)?,
        thread_key: row.get(5)?,
        subject: row.get(6)?,
        from: serde_json::from_str(&from_raw).unwrap_or_default(),
        to: serde_json::from_str(&to_raw).unwrap_or_default(),
        date_ts: row.get(9)?,
        snippet: row.get(10)?,
        seen: (flags & FLAG_SEEN) != 0,
        flagged: (flags & FLAG_FLAGGED) != 0,
        answered: (flags & FLAG_ANSWERED) != 0,
        has_attachments: row.get::<_, i32>(12)? != 0,
        has_ics: row.get::<_, i32>(13)? != 0,
        body_fetched: row.get::<_, i32>(14)? != 0,
    })
}

pub(super) fn format_addresses_text(items: &[MailAddress]) -> String {
    items
        .iter()
        .map(|a| {
            if a.name.is_empty() {
                a.address.clone()
            } else {
                format!("{} {}", a.name, a.address)
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

pub(super) fn sanitize_fts_query(input: &str) -> String {
    let tokens: Vec<String> = input
        .split_whitespace()
        .filter_map(|token| {
            let cleaned: String = token
                .chars()
                .filter(|c| !matches!(c, '"' | '\'' | '*' | '(' | ')' | ':' | '^' | '-'))
                .collect();
            if cleaned.is_empty() {
                None
            } else {
                Some(format!("\"{cleaned}\"*"))
            }
        })
        .collect();
    if tokens.is_empty() {
        "\"\"".into()
    } else {
        tokens.join(" AND ")
    }
}

pub(super) fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        if let Ok(meta) = entry.metadata() {
            if meta.is_dir() {
                total = total.saturating_add(dir_size(&entry.path()));
            } else {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}
