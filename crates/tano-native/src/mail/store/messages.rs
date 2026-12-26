// SPDX-License-Identifier: Apache-2.0
use super::*;

impl MailStore {
    pub fn upsert_headers(
        &self,
        account_id: &str,
        folder_id: &str,
        uid_validity: Option<u32>,
        uid_next: Option<u32>,
        unread_count: u32,
        total_count: u32,
        headers: &[HeaderUpsert],
    ) -> Result<usize, String> {
        let mut conn = self.connect()?;
        let now = unix_timestamp_secs();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut inserted = 0usize;
        for item in headers {
            let row_id = Self::message_row_id(folder_id, item.uid);
            let existed: bool = tx
                .query_row(
                    "SELECT 1 FROM mail_messages WHERE id = ?1",
                    params![&row_id],
                    |_| Ok(true),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(false);
            let from_json = serde_json::to_string(&item.from).map_err(|e| e.to_string())?;
            let to_json = serde_json::to_string(&item.to).map_err(|e| e.to_string())?;
            let cc_json = serde_json::to_string(&item.cc).map_err(|e| e.to_string())?;
            let reply_to_json = serde_json::to_string(&item.reply_to).map_err(|e| e.to_string())?;
            let refs_json = serde_json::to_string(&item.references).map_err(|e| e.to_string())?;
            let from_text = format_addresses_text(&item.from);
            let to_text = format_addresses_text(&item.to);
            tx.execute(
                "INSERT INTO mail_messages (
                    id, account_id, folder_id, uid, message_id, thread_key, subject,
                    from_json, to_json, cc_json, reply_to_json, in_reply_to, references_json,
                    from_text, to_text, date_ts, snippet, flags,
                    has_attachments, has_ics, body_fetched, text_body, html_sanitized,
                    has_remote_images, body_size, last_accessed_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, ?11, ?12, ?13,
                    ?14, ?15, ?16, ?17, ?18,
                    ?19, ?20, 0, '', '', 0, 0, ?21
                )
                ON CONFLICT(id) DO UPDATE SET
                    flags = excluded.flags,
                    subject = CASE WHEN excluded.subject != '' THEN excluded.subject ELSE mail_messages.subject END,
                    has_attachments = MAX(mail_messages.has_attachments, excluded.has_attachments),
                    has_ics = MAX(mail_messages.has_ics, excluded.has_ics)",
                params![
                    &row_id,
                    account_id,
                    folder_id,
                    item.uid,
                    &item.message_id,
                    &item.thread_key,
                    &item.subject,
                    &from_json,
                    &to_json,
                    &cc_json,
                    &reply_to_json,
                    &item.in_reply_to,
                    &refs_json,
                    &from_text,
                    &to_text,
                    item.date_ts,
                    &item.snippet,
                    item.flags,
                    i32::from(item.has_attachments),
                    i32::from(item.has_ics),
                    now,
                ],
            )
            .map_err(|e| e.to_string())?;
            if !existed {
                inserted += 1;
            }
        }
        tx.execute(
            "UPDATE mail_folders
             SET uid_validity = COALESCE(?2, uid_validity),
                 uid_next = COALESCE(?3, uid_next),
                 unread_count = ?4,
                 total_count = ?5,
                 synced_at = ?6
             WHERE id = ?1",
            params![
                folder_id,
                uid_validity,
                uid_next,
                unread_count,
                total_count,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(inserted)
    }

    pub fn update_known_flags(
        &self,
        folder_id: &str,
        updates: &[(u32, u32)],
    ) -> Result<(), String> {
        let mut conn = self.connect()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (uid, flags) in updates {
            let row_id = Self::message_row_id(folder_id, *uid);
            tx.execute(
                "UPDATE mail_messages SET flags = ?2 WHERE id = ?1",
                params![row_id, flags],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn store_message_body(
        &self,
        account_id: &str,
        message_id: &str,
        payload: &ParsedBodyPayload,
    ) -> Result<(), String> {
        let mut conn = self.connect()?;
        let now = unix_timestamp_secs();
        let body_size = (payload.text_body.len() + payload.html_sanitized.len()) as i64;
        let has_attachments = payload.attachments.iter().any(|att| !att.is_inline);
        let has_ics = !payload.invites.is_empty();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE mail_messages
             SET body_fetched = 1,
                 text_body = ?2,
                 html_sanitized = ?3,
                 snippet = CASE WHEN ?4 != '' THEN ?4 ELSE snippet END,
                 has_remote_images = ?5,
                 has_attachments = MAX(has_attachments, ?6),
                 has_ics = MAX(has_ics, ?7),
                 body_size = ?8,
                 last_accessed_at = ?9
             WHERE id = ?1",
            params![
                message_id,
                &payload.text_body,
                &payload.html_sanitized,
                &payload.snippet,
                i32::from(payload.has_remote_images),
                i32::from(has_attachments),
                i32::from(has_ics),
                body_size,
                now,
            ],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "DELETE FROM mail_attachments WHERE message_id = ?1",
            params![message_id],
        )
        .map_err(|e| e.to_string())?;
        for (index, att) in payload.attachments.iter().enumerate() {
            let att_id = format!("{message_id}:att:{index}");
            let (cache_path, downloaded_at) = if let Some(bytes) = &att.inline_bytes {
                let path = self.write_cache_blob(account_id, bytes)?;
                (Some(path.to_string_lossy().to_string()), Some(now))
            } else {
                (None, None)
            };
            tx.execute(
                "INSERT INTO mail_attachments (
                    id, message_id, part_id, filename, content_type, size_bytes,
                    cid, is_inline, cache_path, downloaded_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    att_id,
                    message_id,
                    &att.part_id,
                    &att.filename,
                    &att.content_type,
                    att.size_bytes as i64,
                    &att.cid,
                    i32::from(att.is_inline),
                    cache_path,
                    downloaded_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        for (index, inv) in payload.invites.iter().enumerate() {
            let inv_id = format!("{message_id}:ics:{index}");
            tx.execute(
                "INSERT INTO mail_calendar_invites (
                    id, message_id, ics_uid, method, summary, raw_ics
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                ON CONFLICT(id) DO UPDATE SET
                    ics_uid = excluded.ics_uid,
                    method = excluded.method,
                    summary = excluded.summary,
                    raw_ics = excluded.raw_ics",
                params![
                    inv_id,
                    message_id,
                    &inv.ics_uid,
                    &inv.method,
                    &inv.summary,
                    &inv.raw_ics,
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        let _ = self.enforce_cache_budget(DEFAULT_CACHE_LIMIT_BYTES);
        Ok(())
    }

    pub fn list_messages(
        &self,
        folder_id: &str,
        limit: usize,
        offset: usize,
        filter: Option<&str>,
    ) -> Result<Vec<MailMessageSummary>, String> {
        let conn = self.connect()?;
        let extra = match filter {
            Some("unread") => "AND (flags & 1) = 0",
            Some("flagged") => "AND (flags & 2) != 0",
            Some("calendar") => "AND has_ics = 1",
            Some("attachments") => "AND has_attachments = 1",
            _ => "",
        };
        let sql = format!(
            "SELECT id, account_id, folder_id, uid, message_id, thread_key, subject,
                    from_json, to_json, date_ts, snippet, flags,
                    has_attachments, has_ics, body_fetched
             FROM mail_messages
             WHERE folder_id = ?1 {extra}
             ORDER BY date_ts DESC, uid DESC
             LIMIT ?2 OFFSET ?3"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                params![folder_id, limit.min(200) as i64, offset as i64],
                map_summary_row,
            )
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    /// Lists cached messages across all accounts' primary inbox folders (`special_use = 'inbox'`),
    /// sorted newest-first for the Unified Inbox view.
    pub fn list_unified_inbox_messages(
        &self,
        limit: usize,
        offset: usize,
        filter: Option<&str>,
    ) -> Result<Vec<MailMessageSummary>, String> {
        let conn = self.connect()?;
        let extra = match filter {
            Some("unread") => "AND (m.flags & 1) = 0",
            Some("flagged") => "AND (m.flags & 2) != 0",
            Some("calendar") => "AND m.has_ics = 1",
            Some("attachments") => "AND m.has_attachments = 1",
            _ => "",
        };
        let sql = format!(
            "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id, m.thread_key, m.subject,
                    m.from_json, m.to_json, m.date_ts, m.snippet, m.flags,
                    m.has_attachments, m.has_ics, m.body_fetched
             FROM mail_messages m
             JOIN mail_folders f ON f.id = m.folder_id
             WHERE f.special_use = 'inbox' {extra}
             ORDER BY m.date_ts DESC, m.uid DESC
             LIMIT ?1 OFFSET ?2"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(
                params![limit.min(200) as i64, offset as i64],
                map_summary_row,
            )
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn search_messages(
        &self,
        account_id: Option<&str>,
        query: &str,
        limit: usize,
    ) -> Result<Vec<MailMessageSummary>, String> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let capped = limit.min(100) as i64;
        let conn = self.connect()?;
        let fts_query = sanitize_fts_query(trimmed);
        let fts_sql = if account_id.is_some() {
            "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id, m.thread_key, m.subject,
                    m.from_json, m.to_json, m.date_ts, m.snippet, m.flags,
                    m.has_attachments, m.has_ics, m.body_fetched
             FROM mail_messages_fts f
             JOIN mail_messages m ON m.rowid = f.rowid
             WHERE mail_messages_fts MATCH ?1 AND m.account_id = ?2
             ORDER BY m.date_ts DESC
             LIMIT ?3"
        } else {
            "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id, m.thread_key, m.subject,
                    m.from_json, m.to_json, m.date_ts, m.snippet, m.flags,
                    m.has_attachments, m.has_ics, m.body_fetched
             FROM mail_messages_fts f
             JOIN mail_messages m ON m.rowid = f.rowid
             WHERE mail_messages_fts MATCH ?1
             ORDER BY m.date_ts DESC
             LIMIT ?2"
        };
        let fts_results: Vec<MailMessageSummary> = {
            let mut stmt = conn.prepare(fts_sql).map_err(|e| e.to_string())?;
            let rows = if let Some(account_id) = account_id {
                stmt.query_map(params![fts_query, account_id, capped], map_summary_row)
            } else {
                stmt.query_map(params![fts_query, capped], map_summary_row)
            }
            .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        if !fts_results.is_empty() {
            return Ok(fts_results);
        }

        // Fallback substring match for short CJK terms (e.g. 2-char Chinese words inside unsegmented text).
        let like_pattern = format!(
            "%{}%",
            trimmed
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_")
        );
        let like_sql = if account_id.is_some() {
            "SELECT id, account_id, folder_id, uid, message_id, thread_key, subject,
                    from_json, to_json, date_ts, snippet, flags,
                    has_attachments, has_ics, body_fetched
             FROM mail_messages
             WHERE account_id = ?1 AND (
                subject LIKE ?2 ESCAPE '\\' OR
                from_text LIKE ?2 ESCAPE '\\' OR
                to_text LIKE ?2 ESCAPE '\\' OR
                snippet LIKE ?2 ESCAPE '\\' OR
                text_body LIKE ?2 ESCAPE '\\'
             )
             ORDER BY date_ts DESC
             LIMIT ?3"
        } else {
            "SELECT id, account_id, folder_id, uid, message_id, thread_key, subject,
                    from_json, to_json, date_ts, snippet, flags,
                    has_attachments, has_ics, body_fetched
             FROM mail_messages
             WHERE subject LIKE ?1 ESCAPE '\\' OR
                   from_text LIKE ?1 ESCAPE '\\' OR
                   to_text LIKE ?1 ESCAPE '\\' OR
                   snippet LIKE ?1 ESCAPE '\\' OR
                   text_body LIKE ?1 ESCAPE '\\'
             ORDER BY date_ts DESC
             LIMIT ?2"
        };
        let mut stmt = conn.prepare(like_sql).map_err(|e| e.to_string())?;
        let rows = if let Some(account_id) = account_id {
            stmt.query_map(params![account_id, like_pattern, capped], map_summary_row)
        } else {
            stmt.query_map(params![like_pattern, capped], map_summary_row)
        }
        .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn get_message_detail(&self, message_id: &str) -> Result<MailMessageDetail, String> {
        let conn = self.connect()?;
        let now = unix_timestamp_secs();
        let _ = conn.execute(
            "UPDATE mail_messages SET last_accessed_at = ?2 WHERE id = ?1",
            params![message_id, now],
        );
        let row = conn
            .query_row(
                "SELECT id, account_id, folder_id, uid, message_id, thread_key, subject,
                        from_json, to_json, date_ts, snippet, flags,
                        has_attachments, has_ics, body_fetched,
                        cc_json, reply_to_json, in_reply_to, references_json,
                        text_body, html_sanitized, has_remote_images
                 FROM mail_messages WHERE id = ?1",
                params![message_id],
                |row| {
                    let summary = map_summary_row(row)?;
                    let cc_raw: String = row.get(15)?;
                    let reply_to_raw: String = row.get(16)?;
                    let in_reply_to: Option<String> = row.get(17)?;
                    let refs_raw: String = row.get(18)?;
                    let text_body: String = row.get(19)?;
                    let html_sanitized: String = row.get(20)?;
                    let has_remote_images: i32 = row.get(21)?;
                    Ok((
                        summary,
                        serde_json::from_str::<Vec<MailAddress>>(&cc_raw).unwrap_or_default(),
                        serde_json::from_str::<Vec<MailAddress>>(&reply_to_raw).unwrap_or_default(),
                        in_reply_to,
                        serde_json::from_str::<Vec<String>>(&refs_raw).unwrap_or_default(),
                        text_body,
                        html_sanitized,
                        has_remote_images != 0,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "找不到该邮件".to_string())?;

        let attachments = {
            let mut stmt = conn
                .prepare(
                    "SELECT id, message_id, part_id, filename, content_type, size_bytes, cid, is_inline, cache_path
                     FROM mail_attachments WHERE message_id = ?1 ORDER BY rowid ASC",
                )
                .map_err(|e| e.to_string())?;
            let items = stmt
                .query_map(params![message_id], |r| {
                    let cache_path: Option<String> = r.get(8)?;
                    let downloaded = cache_path
                        .as_deref()
                        .map(|p| Path::new(p).exists())
                        .unwrap_or(false);
                    Ok(MailAttachmentInfo {
                        id: r.get(0)?,
                        message_id: r.get(1)?,
                        part_id: r.get(2)?,
                        filename: r.get(3)?,
                        content_type: r.get(4)?,
                        size_bytes: r.get::<_, i64>(5)?.max(0) as u64,
                        cid: r.get(6)?,
                        is_inline: r.get::<_, i32>(7)? != 0,
                        downloaded,
                    })
                })
                .map_err(|e| e.to_string())?;
            items
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        let invites = {
            let mut stmt = conn
                .prepare(
                    "SELECT id, message_id, ics_uid, method, summary, raw_ics, imported_object_id, rsvp_status
                     FROM mail_calendar_invites WHERE message_id = ?1 ORDER BY rowid ASC",
                )
                .map_err(|e| e.to_string())?;
            let items = stmt
                .query_map(params![message_id], |r| {
                    Ok(MailCalendarInvite {
                        id: r.get(0)?,
                        message_id: r.get(1)?,
                        ics_uid: r.get(2)?,
                        method: r.get(3)?,
                        summary: r.get(4)?,
                        raw_ics: r.get(5)?,
                        imported_object_id: r.get(6)?,
                        rsvp_status: r.get(7)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            items
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        Ok(MailMessageDetail {
            summary: row.0,
            cc: row.1,
            reply_to: row.2,
            in_reply_to: row.3,
            references: row.4,
            text_body: row.5,
            html_sanitized: row.6,
            has_remote_images: row.7,
            attachments,
            invites,
        })
    }

    pub fn update_flags_local(
        &self,
        message_id: &str,
        seen: Option<bool>,
        flagged: Option<bool>,
    ) -> Result<(String, u32, u32), String> {
        let mut conn = self.connect()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let (folder_id, uid, current_flags): (String, u32, u32) = tx
            .query_row(
                "SELECT folder_id, uid, flags FROM mail_messages WHERE id = ?1",
                params![message_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "找不到该邮件".to_string())?;
        let mut next = current_flags;
        if let Some(v) = seen {
            if v {
                next |= FLAG_SEEN;
            } else {
                next &= !FLAG_SEEN;
            }
        }
        if let Some(v) = flagged {
            if v {
                next |= FLAG_FLAGGED;
            } else {
                next &= !FLAG_FLAGGED;
            }
        }
        tx.execute(
            "UPDATE mail_messages SET flags = ?2 WHERE id = ?1",
            params![message_id, next],
        )
        .map_err(|e| e.to_string())?;
        let was_unread = (current_flags & FLAG_SEEN) == 0;
        let is_unread = (next & FLAG_SEEN) == 0;
        if was_unread != is_unread {
            let delta: i64 = if is_unread { 1 } else { -1 };
            tx.execute(
                "UPDATE mail_folders SET unread_count = MAX(0, unread_count + ?2) WHERE id = ?1",
                params![&folder_id, delta],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok((folder_id, uid, next))
    }

    pub fn remove_message_local(&self, message_id: &str) -> Result<(), String> {
        let conn = self.connect()?;
        conn.execute(
            "DELETE FROM mail_messages WHERE id = ?1",
            params![message_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removes the moved message from the source folder cache, updates local total/unread
    /// counts on both folders, and clears the destination folder's `synced_at` so the next
    /// visit automatically fetches the newly assigned remote UID.
    pub fn record_message_moved_local(
        &self,
        message_id: &str,
        from_folder_id: &str,
        to_folder_id: &str,
    ) -> Result<(), String> {
        let mut conn = self.connect()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let flags: Option<u32> = tx
            .query_row(
                "SELECT flags FROM mail_messages WHERE id = ?1",
                params![message_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let was_unread = flags.map(|bits| (bits & FLAG_SEEN) == 0).unwrap_or(false);
        let unread_delta: i64 = if was_unread { 1 } else { 0 };

        tx.execute(
            "DELETE FROM mail_messages WHERE id = ?1",
            params![message_id],
        )
        .map_err(|e| e.to_string())?;

        if flags.is_some() {
            tx.execute(
                "UPDATE mail_folders
                 SET total_count = MAX(0, total_count - 1),
                     unread_count = MAX(0, unread_count - ?2)
                 WHERE id = ?1",
                params![from_folder_id, unread_delta],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE mail_folders
                 SET total_count = total_count + 1,
                     unread_count = unread_count + ?2,
                     synced_at = NULL
                 WHERE id = ?1",
                params![to_folder_id, unread_delta],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removes locally cached messages in `folder_id` whose remote UIDs are no longer
    /// present on the IMAP server (deleted or moved on another device).
    pub fn prune_missing_uids(
        &self,
        folder_id: &str,
        present_uids: &[u32],
    ) -> Result<usize, String> {
        let mut conn = self.connect()?;
        let present: HashSet<u32> = present_uids.iter().copied().collect();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let stale_ids: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id, uid FROM mail_messages WHERE folder_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![folder_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
                })
                .map_err(|e| e.to_string())?;
            let mut stale = Vec::new();
            for row in rows {
                let (id, uid) = row.map_err(|e| e.to_string())?;
                if !present.contains(&uid) {
                    stale.push(id);
                }
            }
            stale
        };
        let count = stale_ids.len();
        for id in stale_ids {
            tx.execute("DELETE FROM mail_messages WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(count)
    }

    /// Removes a permanently deleted message locally and decrements folder total/unread counts.
    pub fn record_message_deleted_local(
        &self,
        message_id: &str,
        folder_id: &str,
    ) -> Result<(), String> {
        let mut conn = self.connect()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let flags: Option<u32> = tx
            .query_row(
                "SELECT flags FROM mail_messages WHERE id = ?1",
                params![message_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let was_unread = flags.map(|bits| (bits & FLAG_SEEN) == 0).unwrap_or(false);
        let unread_delta: i64 = if was_unread { 1 } else { 0 };

        tx.execute(
            "DELETE FROM mail_messages WHERE id = ?1",
            params![message_id],
        )
        .map_err(|e| e.to_string())?;

        if flags.is_some() {
            tx.execute(
                "UPDATE mail_folders
                 SET total_count = MAX(0, total_count - 1),
                     unread_count = MAX(0, unread_count - ?2)
                 WHERE id = ?1",
                params![folder_id, unread_delta],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Clears `synced_at` on a folder so the next visit or background sync re-fetches headers.
    pub fn invalidate_folder_sync(&self, folder_id: &str) -> Result<(), String> {
        let conn = self.connect()?;
        conn.execute(
            "UPDATE mail_folders SET synced_at = NULL WHERE id = ?1",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_invite_state(
        &self,
        invite_id: &str,
        imported_object_id: Option<&str>,
        rsvp_status: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.connect()?;
        conn.execute(
            "UPDATE mail_calendar_invites
             SET imported_object_id = COALESCE(?2, imported_object_id),
                 rsvp_status = COALESCE(?3, rsvp_status)
             WHERE id = ?1",
            params![invite_id, imported_object_id, rsvp_status],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }
}
