// SPDX-License-Identifier: Apache-2.0
//! Native-rendered execution confirmation and in-memory session authorization.
//!
//! Main-window DOM and JavaScript risk declarations (`read_only`, `auto-allow-session`)
//! are untrusted. Every native execution submission enters a native `pending` state first
//! and only spawns after explicit confirmation from an OS-native dialog (never WebView DOM),
//! or an in-memory native session grant strictly scoped to offline `local-container` jobs.

use std::collections::HashSet;
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use tauri::AppHandle;
#[cfg(not(windows))]
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

use super::process::is_sensitive_env_name;
use super::types::NativeExecutionSubmitRequest;

/// Default maximum wait duration for a human response to a native confirmation prompt.
pub const DEFAULT_CONFIRMATION_TIMEOUT: Duration = Duration::from_secs(120);

pub const BTN_ALLOW_ONCE: &str = "允许执行一次";
pub const BTN_ALLOW_SESSION: &str = "本会话允许同类离线容器";
pub const BTN_DENY: &str = "拒绝执行";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeConfirmationDecision {
    AllowOnce,
    AllowContainerSession,
    Deny,
}

pub type ConfirmationPrompter =
    dyn Fn(&NativeConfirmationSummary) -> Option<NativeConfirmationDecision> + Send + Sync;

/// Immutable in-memory key for `local-container` session authorization.
/// Never serialized to disk and never accepted from JavaScript parameters.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ContainerSessionGrantKey {
    pub image: String,
    pub command: String,
    pub args: Vec<String>,
}

impl ContainerSessionGrantKey {
    /// Returns `Some(key)` if and only if the request is eligible for native session grants:
    /// - `backend_kind == "local-container"`
    /// - non-empty whitespace-free `image`
    /// - `limits.network_policy == "none"` (no network enabled)
    /// - `workspace_access != "direct-write"`
    pub fn from_request(request: &NativeExecutionSubmitRequest) -> Option<Self> {
        if request.backend_kind != "local-container" {
            return None;
        }
        if request.limits.network_policy != "none" {
            return None;
        }
        if request.workspace_access == "direct-write" {
            return None;
        }
        let image = request
            .image
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.chars().any(char::is_whitespace))?;
        Some(Self {
            image: image.to_string(),
            command: request.command.clone(),
            args: request.args.clone(),
        })
    }
}

/// Structured fields rendered in the native OS confirmation dialog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeConfirmationSummary {
    pub job_id: String,
    pub backend: String,
    pub command_line: String,
    pub workdir: String,
    pub mounts_and_staging: String,
    pub env_allowlist: String,
    pub network_status: String,
    pub resource_limits: String,
    pub supports_session_grant: bool,
}

