//! Tauri IPC command handlers for the desktop native mail client.
//! All IMAP blocking operations are dispatched off the main window thread via spawn_blocking.

use super::accounts;
use super::imap_client;
use super::mime;
use super::oauth;
use super::smtp_client;
use super::store::MailStore;
use super::types::{
    mail_presets_with_oauth, unix_timestamp_secs, validate_account_input, AppendSentPolicy,
    MailAccount, MailAccountInput, MailAuthKind, MailCacheStats, MailCredentials,
    MailDownloadedAttachment, MailDraft, MailFlagsPatch, MailFolder, MailMessageDetail,
    MailMessageSummary, MailOAuthInput, MailPreset, MailSendRequest, MailSendResult,
    MailSyncSummary, MailTestResult, TlsMode,
};
use base64::Engine;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::State;

#[derive(Default)]
pub struct MailState {
    account_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    token_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    oauth_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

fn send_result_after_retirement<T>(
    result: Result<T, String>,
    check: impl FnOnce() -> Result<(), String>,
) -> Result<T, String> {
    result.map_err(|error| {
        if check().is_err() {
            format!("{error}。发送结果未知，请检查发件箱后再重试")
        } else {
            error
        }
    })
}

#[cfg(test)]
mod retirement_tests {
    use super::*;

    #[test]
    fn retirement_send_error_reports_unknown_outcome_without_changing_other_results() {
        let retired = || Err("retired".to_string());
        let active = || Ok(());
        assert!(
            send_result_after_retirement::<()>(Err("retired".into()), retired)
                .unwrap_err()
                .contains("发送结果未知")
        );
        assert_eq!(
            send_result_after_retirement::<()>(Err("network".into()), active),
            Err("network".into())
        );
        assert_eq!(send_result_after_retirement(Ok(42), active), Ok(42));
    }
}

impl MailState {
    pub(crate) fn retire(&self) {
        self.cancel_oauth();
        // Keep locks shared with any in-flight blocking IMAP call. A later
        // generation must not race that call by acquiring a different lock.
        for locks in [&self.account_locks, &self.token_locks] {
            if let Ok(mut locks) = locks.lock() {
                locks.retain(|_, lock| Arc::strong_count(lock) > 1);
            }
        }
    }

