# ADR 0005 C0 原生命令与后台资源基线

> SPDX-License-Identifier: Apache-2.0

2026-12-18，Windows x64，Rust 1.92.0，`x86_64-pc-windows-msvc`。源码基线 `ae15595881ee407774c9ceb03a9c978082dbd98a`，采样时 crates 与 apps/client/src-tauri 无工作树变更。下列命令在仓库根目录执行。

```powershell
cargo tree --manifest-path apps/client/src-tauri/Cargo.toml --locked --offline -e features -i tano-native
cargo tree --manifest-path apps/client/src-tauri/Cargo.toml --locked --offline -e features -i tano-native --features dev-execution
Get-FileHash apps/client/src-tauri/target/release/tano.exe
node -e "console.log(require('node:child_process').execFileSync('apps/client/src-tauri/target/release/tano.exe',['--print-host-capabilities'],{encoding:'utf8',windowsHide:true}))"
```

- 两次依赖树检查均成功。默认桌面按注册表推导为 16 组模块、24 项能力、180 条命令。显式启用 `dev-execution` 增加 1 组、1 项能力、6 条命令。默认构建不能包含任何 `execution_*` 命令，见 `apps/client/src-tauri/tests/execution_gating.rs`。
- 现存本机 EXE 的 SHA-256 为 `1D42CA5B40F05F0C7AF3AD5072072EA389036080AB04AA50033AC20E55A924E3`，快照自报 0.22.1、windows、非移动端，实测 **17 组、25 项能力、186 条命令**，包含 `native.execution`。此文件早于基线提交，构建参数与源码 SHA 未核实，不能作为 stable 或该 SHA 的构建证明。仅执行快照分支，未启动界面或调用业务命令。
- 复核方法为从该 SHA 的 `crates/tano-native/src/ipc/mod.rs` 解析每个 `CommandModule.commands`（含常量展开），与对应 `generate_handler!` 尾段函数名逐组按顺序比较，11/11 一致。按 `crates/tano-host/src/ipc.rs` 的 `snapshot` 加入内建常量、`host_capabilities` 与 `apps/client/src-tauri/src/lib.rs` 的 `DESKTOP_APP_COMMANDS` 后排序，与 EXE 命令数组深比较，186/186 一致。表格按命令来源分组，不等于模块组数。凭据库为宿主能力，无独立命令组。
- 资源列表按基线代码静态追踪，路径相对 `crates/tano-native/src/`，前端路径相对 `packages/distro-docs/src/`。它记录创建条件和可见清理路径。此次快照不测活动端口、线程数量或实际撤销，C4 需另测。Tauri 插件、事件与自定义协议不计入 IPC 登记条数。

## 资源与归属

