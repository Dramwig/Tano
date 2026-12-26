// SPDX-License-Identifier: Apache-2.0
//! Device-local SQLite storage (mail.sqlite) and bounded attachment cache (mail-cache/).
//! Completely isolated from workspace files and workspace index.sqlite.

use super::folders::normalize_cached_folders;

mod cache_drafts;
mod messages;
mod schema;

use super::mime::decode_modified_utf7;
use super::types::{
    unix_timestamp_secs, MailAddress, MailAttachmentInfo, MailCacheStats, MailCalendarInvite,
    MailDraft, MailFolder, MailMessageDetail, MailMessageSummary, DEFAULT_CACHE_LIMIT_BYTES,
    FLAG_ANSWERED, FLAG_FLAGGED, FLAG_SEEN,
};
use rusqlite::{params, Connection, OptionalExtension};
use schema::{
    dir_size, format_addresses_text, init_schema, map_folder_row, map_summary_row,
    sanitize_fts_query,
};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

const SCHEMA_VERSION: i64 = 1;

pub struct MailStore {
    db_path: PathBuf,
    cache_dir: PathBuf,
}

#[derive(Clone, Debug)]
pub struct FolderUpsert {
    pub remote_name: String,
    pub display_name: String,
    pub special_use: Option<String>,
    pub delimiter: Option<String>,
    pub uid_validity: Option<u32>,
    pub uid_next: Option<u32>,
    pub unread_count: u32,
    pub total_count: u32,
}

#[derive(Clone, Debug)]
pub struct HeaderUpsert {
    pub uid: u32,
    pub message_id: String,
    pub thread_key: String,
    pub subject: String,
    pub from: Vec<MailAddress>,
    pub to: Vec<MailAddress>,
    pub cc: Vec<MailAddress>,
    pub reply_to: Vec<MailAddress>,
    pub in_reply_to: Option<String>,
    pub references: Vec<String>,
    pub date_ts: i64,
    pub snippet: String,
    pub flags: u32,
    pub has_attachments: bool,
    pub has_ics: bool,
}

#[derive(Clone, Debug)]
pub struct ParsedAttachmentRecord {
    pub part_id: String,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: u64,
    pub cid: Option<String>,
    pub is_inline: bool,
    pub inline_bytes: Option<Vec<u8>>,
}

#[derive(Clone, Debug)]
pub struct ParsedInviteRecord {
    pub ics_uid: String,
    pub method: String,
    pub summary: String,
    pub raw_ics: String,
}

#[derive(Clone, Debug)]
pub struct ParsedBodyPayload {
    pub text_body: String,
    pub html_sanitized: String,
    pub snippet: String,
    pub has_remote_images: bool,
    pub attachments: Vec<ParsedAttachmentRecord>,
    pub invites: Vec<ParsedInviteRecord>,
}

impl MailStore {
    pub fn open(data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
        let db_path = data_dir.join("mail.sqlite");
        let cache_dir = data_dir.join("mail-cache");
        std::fs::create_dir_all(&cache_dir).map_err(|e| e.to_string())?;
        let store = Self { db_path, cache_dir };
        let conn = store.connect()?;
        init_schema(&conn)?;
        Ok(store)
    }