impl NativeConfirmationSummary {
    pub fn build(
        request: &NativeExecutionSubmitRequest,
        resolved_workdir: &Path,
        staging_dir: &Path,
    ) -> Self {
        let backend = if request.backend_kind == "local-container" {
            match request.image.as_deref().filter(|s| !s.trim().is_empty()) {
                Some(img) => format!(
                    "{} ({}, image: {})",
                    request.backend_id, request.backend_kind, img
                ),
                None => format!("{} ({})", request.backend_id, request.backend_kind),
            }
        } else {
            format!("{} ({})", request.backend_id, request.backend_kind)
        };

        let mut full_cmd = vec![shell_quote_display(&request.command)];
        for arg in &request.args {
            full_cmd.push(shell_quote_display(arg));
        }
        let command_line = full_cmd.join(" ");

        let workdir = if request.backend_kind == "local-container" {
            "/staging (容器内工作目录)".to_string()
        } else {
            resolved_workdir.display().to_string()
        };

        let mounts_and_staging = if request.backend_kind == "local-container" {
            match request.workspace_root.as_deref().filter(|s| !s.is_empty()) {
                Some(root) if request.workspace_access != "none" => format!(
                    "工作区只读卷: {} -> /workspace:ro\n输出暂存卷 (staging): {} -> /staging:rw",
                    root,
                    staging_dir.display()
                ),
                _ => format!(
                    "工作区挂载: 无 (none)\n输出暂存卷 (staging): {} -> /staging:rw",
                    staging_dir.display()
                ),
            }
        } else {
            match request.workspace_root.as_deref().filter(|s| !s.is_empty()) {
                Some(root) if request.workspace_access != "none" => format!(
                    "宿主机工作区路径: {} ({})\n输出暂存目录 (staging): {}",
                    root,
                    request.workspace_access,
                    staging_dir.display()
                ),
                _ => format!(
                    "工作区挂载: 无 (none)\n输出暂存目录 (staging): {}",
                    staging_dir.display()
                ),
            }
        };

        let baseline = if cfg!(windows) {
            "PATH, SYSTEMROOT, WINDIR, PATHEXT, COMSPEC, TMP/TEMP/TANO_STAGING_DIR"
        } else {
            "PATH, LANG, LC_ALL, TMP/TEMP/TMPDIR/TANO_STAGING_DIR"
        };
        let extra_env: Vec<String> = request
            .env_allowlist
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter(|name| !is_sensitive_env_name(name))
            .cloned()
            .collect();
        let blocked_env: Vec<String> = request
            .env_allowlist
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter(|name| is_sensitive_env_name(name))
            .cloned()
            .collect();
        let env_allowlist = match (extra_env.is_empty(), blocked_env.is_empty()) {
            (true, true) => format!("仅最小运行时基线 ({baseline})"),
            (false, true) => format!("基线 ({baseline}) + 白名单 [{}]", extra_env.join(", ")),
            (true, false) => format!(
                "仅基线 ({baseline})；已拦截敏感变量 [{}]",
                blocked_env.join(", ")
            ),
            (false, false) => format!(
                "基线 ({baseline}) + 白名单 [{}]；已拦截敏感变量 [{}]",
                extra_env.join(", "),
                blocked_env.join(", ")
            ),
        };

        let network_status = if request.backend_kind == "local-process" {
            "开启（宿主机进程不受容器网络命名空间隔离）".to_string()
        } else {
            match request.limits.network_policy.as_str() {
                "none" => "关闭 (--network none)".to_string(),
                "restricted" => "开启（受限策略 restricted）".to_string(),
                "full" => "开启（完全联网 full）".to_string(),
                other => format!("未知策略 ({other})"),
            }
        };

        let gpu_label = if request.limits.gpu.unwrap_or(false) {
            "请求 GPU"
        } else {
            "无 GPU"
        };
        let resource_limits = format!(
            "超时 {} ms | 内存上限 {} MB | CPU {:.2} 核 | {} | 单产物上限 {} B | 日志上限 {} B",
            request.limits.timeout_ms,
            request.limits.max_memory_mb,
            request.limits.max_cpu_cores,
            gpu_label,
            request.limits.max_artifact_bytes,
            request.limits.max_log_bytes
        );

        let supports_session_grant = ContainerSessionGrantKey::from_request(request).is_some();

        Self {
            job_id: request.job_id.clone(),
            backend,
            command_line,
            workdir,
            mounts_and_staging,
            env_allowlist,
            network_status,
            resource_limits,
            supports_session_grant,
        }
    }

    pub fn format_dialog_title(&self) -> String {
        "Tano 原生执行安全确认（开发频道）".to_string()
    }

    pub fn format_dialog_instruction(&self) -> String {
        format!("是否允许启动本地执行任务（{}）？", self.job_id)
    }