| 出厂模块或宿主 | 注册组与启动条件、资源 | 源码定位与回收缺口 |
| --- | --- | --- |
| L1 桌面壳与应用 | host.core、host.desktop、app.desktop。启动注册窗口、托盘、看门狗、对话框、打开器、文件系统、单实例及独立文件命令。看门狗启动独立监督线程 | `crates/tano-host/src/lib.rs:92–115`、`window/watchdog.rs:229`，`apps/client/src-tauri/src/lib.rs`。独立文件命令位于应用扩展分派，不能漏查 |
| tano.workspace | native.storage。启动管理 AppState，并注册 `tano-asset`。打开本地工作区后建立递归 watcher 和工作区锁，切换/关闭时随 Session 释放。存储组还包括终端、MCP 配置、Agent 记录、附件及对象操作 | `lib.rs` 中 Session、configure_with_commands，`ipc/workspace.rs`、`ipc/agent.rs`。协议访问不经过命令分派，远端会话也走该路径 |
| tano.editor.markdown、tano.attachments、tano.folder-home、tano.data-tables、tano.objects、tano.graph、tano.templates、tano.suggestions | 无独立原生命令组。文件/附件能力按需共享 storage，打印来自宿主。评论与修订面板订阅窗口内共享 5 秒刷新，隐藏暂停，末位退订停止 | `ipc/documents.rs`、`ipc/attachments.rs`、`documents/components/review/Document{Comments,Suggestions}.vue`、`packages/workbench/src/shell/background-refresh.ts`。停用上层模块不可撤销其他合法使用者的共享资源 |
| tano.git | native.git。前端轮询 30 秒，按条件自动同步。Git 查询按需创建进程树，前端 dispose 清定时器和观察器 | `git/store.ts:350`、`git/types.ts:87`、`workspace/git.rs:382`、`workspace/sync.rs`。停止轮询后仍需验证在途进程 |
| tano.plans | native.plans.personal 和 native.plans.sync。可见时 15 秒刷新、60 秒提醒检查，60 秒检查可同步连接（上次尝试超过 5 分钟），按需 OAuth 临时回调 | `plans/state/store.ts:275`、`plans/distro/contribution.ts:146`、`plan-sync/store.ts:350`、`plans/connections.rs:330`。前端清定时器不等于取消在途请求 |
| tano.mail | native.mail。启动管理账户锁、令牌锁与 OAuth 取消标记。前端初始化后过期账户延迟 1.5 秒同步，5 分钟轮询并监听可见性；按需 OAuth 回调、IMAP/SMTP 与缓存 | `mail/store.ts:129–181`、`mail/commands.rs:27–87`、`mail/oauth.rs:387`。有 OAuth 取消，无模块级原生停用钩子 |
| tano.ssh | native.ssh。启动管理 SshState，远程会话建立后持有传输和缓存，轮询间隔限制 2–60 秒；按需终端、远程查找与 MCP 部署 | `ssh/session.rs:38–54,130–141`、`ssh/transport.rs`、`lib.rs`。主窗口销毁取消挑战，RemoteSession 析构停止观察，需检查 Arc 余留及跨窗口持有 |
| tano.import | native.import。用户连接时临时绑定 OAuth 回调端口和发起外部请求 | `import/oauth.rs:160`、`import/connections.rs`。有 import_cancel，无按模块统一撤销 |
| tano.plugins 及沙箱模块 | native.plugins。启动管理原生调用与 OAuth 状态，按需 OAuth 监听、外部请求和原生调用。工作区插件事件延迟刷新。沙箱模块无独立原生命令组 | `plugins/runtime/workspace-plugins-state.ts:473`、`plugins/oauth.rs:292`、`plugins/oauth_loopback.rs:19`、`plugins/native.rs`。窗口销毁或主窗口恢复调用 PluginNativeState.stop_window，需独立检查 OAuth 任务 |
| tano.assistant | native.assistant。启动管理请求、连接、MCP 池、后台进程、检查点、LSP、PTY。前端 Agent 心跳 20 秒，语音、额度等按视图启用。模型/CLI、工具、子进程按调用启动 | `assistant/agents/agent-runner.ts:30`、`assistant/mod.rs:31–96`、`assistant/coding/{runtime,lsp,pty}.rs`、`assistant/mcp_client.rs`。窗口停止按标签取消请求，却全局 kill_all/clear 后台进程、PTY、LSP、MCP，影响其他持有者 |
| 现挂助手的活体桥 | native.live-bridge。链接即由 setup 调用 start，绑定 127.0.0.1 随机端口，写带令牌的应用数据文件，循环接受连接并派生任务。前端助手激活后才订阅事件 | `lib.rs`、`live_bridge.rs:80–115,154–200,510`、`assistant/distro/contribution.ts:112–125`。set_enabled 只改标记，cleanup 只清 pending 和发现文件，均未终止 accept 循环 |
| tano.execution | native.execution 仅显式开发构建。管理执行状态，提交后原生确认，确认后才允许启动任务 | `execution/mod.rs:215`、`execution/confirm.rs`、`lib.rs`。主窗销毁及恢复调用 cancel_all，保留 ADR 0004 独立确认 |
| tano.updates | host.updater。桌面激活调用 initialize，按检查结果继续更新，卸载重置控制器 | `updates/distro/contribution.ts`、`updates/controller.ts:47`、`crates/tano-host/src/updates.rs`。命令在 host_builtin_handler，先于业务组分派 |
| tano.ui-tree-inspector | 无独立组，窗口截图来自 host.desktop。检查器挂载后每秒按自动刷新开关检查 | `packages/workbench/src/ui-tree/components/UiTreeInspectorWindow.vue:618`。检查器关闭后仍需保留底座通用 AUTP 绑定 |

## Cargo 依赖与实际调用

- `git → storage + assistant`。Git 直接引用助手的唯一位置为 `workspace/git.rs:382` 的 `crate::assistant_cli::ProcessTree::attach`。进程树实现位于 `assistant/cli/mod.rs`，应提取共享机制并验证仅 git 构建。
- `plans → storage` 使用身份、锁、批量读及条件写入（`plans/personal.rs:2`、`plans/connections.rs:149`）。`ssh → storage` 使用工作区身份与共享会话。 `assistant → storage` 依赖 AppState（`assistant/mod.rs:271,1128`），反向还有 `lib.rs` 由 storage 编入 `assistant/agent.rs`、`assistant/files.rs`。最小模型连接拆分需保持无文件可用。
- `live-bridge → storage` 读取当前 AppState 会话，校验工作区 UUID（`live_bridge.rs:344`）。单独移除助手会失去前端事件处理。拆分时需迁移订阅并保留作用域验证。
- storage、mail、import、plugins、execution 没有声明其他本地 feature 依赖。依赖树仅证明 Cargo 选择，不证明单 feature 已能独立编译。桌面特有第三方 crate 多按平台声明，裁掉命令不保证移除依赖。

## 命令明细

按源码保留原顺序。最后一行仅限显式启用 execution。

