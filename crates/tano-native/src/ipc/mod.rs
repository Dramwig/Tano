pub(crate) mod agent;
pub(crate) mod attachments;
pub(crate) mod documents;
pub(crate) mod window;
pub(crate) mod workspace;

use crate::{personal_plans, printing, updates};

#[cfg(desktop)]
use crate::{
    assistant, import_connections, mail, plan_connections, plugin_connections, plugin_native,
    plugin_oauth, ssh, workspace_git, workspace_sync,
};

type InvokeHandler = fn(tauri::ipc::Invoke<tauri::Wry>) -> bool;

#[cfg(desktop)]
fn desktop_handler(command: &str) -> Option<InvokeHandler> {
    if command == "main_webview_heartbeat" {
        return Some(tauri::generate_handler![
            crate::window::watchdog::main_webview_heartbeat
        ]);
    }
    if command == "workspace_git_query" {
        return Some(tauri::generate_handler![workspace_git::workspace_git_query]);
    }
    if command == "workspace_sync" {
        return Some(tauri::generate_handler![workspace_sync::workspace_sync]);
    }
    if command.starts_with("plugin_connections_") {
        return Some(tauri::generate_handler![
            plugin_connections::plugin_connections_list,
            plugin_connections::plugin_connections_save,
            plugin_connections::plugin_connections_remove,
            plugin_connections::plugin_connections_request,
            plugin_oauth::plugin_connections_oauth_providers,
            plugin_oauth::plugin_connections_oauth_start,
            plugin_oauth::plugin_connections_oauth_status,
            plugin_oauth::plugin_connections_oauth_cancel,
        ]);
    }
    if matches!(command, "plugin_native_request" | "plugin_native_cancel") {
        return Some(tauri::generate_handler![
            plugin_native::plugin_native_request,
            plugin_native::plugin_native_cancel,
        ]);
    }
    if matches!(
        command,
        "open_devtools"
            | "window_list_descriptors"
            | "window_capture_snapshot"
            | "window_set_minimize_to_tray"
            | "window_hide_to_tray"
    ) {
        return Some(tauri::generate_handler![
            window::open_devtools,
            crate::window::capture::window_list_descriptors,
            crate::window::capture::window_capture_snapshot,
            crate::window::tray::window_set_minimize_to_tray,
            crate::window::tray::window_hide_to_tray,
        ]);
    }
    if command.starts_with("live_bridge_") {
        return Some(tauri::generate_handler![
            crate::live_bridge::live_bridge_respond,
            crate::live_bridge::live_bridge_status,
            crate::live_bridge::live_bridge_set_enabled,
            crate::live_bridge::live_bridge_malleable_read,
            crate::live_bridge::live_bridge_malleable_write,
        ]);
    }
    if command.starts_with("assistant_") {
        return Some(tauri::generate_handler![
            assistant::assistant_protocol_version,
            assistant::assistant_connections,
            assistant::assistant_connection_key,
            assistant::cc_switch::assistant_cc_switch_scan,
            assistant::cc_switch::assistant_cc_switch_import,
            assistant::quota::assistant_quota,
            assistant::quota::assistant_quota_save,
            assistant::assistant_models,
            assistant::assistant_transcribe,
            assistant::assistant_connection_save,
            assistant::assistant_connection_remove,
            assistant::assistant_request,
            assistant::assistant_cancel,
            assistant::assistant_sessions_load,
            assistant::inbox::assistant_inbox_load,
            assistant::inbox::assistant_inbox_save,
            assistant::assistant_session_save,
            assistant::assistant_session_delete,
            assistant::assistant_external_sessions,
            assistant::assistant_external_result,
            assistant::coding::assistant_code_read,
            assistant::coding::assistant_code_edit,
            assistant::coding::assistant_code_write,
            assistant::coding::assistant_code_find,
            assistant::coding::assistant_code_grep,
            assistant::coding::assistant_code_project_rules,
            assistant::coding::assistant_shell_exec,
            assistant::coding_runtime::assistant_shell_task,
            assistant::coding_runtime::assistant_code_rollback,
            assistant::lsp::assistant_lsp_diagnostics,
            assistant::pty::assistant_pty_spawn,
            assistant::pty::assistant_pty_write,
            assistant::pty::assistant_pty_resize,
            assistant::pty::assistant_pty_read,
            assistant::pty::assistant_pty_list,
            assistant::pty::assistant_pty_kill,
            assistant::mcp_client::assistant_mcp_servers_list,
            assistant::mcp_client::assistant_mcp_tool_call,
            assistant::web::assistant_web_fetch,
            assistant::skills::assistant_skills_list,
            assistant::skills::assistant_skill_read,
        ]);
    }
    if command.starts_with("ssh_") {
        return Some(tauri::generate_handler![
            ssh::ssh_hosts_list,
            ssh::ssh_host_save,
            ssh::ssh_quick_connect_parse,
            ssh::ssh_host_remove,
            ssh::ssh_connect,
            ssh::ssh_host_test,
            ssh::ssh_disconnect,
            ssh::ssh_reconnect,
            ssh::ssh_connection_status,
            ssh::ssh_challenge_respond,
            ssh::ssh_list_dir,
            ssh::ssh_mkdir,
            ssh::ssh_known_hosts_list,
            ssh::ssh_known_hosts_remove,
            ssh::ssh_settings_load,
            ssh::ssh_settings_save,
            ssh::ssh_mcp_sync,
            ssh::ssh_open_terminal,
            ssh::ssh_remote_search,
        ]);
    }
    if command.starts_with("mail_") {
        return Some(tauri::generate_handler![
            mail::commands::mail_presets_list,
            mail::commands::mail_oauth_authorize,
            mail::commands::mail_oauth_cancel,
            mail::commands::mail_accounts_list,
            mail::commands::mail_account_test,
            mail::commands::mail_account_save,
            mail::commands::mail_account_remove,
            mail::commands::mail_folders_list,
            mail::commands::mail_sync_account,
            mail::commands::mail_sync_folder,
            mail::commands::mail_messages_list,
            mail::commands::mail_messages_list_inbox,
            mail::commands::mail_messages_search,
            mail::commands::mail_message_get,
            mail::commands::mail_message_flags_update,
            mail::commands::mail_message_move,
            mail::commands::mail_message_delete,
            mail::commands::mail_invite_update,
            mail::commands::mail_attachment_download,
            mail::commands::mail_send,
            mail::commands::mail_cache_stats,
            mail::commands::mail_cache_clear,
            mail::commands::mail_drafts_list,
            mail::commands::mail_draft_save,
            mail::commands::mail_draft_delete,
        ]);
    }
    if matches!(
        command,
        "plan_accounts_list"
            | "plan_account_save"
            | "plan_account_remove"
            | "plan_account_oauth"
            | "plan_remote_request"
            | "plan_sync_state_read"
            | "plan_sync_state_write"
            | "workspace_plans_read_recent"
    ) {
        return Some(tauri::generate_handler![
            plan_connections::plan_accounts_list,
            plan_connections::plan_account_save,
            plan_connections::plan_account_remove,
            plan_connections::plan_account_oauth,
            plan_connections::plan_remote_request,
            plan_connections::plan_sync_state_read,
            plan_connections::plan_sync_state_write,
            crate::plans::aggregate::workspace_plans_read_recent,
        ]);
    }
    if matches!(
        command,
        "import_capabilities"
            | "import_accounts"
            | "import_connect"
            | "import_cancel"
            | "import_disconnect"
            | "import_request"
    ) {
        return Some(tauri::generate_handler![
            import_connections::import_capabilities,
            import_connections::import_accounts,
            import_connections::import_connect,
            import_connections::import_cancel,
            import_connections::import_disconnect,
            import_connections::import_request,
        ]);
    }
    None
}