    fn connect(&self) -> Result<Connection, String> {
        let conn = Connection::open(&self.db_path).map_err(|e| e.to_string())?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| e.to_string())?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| e.to_string())?;
        Ok(conn)
    }

    pub fn folder_id(account_id: &str, remote_name: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(account_id.as_bytes());
        hasher.update(b"::");
        hasher.update(remote_name.as_bytes());
        format!("{:x}", hasher.finalize())[..32].to_string()
    }

    pub fn message_row_id(folder_id: &str, uid: u32) -> String {
        format!("{folder_id}:{uid}")
    }

    pub fn upsert_folders(
        &self,
        account_id: &str,
        folders: &[FolderUpsert],
    ) -> Result<Vec<MailFolder>, String> {
        let mut conn = self.connect()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut keep_ids = Vec::with_capacity(folders.len());
        for folder in folders {
            let id = Self::folder_id(account_id, &folder.remote_name);
            keep_ids.push(id.clone());
            // Keep `synced_at` NULL until message headers for this folder are actually synced
            // via `upsert_headers`, and preserve any existing `synced_at` on metadata refreshes.
            tx.execute(
                "INSERT INTO mail_folders (
                    id, account_id, remote_name, display_name, special_use, delimiter,
                    uid_validity, uid_next, unread_count, total_count, synced_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL)
                ON CONFLICT(id) DO UPDATE SET
                    display_name = excluded.display_name,
                    special_use = excluded.special_use,
                    delimiter = excluded.delimiter,
                    uid_validity = COALESCE(excluded.uid_validity, mail_folders.uid_validity),
                    uid_next = COALESCE(excluded.uid_next, mail_folders.uid_next),
                    unread_count = excluded.unread_count,
                    total_count = excluded.total_count",
                params![
                    id,
                    account_id,
                    folder.remote_name,
                    folder.display_name,
                    folder.special_use,
                    folder.delimiter,
                    folder.uid_validity,
                    folder.uid_next,
                    folder.unread_count,
                    folder.total_count
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        // Remove stale folders that no longer exist on the remote server.
        let existing_ids: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id FROM mail_folders WHERE account_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![account_id], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        for old_id in existing_ids {
            if !keep_ids.contains(&old_id) {
                tx.execute("DELETE FROM mail_folders WHERE id = ?1", params![old_id])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        self.list_folders(Some(account_id))
    }

    pub fn list_folders(&self, account_id: Option<&str>) -> Result<Vec<MailFolder>, String> {
        let conn = self.connect()?;
        let sql = if account_id.is_some() {
            "SELECT id, account_id, remote_name, display_name, special_use, delimiter, uid_validity, uid_next, unread_count, total_count, synced_at
             FROM mail_folders WHERE account_id = ?1
             ORDER BY CASE special_use
                WHEN 'inbox' THEN 0
                WHEN 'flagged' THEN 1
                WHEN 'important' THEN 2
                WHEN 'sent' THEN 3
                WHEN 'drafts' THEN 4
                WHEN 'archive' THEN 5
                WHEN 'all' THEN 6
                WHEN 'junk' THEN 7
                WHEN 'trash' THEN 8
                WHEN 'notes' THEN 9
                ELSE 10 END, display_name COLLATE NOCASE"
        } else {
            "SELECT id, account_id, remote_name, display_name, special_use, delimiter, uid_validity, uid_next, unread_count, total_count, synced_at
             FROM mail_folders
             ORDER BY account_id, CASE special_use
                WHEN 'inbox' THEN 0
                WHEN 'flagged' THEN 1
                WHEN 'important' THEN 2
                WHEN 'sent' THEN 3
                WHEN 'drafts' THEN 4
                WHEN 'archive' THEN 5
                WHEN 'all' THEN 6
                WHEN 'junk' THEN 7
                WHEN 'trash' THEN 8
                WHEN 'notes' THEN 9
                ELSE 10 END, display_name COLLATE NOCASE"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = if let Some(account_id) = account_id {
            stmt.query_map(params![account_id], map_folder_row)
        } else {
            stmt.query_map([], map_folder_row)
        }
        .map_err(|e| e.to_string())?;
        let list = rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(normalize_cached_folders(list))
    }

    pub fn get_folder(&self, folder_id: &str) -> Result<MailFolder, String> {
        let conn = self.connect()?;
        conn.query_row(
            "SELECT id, account_id, remote_name, display_name, special_use, delimiter, uid_validity, uid_next, unread_count, total_count, synced_at
             FROM mail_folders WHERE id = ?1",
            params![folder_id],
            map_folder_row,
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "找不到该邮箱文件夹".into())
    }

    pub fn find_special_folder(
        &self,
        account_id: &str,
        special_use: &str,
    ) -> Result<Option<MailFolder>, String> {
        let folders = self.list_folders(Some(account_id))?;
        Ok(folders
            .into_iter()
            .find(|folder| folder.special_use.as_deref() == Some(special_use)))
    }

    pub fn max_uid_in_folder(&self, folder_id: &str) -> Result<u32, String> {
        let conn = self.connect()?;
        let max_uid: Option<u32> = conn
            .query_row(
                "SELECT MAX(uid) FROM mail_messages WHERE folder_id = ?1",
                params![folder_id],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(max_uid.unwrap_or(0))
    }

    pub fn reset_folder_on_uidvalidity_change(
        &self,
        folder_id: &str,
        new_uid_validity: u32,
    ) -> Result<(), String> {
        let mut conn = self.connect()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM mail_messages WHERE folder_id = ?1",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE mail_folders SET uid_validity = ?2, uid_next = NULL WHERE id = ?1",
            params![folder_id, new_uid_validity],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }
}
