// SPDX-License-Identifier: Apache-2.0
use super::*;

impl MailStore {
    pub fn get_attachment_row(
        &self,
        attachment_id: &str,
    ) -> Result<(String, String, String, String, u64, Option<String>), String> {
        let conn = self.connect()?;
        conn.query_row(
            "SELECT message_id, part_id, filename, content_type, size_bytes, cache_path
             FROM mail_attachments WHERE id = ?1",
            params![attachment_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get::<_, i64>(4)?.max(0) as u64,
                    r.get(5)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "找不到该附件".into())
    }

    pub fn save_attachment_bytes(
        &self,
        account_id: &str,
        attachment_id: &str,
        bytes: &[u8],
    ) -> Result<PathBuf, String> {
        let path = self.write_cache_blob(account_id, bytes)?;
        let conn = self.connect()?;
        let now = unix_timestamp_secs();
        conn.execute(
            "UPDATE mail_attachments SET cache_path = ?2, downloaded_at = ?3, size_bytes = ?4 WHERE id = ?1",
            params![
                attachment_id,
                path.to_string_lossy().to_string(),
                now,
                bytes.len() as i64
            ],
        )
        .map_err(|e| e.to_string())?;
        let _ = self.enforce_cache_budget(DEFAULT_CACHE_LIMIT_BYTES);
        Ok(path)
    }

    pub fn write_cache_blob(&self, account_id: &str, bytes: &[u8]) -> Result<PathBuf, String> {
        let account_dir = self.cache_dir.join(account_id);
        std::fs::create_dir_all(&account_dir).map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        let digest = format!("{:x}", hasher.finalize());
        let path = account_dir.join(digest);
        if !path.exists() {
            std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        }
        Ok(path)
    }

    pub fn delete_account_data(&self, account_id: &str) -> Result<(), String> {
        let conn = self.connect()?;
        conn.execute(
            "DELETE FROM mail_folders WHERE account_id = ?1",
            params![account_id],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM mail_drafts WHERE account_id = ?1",
            params![account_id],
        )
        .map_err(|e| e.to_string())?;
        let account_cache = self.cache_dir.join(account_id);
        if account_cache.exists() {
            let _ = std::fs::remove_dir_all(account_cache);
        }
        Ok(())
    }

    pub fn cache_stats(&self) -> Result<MailCacheStats, String> {
        let conn = self.connect()?;
        let (message_count, cached_body_bytes): (i64, i64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(body_size), 0) FROM mail_messages",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let cached_attachment_bytes = dir_size(&self.cache_dir);
        Ok(MailCacheStats {
            message_count: message_count.max(0) as u64,
            cached_body_bytes: cached_body_bytes.max(0) as u64,
            cached_attachment_bytes,
            limit_bytes: DEFAULT_CACHE_LIMIT_BYTES,
        })
    }

    pub fn clear_cache(&self) -> Result<MailCacheStats, String> {
        let conn = self.connect()?;
        conn.execute(
            "UPDATE mail_messages SET body_fetched = 0, text_body = '', html_sanitized = '', body_size = 0",
            [],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE mail_attachments SET cache_path = NULL, downloaded_at = NULL",
            [],
        )
        .map_err(|e| e.to_string())?;
        if self.cache_dir.exists() {
            let _ = std::fs::remove_dir_all(&self.cache_dir);
        }
        std::fs::create_dir_all(&self.cache_dir).map_err(|e| e.to_string())?;
        self.cache_stats()
    }

    pub fn enforce_cache_budget(&self, limit_bytes: u64) -> Result<(), String> {
        let stats = self.cache_stats()?;
        let mut total = stats.cached_body_bytes + stats.cached_attachment_bytes;
        if total <= limit_bytes {
            return Ok(());
        }
        let conn = self.connect()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, body_size FROM mail_messages
                 WHERE body_fetched = 1
                 ORDER BY last_accessed_at ASC LIMIT 200",
            )
            .map_err(|e| e.to_string())?;
        let candidates: Vec<(String, u64)> = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?.max(0) as u64,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        drop(stmt);

        for (msg_id, size) in candidates {
            if total <= limit_bytes {
                break;
            }
            let att_paths: Vec<String> = {
                let mut astmt = conn
                    .prepare(
                        "SELECT cache_path FROM mail_attachments WHERE message_id = ?1 AND cache_path IS NOT NULL",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = astmt
                    .query_map(params![&msg_id], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?
            };
            for path in att_paths {
                if let Ok(meta) = std::fs::metadata(&path) {
                    total = total.saturating_sub(meta.len());
                }
                let _ = std::fs::remove_file(&path);
            }
            let _ = conn.execute(
                "UPDATE mail_attachments SET cache_path = NULL, downloaded_at = NULL WHERE message_id = ?1",
                params![&msg_id],
            );
            let _ = conn.execute(
                "UPDATE mail_messages SET body_fetched = 0, text_body = '', html_sanitized = '', body_size = 0 WHERE id = ?1",
                params![&msg_id],
            );
            total = total.saturating_sub(size);
        }
        Ok(())
    }

    pub fn list_drafts(&self, account_id: Option<&str>) -> Result<Vec<MailDraft>, String> {
        let conn = self.connect()?;
        let sql = if account_id.is_some() {
            "SELECT id, account_id, to_json, cc_json, bcc_json, subject, markdown_body, in_reply_to, references_json, updated_at
             FROM mail_drafts WHERE account_id = ?1 ORDER BY updated_at DESC"
        } else {
            "SELECT id, account_id, to_json, cc_json, bcc_json, subject, markdown_body, in_reply_to, references_json, updated_at
             FROM mail_drafts ORDER BY updated_at DESC"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let mapper = |r: &rusqlite::Row<'_>| {
            Ok(MailDraft {
                id: r.get(0)?,
                account_id: r.get(1)?,
                to: serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default(),
                cc: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or_default(),
                bcc: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
                subject: r.get(5)?,
                markdown_body: r.get(6)?,
                in_reply_to: r.get(7)?,
                references: serde_json::from_str(&r.get::<_, String>(8)?).unwrap_or_default(),
                updated_at: r.get(9)?,
            })
        };
        let rows = if let Some(account_id) = account_id {
            stmt.query_map(params![account_id], mapper)
        } else {
            stmt.query_map([], mapper)
        }
        .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn save_draft(&self, mut draft: MailDraft) -> Result<MailDraft, String> {
        if draft.id.trim().is_empty() {
            draft.id = uuid::Uuid::new_v4().to_string();
        }
        draft.updated_at = unix_timestamp_secs();
        let conn = self.connect()?;
        conn.execute(
            "INSERT INTO mail_drafts (
                id, account_id, to_json, cc_json, bcc_json, subject, markdown_body,
                in_reply_to, references_json, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(id) DO UPDATE SET
                account_id = excluded.account_id,
                to_json = excluded.to_json,
                cc_json = excluded.cc_json,
                bcc_json = excluded.bcc_json,
                subject = excluded.subject,
                markdown_body = excluded.markdown_body,
                in_reply_to = excluded.in_reply_to,
                references_json = excluded.references_json,
                updated_at = excluded.updated_at",
            params![
                &draft.id,
                &draft.account_id,
                serde_json::to_string(&draft.to).map_err(|e| e.to_string())?,
                serde_json::to_string(&draft.cc).map_err(|e| e.to_string())?,
                serde_json::to_string(&draft.bcc).map_err(|e| e.to_string())?,
                &draft.subject,
                &draft.markdown_body,
                &draft.in_reply_to,
                serde_json::to_string(&draft.references).map_err(|e| e.to_string())?,
                draft.updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(draft)
    }

    pub fn delete_draft(&self, draft_id: &str) -> Result<(), String> {
        let conn = self.connect()?;
        conn.execute("DELETE FROM mail_drafts WHERE id = ?1", params![draft_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}