    fn lock_for(&self, account_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self
            .account_locks
            .lock()
            .expect("mail account lock map poisoned");
        map.entry(account_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    fn token_lock_for(&self, account_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = self
            .token_locks
            .lock()
            .expect("mail token lock map poisoned");
        map.entry(account_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    fn begin_oauth(&self) -> Arc<AtomicBool> {
        let next = Arc::new(AtomicBool::new(false));
        let mut slot = self
            .oauth_cancel
            .lock()
            .expect("mail oauth cancel lock poisoned");
        if let Some(prev) = slot.replace(next.clone()) {
            prev.store(true, Ordering::SeqCst);
        }
        next
    }

    fn clear_oauth_if_current(&self, current: &Arc<AtomicBool>) {
        let mut slot = self
            .oauth_cancel
            .lock()
            .expect("mail oauth cancel lock poisoned");
        if slot
            .as_ref()
            .is_some_and(|existing| Arc::ptr_eq(existing, current))
        {
            *slot = None;
        }
    }

    pub fn cancel_oauth(&self) {
        let slot = self
            .oauth_cancel
            .lock()
            .expect("mail oauth cancel lock poisoned");
        if let Some(flag) = slot.as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }

    async fn resolve_credentials(
        &self,
        data_dir: &Path,
        account: &MailAccount,
        check: &(impl Fn() -> Result<(), String> + Sync),
    ) -> Result<MailCredentials, String> {
        check()?;
        if account.auth_kind == MailAuthKind::Password {
            return accounts::read_credentials(&account.id);
        }
        let lock = self.token_lock_for(&account.id);
        let _guard = lock.lock().await;
        check()?;
        let creds = accounts::read_credentials(&account.id)?;
        let now = unix_timestamp_secs();
        if !oauth::token_needs_refresh(&creds, now) {
            return Ok(creds);
        }
        let refreshed =
            oauth::refresh_microsoft_credentials(Some(data_dir), account, creds).await?;
        accounts::save_credentials(&account.id, &refreshed)?;
        Ok(refreshed)
    }
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::app_data(app)
}

#[tauri::command]
pub fn mail_presets_list(app: tauri::AppHandle) -> Vec<MailPreset> {
    let dir = data_dir(&app).ok();
    let outlook_configured = oauth::has_default_microsoft_config(dir.as_deref());
    mail_presets_with_oauth(outlook_configured)
}

#[tauri::command]
pub fn mail_oauth_cancel(state: State<'_, MailState>) {
    state.cancel_oauth();
}

#[tauri::command]
pub async fn mail_oauth_authorize(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    input: MailOAuthInput,
) -> Result<MailAccount, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "mail_oauth_authorize");
    check()?;
    let provider = input.provider.trim();
    if provider != "outlook" {
        return Err("目前仅 Outlook / Microsoft 365 使用 OAuth 2.0 授权登录".into());
    }
    let dir = data_dir(&app)?;
    let existing = match input.id.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        Some(existing_id) => Some(accounts::get_account(&dir, existing_id)?),
        None => None,
    };

    let override_client_id = input
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .or_else(|| {
            existing
                .as_ref()
                .and_then(|acc| acc.oauth_client_id.as_deref())
        });
    let override_tenant = input
        .oauth_tenant
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .or_else(|| {
            existing
                .as_ref()
                .and_then(|acc| acc.oauth_tenant.as_deref())
        });

    let config = oauth::resolve_microsoft_config(Some(&dir), override_client_id, override_tenant)?;
    let login_hint = Some(input.email.trim())
        .filter(|v| !v.is_empty())
        .or_else(|| existing.as_ref().map(|acc| acc.email.as_str()));

    let cancel = state.begin_oauth();
    let bundle_res = oauth::authorize_microsoft(&app, &config, login_hint, cancel.clone()).await;
    state.clear_oauth_if_current(&cancel);
    let bundle = bundle_res?;
    check()?;

    let email = bundle
        .email
        .or_else(|| {
            let candidate = input.email.trim();
            if candidate.is_empty() {
                None
            } else {
                Some(candidate.to_string())
            }
        })
        .or_else(|| existing.as_ref().map(|acc| acc.email.clone()))
        .ok_or_else(|| {
            "未能从 Microsoft 登录信息中识别邮箱地址，请先填写邮箱地址后重试。".to_string()
        })?;

    let display_name = {
        let explicit = input.display_name.trim();
        if !explicit.is_empty() {
            explicit.to_string()
        } else if let Some(name) = bundle.display_name {
            name
        } else if let Some(acc) = existing.as_ref() {
            acc.display_name.clone()
        } else {
            email.clone()
        }
    };
    let label = {
        let explicit = input.label.trim();
        if !explicit.is_empty() {
            explicit.to_string()
        } else if let Some(acc) = existing.as_ref() {
            acc.label.clone()
        } else {
            "Outlook".to_string()
        }
    };
    let imap_host = if !input.imap_host.trim().is_empty() {
        input.imap_host.trim().to_string()
    } else if let Some(acc) = existing.as_ref() {
        acc.imap_host.clone()
    } else {
        "outlook.office365.com".to_string()
    };
    let imap_port = if input.imap_port > 0 {
        input.imap_port
    } else if let Some(acc) = existing.as_ref() {
        acc.imap_port
    } else {
        993
    };
    let imap_tls = input
        .imap_tls
        .or_else(|| existing.as_ref().map(|acc| acc.imap_tls.clone()))
        .unwrap_or(TlsMode::Tls);
    let smtp_host = if !input.smtp_host.trim().is_empty() {
        input.smtp_host.trim().to_string()
    } else if let Some(acc) = existing.as_ref() {
        acc.smtp_host.clone()
    } else {
        "smtp.office365.com".to_string()
    };
    let smtp_port = if input.smtp_port > 0 {
        input.smtp_port
    } else if let Some(acc) = existing.as_ref() {
        acc.smtp_port
    } else {
        587
    };
    let smtp_tls = input
        .smtp_tls
        .or_else(|| existing.as_ref().map(|acc| acc.smtp_tls.clone()))
        .unwrap_or(TlsMode::Starttls);

    let preserved_refresh = bundle.refresh_token.or_else(|| {
        existing
            .as_ref()
            .and_then(|acc| accounts::read_credentials(&acc.id).ok())
            .and_then(|old| old.refresh_token)
    });

    let account_input = MailAccountInput {
        id: existing.as_ref().map(|acc| acc.id.clone()),
        provider: "outlook".to_string(),
        label,
        email: email.clone(),
        display_name,
        auth_kind: MailAuthKind::Oauth2Microsoft,
        oauth_client_id: Some(config.client_id),
        oauth_tenant: Some(config.tenant),
        imap_host,
        imap_port,
        imap_tls,
        smtp_host,
        smtp_port,
        smtp_tls,
        append_sent: AppendSentPolicy::Never,
        send_imap_id: false,
    };
    let creds = MailCredentials {
        username: email,
        password: String::new(),
        access_token: Some(bundle.access_token),
        refresh_token: preserved_refresh,
        expires_at: Some(bundle.expires_at),
    };
    accounts::save_account(&dir, account_input, Some(creds))
}

#[tauri::command]
pub fn mail_accounts_list(app: tauri::AppHandle) -> Result<Vec<MailAccount>, String> {
    let dir = data_dir(&app)?;
    accounts::list_accounts(&dir)
}

#[tauri::command]
pub async fn mail_account_test(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    input: MailAccountInput,
    credentials: MailCredentials,
) -> Result<MailTestResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "mail_account_test");
    check()?;
    let validated = validate_account_input(&input)?;
    if validated.auth_kind == MailAuthKind::Oauth2Microsoft {
        return Err("Outlook 账号请点击「使用 Microsoft 账号登录」完成授权与连接".into());
    }
    let account = MailAccount {
        id: validated
            .id
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        provider: validated.provider,
        label: validated.label,
        email: validated.email.clone(),
        display_name: validated.display_name,
        auth_kind: validated.auth_kind,
        oauth_client_id: validated.oauth_client_id,
        oauth_tenant: validated.oauth_tenant,
        imap_host: validated.imap_host,
        imap_port: validated.imap_port,
        imap_tls: validated.imap_tls,
        smtp_host: validated.smtp_host,
        smtp_port: validated.smtp_port,
        smtp_tls: validated.smtp_tls,
        append_sent: validated.append_sent,
        send_imap_id: validated.send_imap_id,
        created_at: 0,
    };
    let mut creds = credentials;
    if creds.username.trim().is_empty() {
        creds.username = account.email.clone();
    }
    if creds.password.is_empty() {
        return Err("请输入授权码或密码".into());
    }