| 来源 | 条数 | 命令 |
| --- | ---: | --- |
| host.core | 7 | `host_capabilities`、`runtime_platform`、`tab_drag_release`、`open_external_url`、`document_print_printers`、`document_print_preview`、`document_print_submit` |
| host.desktop | 6 | `main_webview_heartbeat`、`open_devtools`、`window_list_descriptors`、`window_capture_snapshot`、`window_set_minimize_to_tray`、`window_hide_to_tray` |
| host.updater | 4 | `update_status`、`update_check`、`update_download`、`update_install` |
| app.desktop | 5 | `startup_ready`、`shell_take_workspace`、`standalone_read`、`standalone_write`、`standalone_copy` |
| native.git | 2 | `workspace_git_query`、`workspace_sync` |
| native.plugins | 10 | `plugin_connections_list`、`plugin_connections_save`、`plugin_connections_remove`、`plugin_connections_request`、`plugin_connections_oauth_providers`、`plugin_connections_oauth_start`、`plugin_connections_oauth_status`、`plugin_connections_oauth_cancel`、`plugin_native_request`、`plugin_native_cancel` |
| native.live-bridge | 5 | `live_bridge_respond`、`live_bridge_status`、`live_bridge_set_enabled`、`live_bridge_malleable_read`、`live_bridge_malleable_write` |
| native.assistant | 41 | `assistant_protocol_version`、`assistant_connections`、`assistant_connection_key`、`assistant_cc_switch_scan`、`assistant_cc_switch_import`、`assistant_quota`、`assistant_quota_save`、`assistant_models`、`assistant_transcribe`、`assistant_connection_save`、`assistant_connection_remove`、`assistant_request`、`assistant_cancel`、`assistant_sessions_load`、`assistant_inbox_load`、`assistant_inbox_save`、`assistant_session_save`、`assistant_session_delete`、`assistant_external_sessions`、`assistant_external_result`、`assistant_code_read`、`assistant_code_edit`、`assistant_code_write`、`assistant_code_find`、`assistant_code_grep`、`assistant_code_project_rules`、`assistant_shell_exec`、`assistant_shell_task`、`assistant_code_rollback`、`assistant_lsp_diagnostics`、`assistant_pty_spawn`、`assistant_pty_write`、`assistant_pty_resize`、`assistant_pty_read`、`assistant_pty_list`、`assistant_pty_kill`、`assistant_mcp_servers_list`、`assistant_mcp_tool_call`、`assistant_web_fetch`、`assistant_skills_list`、`assistant_skill_read` |
| native.ssh | 19 | `ssh_hosts_list`、`ssh_host_save`、`ssh_quick_connect_parse`、`ssh_host_remove`、`ssh_connect`、`ssh_host_test`、`ssh_disconnect`、`ssh_reconnect`、`ssh_connection_status`、`ssh_challenge_respond`、`ssh_list_dir`、`ssh_mkdir`、`ssh_known_hosts_list`、`ssh_known_hosts_remove`、`ssh_settings_load`、`ssh_settings_save`、`ssh_mcp_sync`、`ssh_open_terminal`、`ssh_remote_search` |
| native.mail | 25 | `mail_presets_list`、`mail_oauth_authorize`、`mail_oauth_cancel`、`mail_accounts_list`、`mail_account_test`、`mail_account_save`、`mail_account_remove`、`mail_folders_list`、`mail_sync_account`、`mail_sync_folder`、`mail_messages_list`、`mail_messages_list_inbox`、`mail_messages_search`、`mail_message_get`、`mail_message_flags_update`、`mail_message_move`、`mail_message_delete`、`mail_invite_update`、`mail_attachment_download`、`mail_send`、`mail_cache_stats`、`mail_cache_clear`、`mail_drafts_list`、`mail_draft_save`、`mail_draft_delete` |
| native.plans.personal | 6 | `personal_plans_list`、`personal_plans_read`、`personal_plans_read_batch`、`personal_plans_reserve`、`personal_plans_create`、`personal_plans_write` |
| native.plans.sync | 8 | `plan_accounts_list`、`plan_account_save`、`plan_account_remove`、`plan_account_oauth`、`plan_remote_request`、`plan_sync_state_read`、`plan_sync_state_write`、`workspace_plans_read_recent` |
| native.import | 6 | `import_capabilities`、`import_accounts`、`import_connect`、`import_cancel`、`import_disconnect`、`import_request` |
| native.storage | 36 | `open_workspace`、`close_workspace`、`unregister_workspace`、`open_mobile_workspace`、`mobile_recycled`、`mobile_recover`、`search_documents`、`recent_workspaces`、`load_session`、`save_session`、`import_attachment`、`read_attachment`、`write_spreadsheet`、`export_attachment`、`export_document`、`refresh_workspace`、`reserve_reference_id`、`create_agent_record`、`read_document`、`read_documents_batch`、`write_document`、`create_document`、`create_folder`、`rename_document`、`remove_empty_folder`、`move_entry`、`remove_document`、`change_assistant_file`、`delete_workspace_object`、`reveal_workspace`、`open_workspace_entry`、`workspace_entry_path`、`duplicate_workspace_entry`、`open_workspace_terminal`、`agent_setup`、`agent_changes` |
| native.execution | 6 | `execution_list_backends`、`execution_submit`、`execution_status`、`execution_logs`、`execution_cancel`、`execution_read_artifact` |
