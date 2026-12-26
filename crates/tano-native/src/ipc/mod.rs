// SPDX-License-Identifier: Apache-2.0
#[cfg(feature = "storage")]
pub(crate) mod agent;
#[cfg(feature = "storage")]
pub(crate) mod attachments;
#[cfg(feature = "storage")]
pub(crate) mod documents;
#[cfg(feature = "storage")]
pub(crate) mod workspace;

use tano_host::{CommandModule, HostBuilder};

#[cfg(feature = "plans")]
use crate::personal_plans;

#[cfg(all(desktop, any(feature = "models-extensions", feature = "agent-harness")))]
use crate::assistant;
#[cfg(all(desktop, feature = "browser"))]
use crate::browser;
#[cfg(all(desktop, feature = "execution"))]
use crate::execution;
#[cfg(all(desktop, feature = "import"))]
use crate::import_connections;
#[cfg(all(desktop, feature = "mail"))]
use crate::mail;
#[cfg(all(desktop, feature = "plans"))]
use crate::plan_connections;
#[cfg(all(desktop, feature = "ssh"))]
use crate::ssh;
#[cfg(all(desktop, feature = "terminal"))]
use crate::terminal;
#[cfg(all(desktop, feature = "plugins"))]
use crate::{plugin_connections, plugin_native, plugin_oauth};
#[cfg(all(desktop, feature = "git"))]
use crate::{workspace_git, workspace_sync};

#[cfg(feature = "storage")]
const STORAGE_COMMANDS: &[&str] = &[
    "open_workspace",
    "init_unified_space",
    "mount_workspace",
    "unmount_workspace",
    "close_workspace",
    "unregister_workspace",
    "open_mobile_workspace",
    "mobile_recycled",
    "mobile_recover",
    "search_documents",
    "recent_workspaces",
    "peek_workspace_entries",
    "load_session",
    "save_session",
    "import_attachment",
    "read_attachment",
    "write_spreadsheet",
    "export_attachment",
    "export_document",
    "refresh_workspace",
    "reserve_reference_id",
    "create_agent_record",
    "read_document",
    "read_documents_batch",
    "write_document",
    "create_document",
    "create_folder",
    "rename_document",
    "remove_empty_folder",
    "move_entry",
    "remove_document",
    "change_assistant_file",
    "delete_workspace_object",
    "reveal_workspace",
    "open_workspace_entry",
    "workspace_entry_path",
    "duplicate_workspace_entry",
    "open_workspace_terminal",
    "agent_setup",
    "agent_changes",
];

#[cfg(feature = "plans")]
const PERSONAL_PLAN_COMMANDS: &[&str] = &[
    "personal_plans_list",
    "personal_plans_read",
    "personal_plans_read_batch",
    "personal_plans_reserve",
    "personal_plans_create",
    "personal_plans_write",
];

#[cfg(all(desktop, feature = "plans"))]
const DESKTOP_PLAN_COMMANDS: &[&str] = &[
    "plan_accounts_list",
    "plan_account_save",
    "plan_account_remove",
    "plan_account_oauth",
    "plan_remote_request",
    "plan_sync_state_read",
    "plan_sync_state_write",
    "workspace_plans_read_recent",
];

#[cfg(all(desktop, feature = "import"))]
const IMPORT_COMMANDS: &[&str] = &[
    "import_capabilities",
    "import_accounts",
    "import_connect",
    "import_cancel",
    "import_disconnect",
    "import_request",
];

#[cfg(all(desktop, feature = "execution"))]
const EXECUTION_COMMANDS: &[&str] = &[
    "execution_list_backends",
    "execution_submit",
    "execution_status",
    "execution_logs",
    "execution_cancel",
    "execution_read_artifact",
];

#[cfg(all(desktop, feature = "terminal"))]
const TERMINAL_COMMANDS: &[&str] = &[
    "terminal_spawn",
    "terminal_write",
    "terminal_resize",
    "terminal_kill",
    "terminal_list",
];

#[cfg(all(desktop, feature = "browser"))]
const BROWSER_COMMANDS: &[&str] = &[
    "browser_open",
    "browser_navigate",
    "browser_set_bounds",
    "browser_sample_edge",
    "browser_reload",
    "browser_history",
    "browser_set_zoom",
    "browser_print",
    "browser_find",
    "browser_clear_data",
    "browser_close",
    "browser_list",
];