fn core_handler() -> InvokeHandler {
    tauri::generate_handler![
        updates::update_status,
        updates::update_check,
        updates::update_download,
        updates::update_install,
        workspace::open_workspace,
        workspace::close_workspace,
        workspace::unregister_workspace,
        window::runtime_platform,
        window::tab_drag_release,
        workspace::open_mobile_workspace,
        workspace::mobile_recycled,
        workspace::mobile_recover,
        workspace::search_documents,
        workspace::recent_workspaces,
        workspace::load_session,
        workspace::save_session,
        attachments::import_attachment,
        attachments::read_attachment,
        attachments::write_spreadsheet,
        attachments::export_attachment,
        attachments::export_document,
        printing::document_print_printers,
        printing::document_print_preview,
        printing::document_print_submit,
        window::open_external_url,
        workspace::refresh_workspace,
        documents::reserve_reference_id,
        documents::create_agent_record,
        personal_plans::personal_plans_list,
        personal_plans::personal_plans_read,
        personal_plans::personal_plans_read_batch,
        personal_plans::personal_plans_reserve,
        personal_plans::personal_plans_create,
        personal_plans::personal_plans_write,
        documents::read_document,
        documents::read_documents_batch,
        documents::write_document,
        documents::create_document,
        documents::create_folder,
        documents::rename_document,
        documents::remove_empty_folder,
        documents::move_entry,
        documents::remove_document,
        documents::change_assistant_file,
        documents::delete_workspace_object,
        documents::reveal_workspace,
        documents::open_workspace_entry,
        documents::workspace_entry_path,
        documents::duplicate_workspace_entry,
        agent::open_workspace_terminal,
        agent::agent_setup,
        agent::agent_changes,
    ]
}

pub(crate) fn dispatch(
    invoke: tauri::ipc::Invoke<tauri::Wry>,
    commands: &'static [&'static str],
    extra: &(impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static),
) -> bool {
    let command = invoke.message.command();
    #[cfg(desktop)]
    if let Some(handler) = desktop_handler(command) {
        return handler(invoke);
    }
    if commands.contains(&command) {
        return extra(invoke);
    }
    core_handler()(invoke)
}