    let imap_account = account.clone();
    let imap_creds = creds.clone();
    let test_guard = check.clone();
    let folder_count = tokio::task::spawn_blocking(move || {
        imap_client::test_imap(&test_guard, &imap_account, &imap_creds)
    })
    .await
    .map_err(|_| "IMAP 测试任务意外中断".to_string())??;

    check()?;
    crate::activation::while_active(&check, smtp_client::test_smtp(&account, &creds)).await?;

    Ok(MailTestResult {
        imap_ok: true,
        smtp_ok: true,
        folder_count,
        message: format!("连接成功：IMAP 已发现 {folder_count} 个文件夹，SMTP 认证通过。"),
    })
}

#[tauri::command]
pub fn mail_account_save(
    app: tauri::AppHandle,
    input: MailAccountInput,
    credentials: Option<MailCredentials>,
) -> Result<MailAccount, String> {
    let dir = data_dir(&app)?;
    accounts::save_account(&dir, input, credentials)
}

#[tauri::command]
pub async fn mail_account_remove(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    account_id: String,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "mail_account_remove");
    check()?;
    let lock = state.lock_for(&account_id);
    let _guard = lock.lock().await;
    check()?;
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.delete_account_data(&account_id)?;
    accounts::remove_account(&dir, &account_id)
}