/// Register all Cargo-enabled `tano-native` command modules into `tano-host`.
pub(crate) fn register_modules(mut builder: HostBuilder) -> HostBuilder {
    #[cfg(all(desktop, feature = "model-gateway"))]
    {
        const COMMANDS: &[&str] = &[
            "model_gateway_configure",
            "model_gateway_complete",
            "model_gateway_client_config",
            "model_gateway_start",
            "model_gateway_stop",
            "model_gateway_status",
            "model_gateway_issue_client",
            "model_gateway_revoke_client",
            "model_gateway_revoke_connection",
        ];
        builder = builder.register_module(CommandModule {
            id: "native.model-gateway",
            capabilities: &["native.model-gateway"],
            commands: COMMANDS,
            matcher: |cmd| COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                crate::model_gateway::model_gateway_configure,
                crate::model_gateway::model_gateway_complete,
                crate::model_gateway::model_gateway_client_config,
                crate::model_gateway::model_gateway_start,
                crate::model_gateway::model_gateway_stop,
                crate::model_gateway::model_gateway_status,
                crate::model_gateway::model_gateway_issue_client,
                crate::model_gateway::model_gateway_revoke_client,
                crate::model_gateway::model_gateway_revoke_connection,
            ],
        });
    }
    #[cfg(all(desktop, feature = "models"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.models",
            capabilities: &["native.models"],
            commands: &[
                "models_authorize",
                "models_forget",
                "models_cancel",
                "models_complete",
            ],
            matcher: |cmd| {
                matches!(
                    cmd,
                    "models_authorize" | "models_forget" | "models_cancel" | "models_complete"
                )
            },
            handler: tauri::generate_handler![
                crate::models::models_authorize,
                crate::models::models_forget,
                crate::models::models_cancel,
                crate::models::models_complete,
            ],
        });
    }
    #[cfg(all(desktop, feature = "git"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.git",
            capabilities: &["native.git", "native.sync"],
            commands: &["workspace_git_query", "workspace_sync"],
            matcher: |cmd| matches!(cmd, "workspace_git_query" | "workspace_sync"),
            handler: tauri::generate_handler![
                workspace_git::workspace_git_query,
                workspace_sync::workspace_sync,
            ],
        });
    }

    #[cfg(all(desktop, feature = "plugins"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.plugins",
            capabilities: &["native.plugins", "native.plugin-connections"],
            commands: &[
                "plugin_connections_list",
                "plugin_connections_save",
                "plugin_connections_remove",
                "plugin_connections_request",
                "plugin_connections_oauth_providers",
                "plugin_connections_oauth_start",
                "plugin_connections_oauth_status",
                "plugin_connections_oauth_cancel",
                "plugin_native_request",
                "plugin_native_cancel",
            ],
            matcher: |cmd| {
                cmd.starts_with("plugin_connections_")
                    || matches!(cmd, "plugin_native_request" | "plugin_native_cancel")
            },
            handler: tauri::generate_handler![
                plugin_connections::plugin_connections_list,
                plugin_connections::plugin_connections_save,
                plugin_connections::plugin_connections_remove,
                plugin_connections::plugin_connections_request,
                plugin_oauth::plugin_connections_oauth_providers,
                plugin_oauth::plugin_connections_oauth_start,
                plugin_oauth::plugin_connections_oauth_status,
                plugin_oauth::plugin_connections_oauth_cancel,
                plugin_native::plugin_native_request,
                plugin_native::plugin_native_cancel,
            ],
        });
    }

    #[cfg(all(desktop, feature = "agent-gateway"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.live-bridge",
            capabilities: &["native.live-bridge"],
            commands: &[
                "live_bridge_respond",
                "live_bridge_take",
                "live_bridge_status",
                "live_bridge_malleable_read",
                "live_bridge_malleable_write",
            ],
            matcher: |cmd| cmd.starts_with("live_bridge_"),
            handler: tauri::generate_handler![
                crate::live_bridge::live_bridge_respond,
                crate::live_bridge::live_bridge_take,
                crate::live_bridge::live_bridge_status,
                crate::live_bridge::live_bridge_malleable_read,
                crate::live_bridge::live_bridge_malleable_write,
            ],
        });
    }

    #[cfg(all(desktop, feature = "models-extensions"))]
    {
        const MODELS_EXTENSIONS_COMMANDS: &[&str] = &[
            "assistant_protocol_version",
            "assistant_connections",
            "assistant_connection_key",
            "assistant_cc_switch_scan",
            "assistant_cc_switch_import",
            "assistant_quota",
            "assistant_quota_save",
            "assistant_models",
            "assistant_transcribe",
            "assistant_connection_save",
            "assistant_connection_remove",
            "assistant_catalog_cancel",
        ];
        builder = builder.register_module(CommandModule {
            id: "native.models-extensions",
            capabilities: &["native.models-extensions"],
            commands: MODELS_EXTENSIONS_COMMANDS,
            matcher: |cmd| MODELS_EXTENSIONS_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                assistant::assistant_protocol_version,
                assistant::assistant_connections,
                assistant::assistant_connection_key,
                assistant::cc_switch::assistant_cc_switch_scan,
                assistant::cc_switch::assistant_cc_switch_import,
                assistant::quota::assistant_quota,
                assistant::quota::assistant_quota_save,
                assistant::catalog::assistant_models,
                assistant::transcribe::assistant_transcribe,
                assistant::assistant_connection_save,
                assistant::assistant_connection_remove,
                assistant::catalog::assistant_catalog_cancel,
            ],
        });
    }

    #[cfg(all(desktop, feature = "agent-harness"))]
    {
        const AGENT_HARNESS_COMMANDS: &[&str] = &[
            "assistant_request",
            "assistant_cancel",
            "assistant_sessions_load",
            "assistant_inbox_load",
            "assistant_inbox_save",
            "assistant_session_save",
            "assistant_session_delete",
            "assistant_external_sessions",
            "assistant_external_result",
            "assistant_code_read",
            "assistant_code_edit",
            "assistant_code_write",
            "assistant_code_find",
            "assistant_code_grep",
            "assistant_code_project_rules",
            "assistant_shell_exec",
            "assistant_shell_task",
            "assistant_code_rollback",
            "assistant_lsp_diagnostics",
            "assistant_pty_spawn",
            "assistant_pty_write",
            "assistant_pty_resize",
            "assistant_pty_read",
            "assistant_pty_list",
            "assistant_pty_kill",
            "assistant_mcp_servers_list",
            "assistant_mcp_tool_call",
            "assistant_web_fetch",
            "assistant_skills_list",
            "assistant_skill_read",
            "assistant_cli_models",
            "assistant_harness_protocol_version",
        ];
        builder = builder.register_module(CommandModule {
            id: "native.agent-harness",
            capabilities: &["native.agent-harness", "native.coding", "native.mcp-client"],
            commands: AGENT_HARNESS_COMMANDS,
            matcher: |cmd| AGENT_HARNESS_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                assistant::assistant_request,
                assistant::assistant_cancel,
                assistant::sessions::assistant_sessions_load,
                assistant::inbox::assistant_inbox_load,
                assistant::inbox::assistant_inbox_save,
                assistant::sessions::assistant_session_save,
                assistant::sessions::assistant_session_delete,
                assistant::sessions::assistant_external_sessions,
                assistant::sessions::assistant_external_result,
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
                assistant::catalog::assistant_cli_models,
                assistant::assistant_harness_protocol_version,
            ],
        });
    }

    #[cfg(all(desktop, feature = "ssh"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.ssh",
            capabilities: &["native.ssh"],
            commands: &[
                "ssh_open_workspace",
                "ssh_mount_workspace",
                "ssh_hosts_list",
                "ssh_host_save",
                "ssh_quick_connect_parse",
                "ssh_host_remove",
                "ssh_connect",
                "ssh_host_test",
                "ssh_disconnect",
                "ssh_reconnect",
                "ssh_connection_status",
                "ssh_challenge_respond",
                "ssh_list_dir",
                "ssh_mkdir",
                "ssh_known_hosts_list",
                "ssh_known_hosts_remove",
                "ssh_settings_load",
                "ssh_settings_save",
                "ssh_mcp_sync",
                "ssh_open_terminal",
                "ssh_remote_search",
            ],
            matcher: |cmd| cmd.starts_with("ssh_"),
            handler: tauri::generate_handler![
                ssh::ssh_open_workspace,
                ssh::ssh_mount_workspace,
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
            ],
        });
    }

    #[cfg(all(desktop, feature = "mail"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.mail",
            capabilities: &["native.mail"],
            commands: &[
                "mail_presets_list",
                "mail_oauth_authorize",
                "mail_oauth_cancel",
                "mail_accounts_list",
                "mail_account_test",
                "mail_account_save",
                "mail_account_remove",
                "mail_folders_list",
                "mail_sync_account",
                "mail_sync_folder",
                "mail_messages_list",
                "mail_messages_list_inbox",
                "mail_messages_search",
                "mail_message_get",
                "mail_message_flags_update",
                "mail_message_move",
                "mail_message_delete",
                "mail_invite_update",
                "mail_attachment_download",
                "mail_send",
                "mail_cache_stats",
                "mail_cache_clear",
                "mail_drafts_list",
                "mail_draft_save",
                "mail_draft_delete",
            ],
            matcher: |cmd| cmd.starts_with("mail_"),
            handler: tauri::generate_handler![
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
            ],
        });
    }

    #[cfg(feature = "plans")]
    {
        builder = builder.register_module(CommandModule {
            id: "native.plans.personal",
            capabilities: &["native.plans"],
            commands: PERSONAL_PLAN_COMMANDS,
            matcher: |cmd| PERSONAL_PLAN_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                personal_plans::personal_plans_list,
                personal_plans::personal_plans_read,
                personal_plans::personal_plans_read_batch,
                personal_plans::personal_plans_reserve,
                personal_plans::personal_plans_create,
                personal_plans::personal_plans_write,
            ],
        });
    }

    #[cfg(all(desktop, feature = "plans"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.plans.sync",
            capabilities: &["native.plans", "native.plan-sync"],
            commands: DESKTOP_PLAN_COMMANDS,
            matcher: |cmd| DESKTOP_PLAN_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                plan_connections::plan_accounts_list,
                plan_connections::plan_account_save,
                plan_connections::plan_account_remove,
                plan_connections::plan_account_oauth,
                plan_connections::plan_remote_request,
                plan_connections::plan_sync_state_read,
                plan_connections::plan_sync_state_write,
                crate::plans::aggregate::workspace_plans_read_recent,
            ],
        });
    }

    #[cfg(all(desktop, feature = "import"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.import",
            capabilities: &["native.import"],
            commands: IMPORT_COMMANDS,
            matcher: |cmd| IMPORT_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                import_connections::import_capabilities,
                import_connections::import_accounts,
                import_connections::import_connect,
                import_connections::import_cancel,
                import_connections::import_disconnect,
                import_connections::import_request,
            ],
        });
    }

    #[cfg(feature = "storage")]
    {
        builder = builder.register_module(CommandModule {
            id: "native.storage",
            capabilities: &["native.storage", "native.documents", "native.attachments"],
            commands: STORAGE_COMMANDS,
            matcher: |cmd| STORAGE_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                workspace::open_workspace,
                workspace::init_unified_space,
                workspace::mount_workspace,
                workspace::unmount_workspace,
                workspace::close_workspace,
                workspace::unregister_workspace,
                workspace::open_mobile_workspace,
                workspace::mobile_recycled,
                workspace::mobile_recover,
                workspace::search_documents,
                workspace::recent_workspaces,
                workspace::peek_workspace_entries,
                workspace::load_session,
                workspace::save_session,
                attachments::import_attachment,
                attachments::read_attachment,
                attachments::write_spreadsheet,
                attachments::export_attachment,
                attachments::export_document,
                workspace::refresh_workspace,
                documents::reserve_reference_id,
                documents::create_agent_record,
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
            ],
        });
    }

    #[cfg(all(desktop, feature = "execution"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.execution",
            capabilities: &["native.execution"],
            commands: EXECUTION_COMMANDS,
            matcher: |cmd| EXECUTION_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                execution::execution_list_backends,
                execution::execution_submit,
                execution::execution_status,
                execution::execution_logs,
                execution::execution_cancel,
                execution::execution_read_artifact,
            ],
        });
    }

    #[cfg(all(desktop, feature = "terminal"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.terminal",
            capabilities: &["native.terminal"],
            commands: TERMINAL_COMMANDS,
            matcher: |cmd| TERMINAL_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                terminal::terminal_spawn,
                terminal::terminal_write,
                terminal::terminal_resize,
                terminal::terminal_kill,
                terminal::terminal_list,
            ],
        });
    }

    #[cfg(all(desktop, feature = "browser"))]
    {
        builder = builder.register_module(CommandModule {
            id: "native.browser",
            capabilities: &["native.browser"],
            commands: BROWSER_COMMANDS,
            matcher: |cmd| BROWSER_COMMANDS.contains(&cmd),
            handler: tauri::generate_handler![
                browser::browser_open,
                browser::browser_navigate,
                browser::browser_set_bounds,
                browser::browser_sample_edge,
                browser::browser_reload,
                browser::browser_history,
                browser::browser_set_zoom,
                browser::browser_print,
                browser::browser_find,
                browser::browser_clear_data,
                browser::browser_close,
                browser::browser_list,
            ],
        });
    }

    builder
}