    pub fn format_dialog_message(&self) -> String {
        let mut msg = format!(
            "原生层不信任主窗口声明的风险等级，请核对以下真实执行参数：\n\n\
             • 后端：{}\n\
             • 完整命令与参数：{}\n\
             • 工作目录：{}\n\
             • 挂载卷与 staging 目录：\n  {}\n\
             • 环境变量白名单：{}\n\
             • 网络状态：{}\n\
             • 资源上限：{}",
            self.backend,
            self.command_line,
            self.workdir,
            self.mounts_and_staging.replace('\n', "\n  "),
            self.env_allowlist,
            self.network_status,
            self.resource_limits,
        );
        if self.supports_session_grant {
            msg.push_str(
                "\n\n提示：该任务为无网络本地容器任务，可选择「允许执行一次」或「本会话允许同类离线容器」（仅限同一镜像、同一命令模板且不开网络）。",
            );
        } else {
            msg.push_str(
                "\n\n提示：本机受限进程或开启网络的任务每次均需单独原生确认，不支持会话自动放行。",
            );
        }
        msg
    }
}

fn shell_quote_display(token: &str) -> String {
    if token.is_empty() {
        return "\"\"".to_string();
    }
    if token
        .chars()
        .any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '&' | '|' | ';' | '$' | '`'))
    {
        format!("\"{}\"", token.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        token.to_string()
    }
}

/// Displays an OS-native modal dialog outside the WebView DOM, enforcing `timeout`.
/// - Windows: Win32 `TaskDialogIndirect` (Common Controls v6) with custom buttons and default focus on `Deny`.
/// - macOS / Linux: `tauri-plugin-dialog` native OS message dialog (`NSAlert` / GTK / XDG Portal).
pub fn prompt_with_tauri_dialog(
    app: &AppHandle,
    summary: &NativeConfirmationSummary,
    timeout: Duration,
) -> Option<NativeConfirmationDecision> {
    #[cfg(windows)]
    {
        let _ = app;
        let cloned = summary.clone();
        let (tx, rx) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let decision = show_windows_task_dialog(&cloned);
            let _ = tx.send(decision);
        });
        rx.recv_timeout(timeout).ok()
    }

    #[cfg(not(windows))]
    {
        let (tx, rx) = mpsc::sync_channel(1);
        let title = summary.format_dialog_title();
        let message = format!(
            "{}\n\n{}",
            summary.format_dialog_instruction(),
            summary.format_dialog_message()
        );
        let supports_session = summary.supports_session_grant;

        let buttons = if supports_session {
            MessageDialogButtons::YesNoCancelCustom(
                BTN_ALLOW_ONCE.to_string(),
                BTN_ALLOW_SESSION.to_string(),
                BTN_DENY.to_string(),
            )
        } else {
            MessageDialogButtons::OkCancelCustom(BTN_ALLOW_ONCE.to_string(), BTN_DENY.to_string())
        };

        app.dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .buttons(buttons)
            .show_with_result(move |result| {
                let decision = map_non_windows_dialog_result(result, supports_session);
                let _ = tx.send(decision);
            });

        rx.recv_timeout(timeout).ok()
    }
}

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn show_windows_task_dialog(summary: &NativeConfirmationSummary) -> NativeConfirmationDecision {
    use windows_sys::Win32::UI::Controls::{
        TaskDialogIndirect, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOGCONFIG_1,
        TASKDIALOG_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION, TDF_POSITION_RELATIVE_TO_WINDOW,
        TDF_SIZE_TO_CONTENT, TD_WARNING_ICON,
    };

    const ID_ALLOW_ONCE: i32 = 1001;
    const ID_ALLOW_SESSION: i32 = 1002;
    const ID_DENY: i32 = 2; // IDCANCEL so Escape / close [X] also maps to Deny

    let title = to_wide_null(&summary.format_dialog_title());
    let instruction = to_wide_null(&summary.format_dialog_instruction());
    let content = to_wide_null(&summary.format_dialog_message());

    let allow_once_text = to_wide_null(BTN_ALLOW_ONCE);
    let allow_session_text = to_wide_null(BTN_ALLOW_SESSION);
    let deny_text = to_wide_null(BTN_DENY);

    let buttons = if summary.supports_session_grant {
        vec![
            TASKDIALOG_BUTTON {
                nButtonID: ID_ALLOW_ONCE,
                pszButtonText: allow_once_text.as_ptr(),
            },
            TASKDIALOG_BUTTON {
                nButtonID: ID_ALLOW_SESSION,
                pszButtonText: allow_session_text.as_ptr(),
            },
            TASKDIALOG_BUTTON {
                nButtonID: ID_DENY,
                pszButtonText: deny_text.as_ptr(),
            },
        ]
    } else {
        vec![
            TASKDIALOG_BUTTON {
                nButtonID: ID_ALLOW_ONCE,
                pszButtonText: allow_once_text.as_ptr(),
            },
            TASKDIALOG_BUTTON {
                nButtonID: ID_DENY,
                pszButtonText: deny_text.as_ptr(),
            },
        ]
    };

    let config = TASKDIALOGCONFIG {
        cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: std::ptr::null_mut(),
        hInstance: std::ptr::null_mut(),
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION
            | TDF_SIZE_TO_CONTENT
            | TDF_POSITION_RELATIVE_TO_WINDOW,
        dwCommonButtons: 0,
        pszWindowTitle: title.as_ptr(),
        Anonymous1: TASKDIALOGCONFIG_0 {
            pszMainIcon: TD_WARNING_ICON,
        },
        pszMainInstruction: instruction.as_ptr(),
        pszContent: content.as_ptr(),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: ID_DENY,
        cRadioButtons: 0,
        pRadioButtons: std::ptr::null(),
        nDefaultRadioButton: 0,
        pszVerificationText: std::ptr::null(),
        pszExpandedInformation: std::ptr::null(),
        pszExpandedControlText: std::ptr::null(),
        pszCollapsedControlText: std::ptr::null(),
        Anonymous2: TASKDIALOGCONFIG_1 {
            pszFooterIcon: std::ptr::null(),
        },
        pszFooter: std::ptr::null(),
        pfCallback: None,
        lpCallbackData: 0,
        cxWidth: 0,
    };

    let mut pressed_button: i32 = ID_DENY;
    let mut radio_button: i32 = 0;
    let mut verification_checked: i32 = 0;

    let hr = unsafe {
        TaskDialogIndirect(
            &config,
            &mut pressed_button,
            &mut radio_button,
            &mut verification_checked,
        )
    };

    if hr != 0 {
        return NativeConfirmationDecision::Deny;
    }

    match pressed_button {
        ID_ALLOW_ONCE => NativeConfirmationDecision::AllowOnce,
        ID_ALLOW_SESSION if summary.supports_session_grant => {
            NativeConfirmationDecision::AllowContainerSession
        }
        _ => NativeConfirmationDecision::Deny,
    }
}