#[tauri::command]
pub fn mail_folders_list(
    app: tauri::AppHandle,
    account_id: Option<String>,
) -> Result<Vec<MailFolder>, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.list_folders(account_id.as_deref())
}

#[tauri::command]
pub async fn mail_sync_account(
    webview: tauri::Webview,
    request: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    account_id: String,
) -> Result<MailSyncSummary, String> {
    let check = crate::activation::operation_guard(&webview, &request, "mail_sync_account");
    let lock = state.lock_for(&account_id);
    let _guard = lock.lock().await;
    check()?;
    let dir = data_dir(&app)?;
    let account = accounts::get_account(&dir, &account_id)?;
    let creds = state.resolve_credentials(&dir, &account, &check).await?;

    let sync_dir = dir.clone();
    tokio::task::spawn_blocking(move || {
        check()?;
        let store = MailStore::open(&sync_dir)?;
        let remote_folders = imap_client::list_remote_folders(&check, &account, &creds)?;
        check()?;
        let stored_folders = store.upsert_folders(&account.id, &remote_folders)?;

        let mut messages_added = 0usize;
        // Prioritize INBOX and Sent during account-wide sync for fast startup.
        let targets: Vec<&MailFolder> = stored_folders
            .iter()
            .filter(|f| matches!(f.special_use.as_deref(), Some("inbox") | Some("sent")))
            .collect();
        let sync_list: Vec<&MailFolder> = if targets.is_empty() {
            stored_folders.iter().take(1).collect()
        } else {
            targets
        };

        for folder in sync_list {
            check()?;
            let last_uid = store.max_uid_in_folder(&folder.id)?;
            let batch = imap_client::sync_folder_headers(
                &check,
                &account,
                &creds,
                &folder.remote_name,
                folder.uid_validity,
                last_uid,
            )?;
            check()?;
            if batch.uid_validity_changed {
                if let Some(new_val) = batch.uid_validity {
                    store.reset_folder_on_uidvalidity_change(&folder.id, new_val)?;
                }
            }
            messages_added += store.upsert_headers(
                &account.id,
                &folder.id,
                batch.uid_validity,
                batch.uid_next,
                batch.unread_count,
                batch.total_count,
                &batch.headers,
            )?;
            if !batch.flag_updates.is_empty() {
                store.update_known_flags(&folder.id, &batch.flag_updates)?;
            }
            if !batch.uid_validity_changed {
                if let Some(ref present) = batch.present_uids {
                    store.prune_missing_uids(&folder.id, present)?;
                }
            }
        }

        Ok(MailSyncSummary {
            account_id: account.id,
            folders_synced: stored_folders.len(),
            messages_added,
            synced_at: unix_timestamp_secs(),
        })
    })
    .await
    .map_err(|_| "邮箱同步任务意外中断".to_string())?
}

#[tauri::command]
pub async fn mail_sync_folder(
    webview: tauri::Webview,
    request: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    folder_id: String,
) -> Result<MailSyncSummary, String> {
    let check = crate::activation::operation_guard(&webview, &request, "mail_sync_folder");
    check()?;
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    let folder = store.get_folder(&folder_id)?;
    let lock = state.lock_for(&folder.account_id);
    let _guard = lock.lock().await;
    check()?;
    let account = accounts::get_account(&dir, &folder.account_id)?;
    let creds = state.resolve_credentials(&dir, &account, &check).await?;

    let sync_dir = dir.clone();
    tokio::task::spawn_blocking(move || {
        check()?;
        let store = MailStore::open(&sync_dir)?;
        let last_uid = store.max_uid_in_folder(&folder.id)?;
        let batch = imap_client::sync_folder_headers(
            &check,
            &account,
            &creds,
            &folder.remote_name,
            folder.uid_validity,
            last_uid,
        )?;
        check()?;
        if batch.uid_validity_changed {
            if let Some(new_val) = batch.uid_validity {
                store.reset_folder_on_uidvalidity_change(&folder.id, new_val)?;
            }
        }
        let messages_added = store.upsert_headers(
            &account.id,
            &folder.id,
            batch.uid_validity,
            batch.uid_next,
            batch.unread_count,
            batch.total_count,
            &batch.headers,
        )?;
        if !batch.flag_updates.is_empty() {
            store.update_known_flags(&folder.id, &batch.flag_updates)?;
        }
        if !batch.uid_validity_changed {
            if let Some(ref present) = batch.present_uids {
                store.prune_missing_uids(&folder.id, present)?;
            }
        }
        Ok(MailSyncSummary {
            account_id: account.id,
            folders_synced: 1,
            messages_added,
            synced_at: unix_timestamp_secs(),
        })
    })
    .await
    .map_err(|_| "文件夹同步任务意外中断".to_string())?
}

#[tauri::command]
pub fn mail_messages_list(
    app: tauri::AppHandle,
    folder_id: String,
    limit: Option<usize>,
    offset: Option<usize>,
    filter: Option<String>,
) -> Result<Vec<MailMessageSummary>, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.list_messages(
        &folder_id,
        limit.unwrap_or(50),
        offset.unwrap_or(0),
        filter.as_deref(),
    )
}

#[tauri::command]
pub fn mail_messages_list_inbox(
    app: tauri::AppHandle,
    limit: Option<usize>,
    offset: Option<usize>,
    filter: Option<String>,
) -> Result<Vec<MailMessageSummary>, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.list_unified_inbox_messages(limit.unwrap_or(80), offset.unwrap_or(0), filter.as_deref())
}

#[tauri::command]
pub fn mail_messages_search(
    app: tauri::AppHandle,
    account_id: Option<String>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<MailMessageSummary>, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.search_messages(account_id.as_deref(), &query, limit.unwrap_or(50))
}

#[tauri::command]
pub async fn mail_message_get(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    message_id: String,
    force_refresh: Option<bool>,
) -> Result<MailMessageDetail, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "mail_message_get");
    check()?;
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    let existing = store.get_message_detail(&message_id)?;
    if existing.summary.body_fetched && !force_refresh.unwrap_or(false) {
        return Ok(existing);
    }

    let folder = store.get_folder(&existing.summary.folder_id)?;
    let account = accounts::get_account(&dir, &existing.summary.account_id)?;
    let creds = state.resolve_credentials(&dir, &account, &check).await?;
    let uid = existing.summary.uid;
    let msg_id = message_id.clone();

    tokio::task::spawn_blocking(move || {
        let raw =
            imap_client::fetch_message_raw(&check, &account, &creds, &folder.remote_name, uid)?;
        let parsed = mime::parse_rfc822_body(&raw);
        let store = MailStore::open(&dir)?;
        check()?;
        store.store_message_body(&account.id, &msg_id, &parsed)?;
        store.get_message_detail(&msg_id)
    })
    .await
    .map_err(|_| "加载邮件正文中断".to_string())?
}

#[tauri::command]
pub async fn mail_message_flags_update(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    message_id: String,
    patch: MailFlagsPatch,
) -> Result<MailMessageDetail, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "mail_message_flags_update");
    check()?;
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    let (folder_id, uid, _next_flags) =
        store.update_flags_local(&message_id, patch.seen, patch.flagged)?;
    let folder = store.get_folder(&folder_id)?;
    let account = accounts::get_account(&dir, &folder.account_id)?;
    let creds = state.resolve_credentials(&dir, &account, &check).await?;

    let seen = patch.seen;
    let flagged = patch.flagged;
    tokio::task::spawn_blocking(move || {
        imap_client::update_remote_flags(
            &check,
            &account,
            &creds,
            &folder.remote_name,
            uid,
            seen,
            flagged,
        )
    })
    .await
    .map_err(|_| "更新邮件状态中断".to_string())??;

    store.get_message_detail(&message_id)
}