#[cfg(not(windows))]
fn map_non_windows_dialog_result(
    result: MessageDialogResult,
    supports_session: bool,
) -> NativeConfirmationDecision {
    match result {
        MessageDialogResult::Ok | MessageDialogResult::Yes => NativeConfirmationDecision::AllowOnce,
        MessageDialogResult::Custom(label) => {
            if label == BTN_ALLOW_ONCE {
                NativeConfirmationDecision::AllowOnce
            } else if supports_session && label == BTN_ALLOW_SESSION {
                NativeConfirmationDecision::AllowContainerSession
            } else {
                NativeConfirmationDecision::Deny
            }
        }
        MessageDialogResult::No | MessageDialogResult::Cancel | _ => {
            NativeConfirmationDecision::Deny
        }
    }
}

/// In-memory store of `local-container` session grants. Lives exclusively in `ExecutionState`.
#[derive(Default)]
pub struct NativeSessionGrantStore {
    grants: HashSet<ContainerSessionGrantKey>,
}

impl NativeSessionGrantStore {
    pub fn is_granted(&self, request: &NativeExecutionSubmitRequest) -> bool {
        let Some(key) = ContainerSessionGrantKey::from_request(request) else {
            return false;
        };
        self.grants.contains(&key)
    }

    pub fn record_grant(&mut self, request: &NativeExecutionSubmitRequest) -> bool {
        let Some(key) = ContainerSessionGrantKey::from_request(request) else {
            return false;
        };
        self.grants.insert(key);
        true
    }

    pub fn clear(&mut self) {
        self.grants.clear();
    }
}