#[tauri::command]
pub async fn mail_message_move(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    message_id: String,
    target_folder_id: String,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "mail_message_move");
    check()?;
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    let detail = store.get_message_detail(&message_id)?;
    let from_folder = store.get_folder(&detail.summary.folder_id)?;
    let to_folder = store.get_folder(&target_folder_id)?;
    if from_folder.account_id != to_folder.account_id {
        return Err("不支持跨邮箱账号移动邮件".into());
    }
    if from_folder.id == to_folder.id {
        return Ok(());
    }
    let lock = state.lock_for(&from_folder.account_id);
    let _guard = lock.lock().await;
    let account = accounts::get_account(&dir, &from_folder.account_id)?;
    let creds = state.resolve_credentials(&dir, &account, &check).await?;
    let uid = detail.summary.uid;
    let from_remote = from_folder.remote_name.clone();
    let to_remote = to_folder.remote_name.clone();

    tokio::task::spawn_blocking(move || {
        imap_client::move_remote_message(&check, &account, &creds, &from_remote, &to_remote, uid)
    })
    .await
    .map_err(|_| "移动邮件中断".to_string())??;

    store.record_message_moved_local(&message_id, &from_folder.id, &to_folder.id)?;
    Ok(())
}

#[tauri::command]
pub async fn mail_message_delete(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    message_id: String,
) -> Result<(), String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "mail_message_delete");
    check()?;
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    let detail = store.get_message_detail(&message_id)?;
    let folder = store.get_folder(&detail.summary.folder_id)?;
    let lock = state.lock_for(&folder.account_id);
    let _guard = lock.lock().await;
    let account = accounts::get_account(&dir, &folder.account_id)?;
    let creds = state.resolve_credentials(&dir, &account, &check).await?;
    let uid = detail.summary.uid;
    let remote_folder = folder.remote_name.clone();

    tokio::task::spawn_blocking(move || {
        imap_client::delete_remote_message(&check, &account, &creds, &remote_folder, uid)
    })
    .await
    .map_err(|_| "永久删除邮件中断".to_string())??;

    store.record_message_deleted_local(&message_id, &folder.id)?;
    Ok(())
}

#[tauri::command]
pub fn mail_invite_update(
    app: tauri::AppHandle,
    invite_id: String,
    imported_object_id: Option<String>,
    rsvp_status: Option<String>,
) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.update_invite_state(
        &invite_id,
        imported_object_id.as_deref(),
        rsvp_status.as_deref(),
    )
}

#[tauri::command]
pub async fn mail_attachment_download(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    attachment_id: String,
) -> Result<MailDownloadedAttachment, String> {
    let check =
        crate::activation::operation_guard(&webview, &invocation, "mail_attachment_download");
    check()?;
    let dir = data_dir(&app)?;
    let dir_for_lookup = dir.clone();
    let att_id_for_lookup = attachment_id.clone();
    enum AttachmentLookup {
        Cached(MailDownloadedAttachment),
        Fetch {
            filename: String,
            content_type: String,
            part_index: usize,
            uid: u32,
            folder_remote_name: String,
            account: super::types::MailAccount,
        },
    }

    let lookup = tokio::task::spawn_blocking(move || {
        let store = MailStore::open(&dir_for_lookup)?;
        let (message_id, part_id, filename, content_type, _size_bytes, cache_path) =
            store.get_attachment_row(&att_id_for_lookup)?;
        if let Some(existing_path) = cache_path {
            if let Ok(bytes) = std::fs::read(&existing_path) {
                return Ok::<AttachmentLookup, String>(AttachmentLookup::Cached(
                    MailDownloadedAttachment {
                        id: att_id_for_lookup,
                        filename,
                        content_type,
                        size_bytes: bytes.len() as u64,
                        bytes_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
                    },
                ));
            }
        }
        let detail = store.get_message_detail(&message_id)?;
        let folder = store.get_folder(&detail.summary.folder_id)?;
        let account = accounts::get_account(&dir_for_lookup, &detail.summary.account_id)?;
        let part_index: usize = part_id
            .parse()
            .map_err(|_| "附件分片标识无效".to_string())?;
        Ok(AttachmentLookup::Fetch {
            filename,
            content_type,
            part_index,
            uid: detail.summary.uid,
            folder_remote_name: folder.remote_name,
            account,
        })
    })
    .await
    .map_err(|_| "读取附件元数据中断".to_string())??;

    let (filename, content_type, part_index, uid, folder_remote_name, account) = match lookup {
        AttachmentLookup::Cached(cached) => return Ok(cached),
        AttachmentLookup::Fetch {
            filename,
            content_type,
            part_index,
            uid,
            folder_remote_name,
            account,
        } => (
            filename,
            content_type,
            part_index,
            uid,
            folder_remote_name,
            account,
        ),
    };

    let creds = state.resolve_credentials(&dir, &account, &check).await?;
    let att_id = attachment_id.clone();

    let bytes = tokio::task::spawn_blocking(move || {
        let raw =
            imap_client::fetch_message_raw(&check, &account, &creds, &folder_remote_name, uid)?;
        let bytes = mime::extract_attachment_bytes(&raw, part_index)?;
        let store = MailStore::open(&dir)?;
        check()?;
        store.save_attachment_bytes(&account.id, &att_id, &bytes)?;
        Ok::<Vec<u8>, String>(bytes)
    })
    .await
    .map_err(|_| "下载附件中断".to_string())??;

    Ok(MailDownloadedAttachment {
        id: attachment_id,
        filename,
        content_type,
        size_bytes: bytes.len() as u64,
        bytes_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
    })
}

#[tauri::command]
pub async fn mail_send(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
    state: State<'_, MailState>,
    request: MailSendRequest,
) -> Result<MailSendResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "mail_send");
    check()?;
    let dir = data_dir(&app)?;
    let account = accounts::get_account(&dir, &request.account_id)?;
    let creds = state.resolve_credentials(&dir, &account, &check).await?;
    check()?;
    // Cancellation may race an SMTP server accepting DATA. Surface that
    // ambiguity rather than presenting an interrupted send as safe to retry.
    let (message_id, formatted_raw) = send_result_after_retirement(
        crate::activation::while_active(&check, smtp_client::send_mail(&account, &creds, &request))
            .await,
        &check,
    )?;

    let should_append = match account.append_sent {
        AppendSentPolicy::Never => false,
        AppendSentPolicy::Always | AppendSentPolicy::Auto => true,
    };

    let store = MailStore::open(&dir)?;
    let sent_folder = store
        .find_special_folder(&account.id, "sent")
        .ok()
        .flatten();

    let mut appended_to_sent = false;
    if should_append && check().is_ok() {
        if let Some(ref sent) = sent_folder {
            let append_account = account.clone();
            let append_creds = creds.clone();
            let remote_name = sent.remote_name.clone();
            let res = tokio::task::spawn_blocking(move || {
                imap_client::append_to_sent(
                    &check,
                    &append_account,
                    &append_creds,
                    &remote_name,
                    &formatted_raw,
                )
            })
            .await;
            if let Ok(Ok(())) = res {
                appended_to_sent = true;
            }
        }
    }

    if let Some(ref sent) = sent_folder {
        let _ = store.invalidate_folder_sync(&sent.id);
    }

    Ok(MailSendResult {
        message_id,
        appended_to_sent,
    })
}

#[tauri::command]
pub fn mail_cache_stats(app: tauri::AppHandle) -> Result<MailCacheStats, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.cache_stats()
}

#[tauri::command]
pub fn mail_cache_clear(app: tauri::AppHandle) -> Result<MailCacheStats, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.clear_cache()
}

#[tauri::command]
pub fn mail_drafts_list(
    app: tauri::AppHandle,
    account_id: Option<String>,
) -> Result<Vec<MailDraft>, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.list_drafts(account_id.as_deref())
}

#[tauri::command]
pub fn mail_draft_save(app: tauri::AppHandle, draft: MailDraft) -> Result<MailDraft, String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.save_draft(draft)
}

#[tauri::command]
pub fn mail_draft_delete(app: tauri::AppHandle, draft_id: String) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let store = MailStore::open(&dir)?;
    store.delete_draft(&draft_id)
}
