// SPDX-License-Identifier: Apache-2.0
//! Official CLI Engine Mode runtime (E1: Codex `app-server` persistent session).
//!
//! Unlike the legacy ephemeral model-only pipe in `streaming.rs`, this runtime
//! keeps a single `codex app-server --listen stdio://` child process alive across
//! turns, injects a session-scoped `tano-mcp` server via `thread/start` config
//! overrides (without mutating global `~/.codex/config.toml`), mounts optional
//! session skill roots, and routes JSON-RPC approval requests back to Tano.

#[cfg(windows)]
use super::ProcessTree;
use super::{codex_error, limited, ReasoningEffort};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    future::Future,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::watch,
};

const ENGINE_OUTPUT_LIMIT: usize = 16_000_000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EngineProfile {
    /// Default safe profile: read-only sandbox; workspace edits flow through `tano-mcp` review proposals.
    #[default]
    Document,
    /// Developer profile: workspace-write sandbox with explicit per-action approval routed to Tano.
    Developer,
}

impl EngineProfile {
    pub fn sandbox_mode(self) -> &'static str {
        match self {
            Self::Document => "read-only",
            Self::Developer => "workspace-write",
        }
    }

    pub fn mcp_access_mode(self) -> &'static str {
        match self {
            Self::Document => "review",
            Self::Developer => "review",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInjection {
    pub command: String,
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

impl McpServerInjection {
    /// Build a session-scoped `tano-mcp` stdio server configuration without writing global CLI config.
    pub fn tano_workspace(
        node_or_bin: impl Into<String>,
        mcp_entry: Option<&Path>,
        workspace_root: &Path,
        profile: EngineProfile,
        session_token: Option<&str>,
    ) -> Self {
        let mut args = Vec::new();
        if let Some(entry) = mcp_entry {
            args.push(entry.to_string_lossy().into_owned());
        }
        args.push("--workspace".into());
        args.push(workspace_root.to_string_lossy().into_owned());
        args.push("--access".into());
        args.push(profile.mcp_access_mode().into());
        let mut env = BTreeMap::new();
        if let Some(token) = session_token.filter(|v| !v.is_empty()) {
            env.insert("TANO_LIVE_BRIDGE_TOKEN".into(), token.to_owned());
        }
        Self {
            command: node_or_bin.into(),
            args,
            env,
        }
    }

    pub fn to_codex_config(&self) -> Value {
        let mut obj = json!({
            "command": self.command,
            "args": self.args,
        });
        if !self.env.is_empty() {
            obj["env"] = json!(self.env);
        }
        obj
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EngineApprovalKind {
    CommandExecution,
    FileChange,
    Permissions,
    McpElicitation,
    LegacyExec,
    LegacyPatch,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineApprovalRequest {
    pub request_id: Value,
    pub method: String,
    pub kind: EngineApprovalKind,
    pub item_id: Option<String>,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub reason: Option<String>,
    pub server_name: Option<String>,
    pub raw_params: Value,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EngineApprovalDecision {
    ApproveOnce,
    ApproveForSession,
    Decline,
    Cancel,
}

impl EngineApprovalRequest {
    pub fn from_server_request(message: &Value) -> Option<Self> {
        let id = message.get("id")?.clone();
        let method = message.get("method")?.as_str()?;
        let kind = match method {
            "item/commandExecution/requestApproval" => EngineApprovalKind::CommandExecution,
            "item/fileChange/requestApproval" => EngineApprovalKind::FileChange,
            "item/permissions/requestApproval" => EngineApprovalKind::Permissions,
            "mcpServer/elicitation/request" => EngineApprovalKind::McpElicitation,
            "execCommandApproval" => EngineApprovalKind::LegacyExec,
            "applyPatchApproval" => EngineApprovalKind::LegacyPatch,
            _ => return None,
        };
        let params = message.get("params").cloned().unwrap_or(Value::Null);
        Some(Self {
            request_id: id,
            method: method.to_owned(),
            kind,
            item_id: params
                .get("itemId")
                .or_else(|| params.get("callId"))
                .and_then(Value::as_str)
                .map(str::to_owned),
            command: params
                .get("command")
                .and_then(Value::as_str)
                .map(str::to_owned),
            cwd: params.get("cwd").and_then(Value::as_str).map(str::to_owned),
            reason: params
                .get("reason")
                .and_then(Value::as_str)
                .map(str::to_owned),
            server_name: params
                .get("serverName")
                .and_then(Value::as_str)
                .map(str::to_owned),
            raw_params: params,
        })
    }

    /// Encode a schema-compliant JSON-RPC response payload for Codex `app-server` 0.179+.
    pub fn response_message(&self, decision: EngineApprovalDecision) -> Value {
        let result = match self.kind {
            EngineApprovalKind::CommandExecution | EngineApprovalKind::FileChange => {
                let code = match decision {
                    EngineApprovalDecision::ApproveOnce => "accept",
                    EngineApprovalDecision::ApproveForSession => "acceptForSession",
                    EngineApprovalDecision::Decline => "decline",
                    EngineApprovalDecision::Cancel => "cancel",
                };
                json!({ "decision": code })
            }
            EngineApprovalKind::LegacyExec | EngineApprovalKind::LegacyPatch => {
                let code = match decision {
                    EngineApprovalDecision::ApproveOnce => "approved",
                    EngineApprovalDecision::ApproveForSession => "approved_for_session",
                    EngineApprovalDecision::Decline => "denied",
                    EngineApprovalDecision::Cancel => "abort",
                };
                json!({ "decision": code })
            }
            EngineApprovalKind::Permissions => match decision {
                EngineApprovalDecision::ApproveOnce => json!({
                    "permissions": self.raw_params.get("permissions").cloned().unwrap_or_else(|| json!({})),
                    "scope": "turn"
                }),
                EngineApprovalDecision::ApproveForSession => json!({
                    "permissions": self.raw_params.get("permissions").cloned().unwrap_or_else(|| json!({})),
                    "scope": "session"
                }),
                EngineApprovalDecision::Decline | EngineApprovalDecision::Cancel => json!({
                    "permissions": {},
                    "scope": "turn"
                }),
            },
            EngineApprovalKind::McpElicitation => {
                let action = match decision {
                    EngineApprovalDecision::ApproveOnce
                    | EngineApprovalDecision::ApproveForSession => "accept",
                    EngineApprovalDecision::Decline => "decline",
                    EngineApprovalDecision::Cancel => "cancel",
                };
                json!({ "action": action })
            }
        };
        json!({
            "id": self.request_id,
            "result": result,
        })
    }

    /// In Document profile, native shell or direct file-write escalations are blocked at the host guardrail.
    pub fn blocked_by_document_profile(&self) -> bool {
        matches!(
            self.kind,
            EngineApprovalKind::CommandExecution
                | EngineApprovalKind::FileChange
                | EngineApprovalKind::Permissions
                | EngineApprovalKind::LegacyExec
                | EngineApprovalKind::LegacyPatch
        )
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum EngineEvent {
    Connected {
        thread_id: String,
    },
    TurnStarted {
        turn_id: Option<String>,
    },
    ReasoningDelta {
        delta: String,
    },
    TextDelta {
        delta: String,
    },
    ItemStarted {
        item_type: String,
        item_id: Option<String>,
    },
    ItemCompleted {
        item_type: String,
        item_id: Option<String>,
    },
    ApprovalRequested {
        request: EngineApprovalRequest,
    },
    Usage {
        input_tokens: u64,
        output_tokens: u64,
    },
    TurnCompleted {
        text: String,
    },
}

#[derive(Clone, Debug)]
pub struct CodexEngineStartOptions {
    pub cwd: PathBuf,
    pub profile: EngineProfile,
    pub model: Option<String>,
    pub developer_instructions: Option<String>,
    pub tano_mcp: Option<McpServerInjection>,
    pub extra_skill_roots: Vec<PathBuf>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct EngineTurnResult {
    pub text: String,
    pub usage: Value,
    pub approvals_handled: usize,
}

pub fn build_codex_engine_command(executable: &Path, directory: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .args(["app-server", "--listen", "stdio://"])
        .current_dir(directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}

/// Protocol-level persistent session over any stdio-like reader/writer pair.
pub struct CodexEngineTransport<R, W> {
    reader: R,
    writer: W,
    thread_id: String,
    profile: EngineProfile,
    next_id: u64,
}

impl<R: AsyncBufRead + Unpin, W: AsyncWrite + Unpin> CodexEngineTransport<R, W> {
    pub async fn start(
        mut reader: R,
        mut writer: W,
        options: &CodexEngineStartOptions,
    ) -> Result<Self, String> {
        let mut remaining = ENGINE_OUTPUT_LIMIT;
        let init_id = 0u64;
        write_json(
            &mut writer,
            &json!({
                "id": init_id,
                "method": "initialize",
                "params": {
                    "clientInfo": {
                        "name": "tano",
                        "title": "Tano",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }),
        )
        .await?;
        read_response(&mut reader, init_id, &mut remaining).await?;
        write_json(&mut writer, &json!({"method": "initialized"})).await?;

        let mut config = serde_json::Map::new();
        if let Some(mcp) = &options.tano_mcp {
            config.insert(
                "mcp_servers".into(),
                json!({ "tano": mcp.to_codex_config() }),
            );
        }
        let mut thread_params = json!({
            "ephemeral": false,
            "cwd": options.cwd.to_string_lossy(),
            "sandbox": options.profile.sandbox_mode(),
            "approvalPolicy": "on-request",
            "approvalsReviewer": "user",
        });
        if let Some(model) = options
            .model
            .as_deref()
            .filter(|m| !m.is_empty() && *m != "cli-default")
        {
            thread_params["model"] = json!(model);
        }
        if let Some(instructions) = options
            .developer_instructions
            .as_deref()
            .filter(|s| !s.is_empty())
        {
            thread_params["developerInstructions"] = json!(instructions);
        }
        if !config.is_empty() {
            thread_params["config"] = Value::Object(config);
        }

        let thread_req_id = 1u64;
        write_json(
            &mut writer,
            &json!({
                "id": thread_req_id,
                "method": "thread/start",
                "params": thread_params,
            }),
        )
        .await?;
        let started = read_response(&mut reader, thread_req_id, &mut remaining).await?;
        let thread_id = started
            .pointer("/thread/id")
            .and_then(Value::as_str)
            .ok_or_else(|| "Codex 引擎会话标识无效".to_owned())?
            .to_owned();

        let mut next_id = 2u64;
        if !options.extra_skill_roots.is_empty() {
            let roots: Vec<String> = options
                .extra_skill_roots
                .iter()
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            let skill_req_id = next_id;
            next_id += 1;
            write_json(
                &mut writer,
                &json!({
                    "id": skill_req_id,
                    "method": "skills/extraRoots/set",
                    "params": { "roots": roots },
                }),
            )
            .await?;
            let _ = read_response(&mut reader, skill_req_id, &mut remaining).await?;
        }

        Ok(Self {
            reader,
            writer,
            thread_id,
            profile: options.profile,
            next_id,
        })
    }

    pub fn thread_id(&self) -> &str {
        &self.thread_id
    }

    pub fn profile(&self) -> EngineProfile {
        self.profile
    }

    pub async fn run_turn<FE, FA, FutA>(
        &mut self,
        prompt: &str,
        effort: Option<ReasoningEffort>,
        mut cancelled: watch::Receiver<bool>,
        mut on_event: FE,
        mut on_approval: FA,
    ) -> Result<EngineTurnResult, String>
    where
        FE: FnMut(EngineEvent),
        FA: FnMut(EngineApprovalRequest) -> FutA,
        FutA: Future<Output = EngineApprovalDecision>,
    {
        if *cancelled.borrow() {
            return Err("已停止生成".into());
        }
        let turn_req_id = self.next_id;
        self.next_id += 1;
        let mut params = json!({
            "threadId": self.thread_id,
            "input": [{ "type": "text", "text": prompt }],
        });
        if let Some(effort) = effort {
            params["effort"] = json!(effort);
        }
        write_json(
            &mut self.writer,
            &json!({
                "id": turn_req_id,
                "method": "turn/start",
                "params": params,
            }),
        )
        .await?;

        let mut remaining = ENGINE_OUTPUT_LIMIT;
        let mut active_turn_id: Option<String> = None;
        let mut text = String::new();
        let mut final_item_text: Option<String> = None;
        let mut usage = Value::Null;
        let mut approvals_handled = 0usize;

        loop {
            let message = tokio::select! {
                biased;
                _ = cancelled.changed() => {
                    if let Some(tid) = active_turn_id.as_deref() {
                        let interrupt_id = self.next_id;
                        self.next_id += 1;
                        let _ = write_json(
                            &mut self.writer,
                            &json!({
                                "id": interrupt_id,
                                "method": "turn/interrupt",
                                "params": { "threadId": self.thread_id, "turnId": tid },
                            }),
                        ).await;
                    }
                    return Err("已停止生成".into());
                }
                msg = read_message(&mut self.reader, &mut remaining) => msg?,
            };

            // Handle JSON-RPC server-to-client approval requests.
            if message.get("method").is_some() && message.get("id").is_some() {
                if let Some(req) = EngineApprovalRequest::from_server_request(&message) {
                    approvals_handled += 1;
                    let decision = if self.profile == EngineProfile::Document
                        && req.blocked_by_document_profile()
                    {
                        EngineApprovalDecision::Decline
                    } else {
                        on_event(EngineEvent::ApprovalRequested {
                            request: req.clone(),
                        });
                        on_approval(req.clone()).await
                    };
                    write_json(&mut self.writer, &req.response_message(decision)).await?;
                    continue;
                }
                return Err(format!(
                    "不支持的 CLI 服务端请求：{}",
                    message["method"].as_str().unwrap_or("unknown")
                ));
            }

            if message.get("id").and_then(Value::as_u64) == Some(turn_req_id) {
                if message.get("error").is_some() {
                    return Err(codex_error(&message));
                }
                if let Some(tid) = message.pointer("/result/turn/id").and_then(Value::as_str) {
                    active_turn_id = Some(tid.to_owned());
                }
                continue;
            }

            let method = message.get("method").and_then(Value::as_str).unwrap_or("");
            let msg_params = message.get("params").unwrap_or(&Value::Null);
            if let Some(tid) = msg_params.get("threadId").and_then(Value::as_str) {
                if tid != self.thread_id {
                    continue;
                }
            }

            match method {
                "turn/started" => {
                    if let Some(tid) = msg_params.pointer("/turn/id").and_then(Value::as_str) {
                        active_turn_id = Some(tid.to_owned());
                    }
                    on_event(EngineEvent::TurnStarted {
                        turn_id: active_turn_id.clone(),
                    });
                }
                "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                    if let Some(delta) = msg_params.get("delta").and_then(Value::as_str) {
                        on_event(EngineEvent::ReasoningDelta {
                            delta: delta.to_owned(),
                        });
                    }
                }
                "item/agentMessage/delta" => {
                    if let Some(delta) = msg_params.get("delta").and_then(Value::as_str) {
                        text.push_str(delta);
                        on_event(EngineEvent::TextDelta {
                            delta: delta.to_owned(),
                        });
                    }
                }
                "item/started" => {
                    let item = &msg_params["item"];
                    on_event(EngineEvent::ItemStarted {
                        item_type: item["type"].as_str().unwrap_or("unknown").to_owned(),
                        item_id: item["id"].as_str().map(str::to_owned),
                    });
                }
                "item/completed" => {
                    let item = &msg_params["item"];
                    let item_type = item["type"].as_str().unwrap_or("unknown").to_owned();
                    if item_type == "agentMessage" {
                        if let Some(full) = item.get("text").and_then(Value::as_str) {
                            final_item_text = Some(full.to_owned());
                        }
                    }
                    on_event(EngineEvent::ItemCompleted {
                        item_type,
                        item_id: item["id"].as_str().map(str::to_owned),
                    });
                }
                "thread/tokenUsage/updated" => {
                    let last = &msg_params["tokenUsage"]["last"];
                    let input_tokens = last["inputTokens"].as_u64().unwrap_or(0);
                    let output_tokens = last["outputTokens"].as_u64().unwrap_or(0);
                    usage = json!({
                        "input_tokens": input_tokens,
                        "output_tokens": output_tokens,
                    });
                    on_event(EngineEvent::Usage {
                        input_tokens,
                        output_tokens,
                    });
                }
                "error" => {
                    if msg_params["willRetry"] != true {
                        return Err(codex_error(msg_params));
                    }
                }
                "turn/completed" => {
                    if msg_params["turn"]["status"] != "completed" {
                        return Err(codex_error(&msg_params["turn"]));
                    }
                    let resolved = final_item_text.unwrap_or(text);
                    on_event(EngineEvent::TurnCompleted {
                        text: resolved.clone(),
                    });
                    return Ok(EngineTurnResult {
                        text: resolved,
                        usage,
                        approvals_handled,
                    });
                }
                _ => {}
            }
        }
    }
}

/// Process-backed persistent Codex Engine session with Windows job-object teardown.
pub struct CodexEngineSession {
    child: Child,
    #[cfg(windows)]
    _tree: ProcessTree,
    transport: CodexEngineTransport<BufReader<ChildStdout>, ChildStdin>,
}

impl CodexEngineSession {
    pub async fn spawn(
        executable: &Path,
        options: &CodexEngineStartOptions,
    ) -> Result<Self, String> {
        let mut cmd = build_codex_engine_command(executable, &options.cwd);
        let mut child = cmd
            .spawn()
            .map_err(|_| "无法启动 Codex CLI 引擎，请检查安装及路径")?;
        #[cfg(windows)]
        let tree = match ProcessTree::attach(child.id().ok_or("Codex CLI 进程已退出")?) {
            Ok(tree) => tree,
            Err(error) => {
                let _ = child.kill().await;
                return Err(error);
            }
        };
        let stdin = child.stdin.take().ok_or("CLI 输入不可用")?;
        let stdout = child.stdout.take().ok_or("CLI 输出不可用")?;
        if let Some(stderr) = child.stderr.take() {
            tokio::spawn(async move {
                let _ = limited(stderr, 65_536).await;
            });
        }
        let transport = tokio::time::timeout(
            Duration::from_secs(30),
            CodexEngineTransport::start(BufReader::new(stdout), stdin, options),
        )
        .await
        .map_err(|_| "Codex CLI 引擎初始化超时".to_owned())??;

        Ok(Self {
            child,
            #[cfg(windows)]
            _tree: tree,
            transport,
        })
    }

    pub fn thread_id(&self) -> &str {
        self.transport.thread_id()
    }

    pub async fn run_turn<FE, FA, FutA>(
        &mut self,
        prompt: &str,
        effort: Option<ReasoningEffort>,
        cancelled: watch::Receiver<bool>,
        on_event: FE,
        on_approval: FA,
    ) -> Result<EngineTurnResult, String>
    where
        FE: FnMut(EngineEvent),
        FA: FnMut(EngineApprovalRequest) -> FutA,
        FutA: Future<Output = EngineApprovalDecision>,
    {
        self.transport
            .run_turn(prompt, effort, cancelled, on_event, on_approval)
            .await
    }

    pub async fn shutdown(mut self) {
        let _ = self.child.kill().await;
    }
}

async fn write_json(writer: &mut (impl AsyncWrite + Unpin), value: &Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(value).map_err(|_| "CLI 请求序列化失败")?;
    bytes.push(b'\n');
    writer
        .write_all(&bytes)
        .await
        .map_err(|_| "无法写入 CLI 引擎输入")?;
    writer
        .flush()
        .await
        .map_err(|_| "无法刷新 CLI 引擎输入".into())
}

async fn read_message(
    reader: &mut (impl AsyncBufRead + Unpin),
    remaining: &mut usize,
) -> Result<Value, String> {
    loop {
        let mut line = Vec::new();
        let count = (&mut *reader)
            .take((*remaining + 1) as u64)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| "CLI 引擎输出读取失败")?;
        if count > *remaining {
            return Err("CLI 引擎输出超过大小限制".into());
        }
        *remaining -= count;
        if count == 0 {
            return Err("Codex CLI 引擎意外关闭".into());
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        return serde_json::from_slice(&line).map_err(|_| "CLI 引擎输出格式无效".into());
    }
}

async fn read_response(
    reader: &mut (impl AsyncBufRead + Unpin),
    id: u64,
    remaining: &mut usize,
) -> Result<Value, String> {
    loop {
        let message = read_message(reader, remaining).await?;
        if message.get("id").and_then(Value::as_u64) != Some(id) {
            continue;
        }
        if message.get("error").is_some() {
            return Err(codex_error(&message));
        }
        return message
            .get("result")
            .cloned()
            .filter(Value::is_object)
            .ok_or_else(|| "CLI 引擎响应格式无效".to_owned());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{duplex, BufReader};

    async fn read_client_line(reader: &mut BufReader<tokio::io::DuplexStream>) -> Value {
        let mut line = String::new();
        reader.read_line(&mut line).await.expect("read line");
        serde_json::from_str(line.trim()).expect("valid json")
    }

    async fn send_server_line(writer: &mut tokio::io::DuplexStream, value: Value) {
        let mut bytes = serde_json::to_vec(&value).unwrap();
        bytes.push(b'\n');
        writer.write_all(&bytes).await.unwrap();
        writer.flush().await.unwrap();
    }

    #[tokio::test]
    async fn document_profile_injects_tano_mcp_and_reuses_persistent_thread() {
        let (client_in, mut server_out) = duplex(16_384);
        let (server_in, client_out) = duplex(16_384);

        let server = tokio::spawn(async move {
            let mut reader = BufReader::new(server_in);
            let init = read_client_line(&mut reader).await;
            assert_eq!(init["method"], "initialize");
            send_server_line(&mut server_out, json!({"id": init["id"], "result": {}})).await;

            let initialized = read_client_line(&mut reader).await;
            assert_eq!(initialized["method"], "initialized");

            let start = read_client_line(&mut reader).await;
            assert_eq!(start["method"], "thread/start");
            assert_eq!(start["params"]["ephemeral"], false);
            assert_eq!(start["params"]["sandbox"], "read-only");
            assert_eq!(start["params"]["approvalPolicy"], "on-request");
            assert_eq!(start["params"]["approvalsReviewer"], "user");
            assert_eq!(
                start["params"]["config"]["mcp_servers"]["tano"]["command"],
                "node"
            );
            assert!(start["params"]["config"]["mcp_servers"]["tano"]["args"]
                .as_array()
                .unwrap()
                .contains(&json!("review")));
            send_server_line(
                &mut server_out,
                json!({"id": start["id"], "result": {"thread": {"id": "thr-1"}}}),
            )
            .await;

            let skills = read_client_line(&mut reader).await;
            assert_eq!(skills["method"], "skills/extraRoots/set");
            send_server_line(&mut server_out, json!({"id": skills["id"], "result": {}})).await;

            // Two sequential turns on the exact same persistent thread.
            for (turn_idx, expected_prompt) in
                ["第一轮读取文档", "第二轮提出修改"].iter().enumerate()
            {
                let turn = read_client_line(&mut reader).await;
                assert_eq!(turn["method"], "turn/start");
                assert_eq!(turn["params"]["threadId"], "thr-1");
                assert!(turn["params"].get("outputSchema").is_none());
                assert_eq!(turn["params"]["input"][0]["text"], *expected_prompt);
                let turn_id = format!("turn-{}", turn_idx + 1);
                send_server_line(
                    &mut server_out,
                    json!({"id": turn["id"], "result": {"turn": {"id": turn_id}}}),
                )
                .await;
                send_server_line(
                    &mut server_out,
                    json!({"method": "turn/started", "params": {"threadId": "thr-1", "turn": {"id": turn_id}}}),
                )
                .await;
                send_server_line(
                    &mut server_out,
                    json!({"method": "item/agentMessage/delta", "params": {"threadId": "thr-1", "delta": format!("ok-{}", turn_idx + 1)}}),
                )
                .await;
                send_server_line(
                    &mut server_out,
                    json!({"method": "thread/tokenUsage/updated", "params": {"threadId": "thr-1", "tokenUsage": {"last": {"inputTokens": 120, "outputTokens": 30}}}}),
                )
                .await;
                send_server_line(
                    &mut server_out,
                    json!({"method": "turn/completed", "params": {"threadId": "thr-1", "turn": {"id": turn_id, "status": "completed"}}}),
                )
                .await;
            }
        });

        let opts = CodexEngineStartOptions {
            cwd: PathBuf::from("C:/workspace"),
            profile: EngineProfile::Document,
            model: Some("gpt-5.4".into()),
            developer_instructions: Some("Use tano_propose_changes for edits.".into()),
            tano_mcp: Some(McpServerInjection::tano_workspace(
                "node",
                Some(Path::new("apps/mcp/dist/cli.js")),
                Path::new("C:/workspace"),
                EngineProfile::Document,
                Some("tok-123"),
            )),
            extra_skill_roots: vec![PathBuf::from("C:/tmp/session-skills")],
        };

        let mut transport =
            CodexEngineTransport::start(BufReader::new(client_in), client_out, &opts)
                .await
                .expect("start engine");
        assert_eq!(transport.thread_id(), "thr-1");
        assert_eq!(transport.profile(), EngineProfile::Document);

        let (_tx, rx) = watch::channel(false);
        let mut deltas = Vec::new();
        let r1 = transport
            .run_turn(
                "第一轮读取文档",
                Some(ReasoningEffort::Medium),
                rx.clone(),
                |ev| {
                    if let EngineEvent::TextDelta { delta } = ev {
                        deltas.push(delta);
                    }
                },
                |_| async { EngineApprovalDecision::Decline },
            )
            .await
            .expect("turn 1");
        assert_eq!(r1.text, "ok-1");
        assert_eq!(r1.usage["input_tokens"], 120);

        let r2 = transport
            .run_turn(
                "第二轮提出修改",
                None,
                rx,
                |ev| {
                    if let EngineEvent::TextDelta { delta } = ev {
                        deltas.push(delta);
                    }
                },
                |_| async { EngineApprovalDecision::Decline },
            )
            .await
            .expect("turn 2");
        assert_eq!(r2.text, "ok-2");
        assert_eq!(deltas, vec!["ok-1", "ok-2"]);
        server.await.unwrap();
    }

    #[tokio::test]
    async fn developer_profile_routes_approvals_and_document_profile_blocks_write_escalations() {
        // 1) Developer profile forwards command + file-change approvals to callback.
        let (client_in, mut server_out) = duplex(16_384);
        let (server_in, client_out) = duplex(16_384);

        let server = tokio::spawn(async move {
            let mut reader = BufReader::new(server_in);
            let init = read_client_line(&mut reader).await;
            send_server_line(&mut server_out, json!({"id": init["id"], "result": {}})).await;
            let _ = read_client_line(&mut reader).await;
            let start = read_client_line(&mut reader).await;
            assert_eq!(start["params"]["sandbox"], "workspace-write");
            send_server_line(
                &mut server_out,
                json!({"id": start["id"], "result": {"thread": {"id": "thr-dev"}}}),
            )
            .await;

            let turn = read_client_line(&mut reader).await;
            send_server_line(
                &mut server_out,
                json!({"id": turn["id"], "result": {"turn": {"id": "t-dev-1"}}}),
            )
            .await;

            // Server asks approval for command execution.
            send_server_line(
                &mut server_out,
                json!({
                    "id": "srv-1",
                    "method": "item/commandExecution/requestApproval",
                    "params": {
                        "threadId": "thr-dev",
                        "turnId": "t-dev-1",
                        "itemId": "cmd-1",
                        "command": "npm test",
                        "cwd": "C:/workspace",
                        "startedAtMs": 1000
                    }
                }),
            )
            .await;
            let resp1 = read_client_line(&mut reader).await;
            assert_eq!(resp1["id"], "srv-1");
            assert_eq!(resp1["result"]["decision"], "accept");

            // Server asks approval for file change.
            send_server_line(
                &mut server_out,
                json!({
                    "id": "srv-2",
                    "method": "item/fileChange/requestApproval",
                    "params": {
                        "threadId": "thr-dev",
                        "turnId": "t-dev-1",
                        "itemId": "fc-1",
                        "reason": "Edit README.md",
                        "startedAtMs": 1001
                    }
                }),
            )
            .await;
            let resp2 = read_client_line(&mut reader).await;
            assert_eq!(resp2["id"], "srv-2");
            assert_eq!(resp2["result"]["decision"], "acceptForSession");

            send_server_line(
                &mut server_out,
                json!({"method": "item/completed", "params": {"threadId": "thr-dev", "item": {"id": "m1", "type": "agentMessage", "text": "done"}}}),
            )
            .await;
            send_server_line(
                &mut server_out,
                json!({"method": "turn/completed", "params": {"threadId": "thr-dev", "turn": {"id": "t-dev-1", "status": "completed"}}}),
            )
            .await;
        });

        let opts = CodexEngineStartOptions {
            cwd: PathBuf::from("C:/workspace"),
            profile: EngineProfile::Developer,
            model: None,
            developer_instructions: None,
            tano_mcp: None,
            extra_skill_roots: vec![],
        };
        let mut transport =
            CodexEngineTransport::start(BufReader::new(client_in), client_out, &opts)
                .await
                .unwrap();
        let (_tx, rx) = watch::channel(false);
        let mut seen = Vec::new();
        let res = transport
            .run_turn(
                "run tests and edit readme",
                None,
                rx,
                |_| {},
                |req| {
                    seen.push(req.kind.clone());
                    async move {
                        match req.kind {
                            EngineApprovalKind::CommandExecution => {
                                EngineApprovalDecision::ApproveOnce
                            }
                            EngineApprovalKind::FileChange => {
                                EngineApprovalDecision::ApproveForSession
                            }
                            _ => EngineApprovalDecision::Decline,
                        }
                    }
                },
            )
            .await
            .unwrap();
        assert_eq!(res.text, "done");
        assert_eq!(res.approvals_handled, 2);
        assert_eq!(
            seen,
            vec![
                EngineApprovalKind::CommandExecution,
                EngineApprovalKind::FileChange
            ]
        );
        server.await.unwrap();

        // 2) Document profile auto-declines command execution without invoking user approval.
        let (doc_in, mut doc_srv_out) = duplex(8_192);
        let (doc_srv_in, doc_out) = duplex(8_192);
        let doc_srv = tokio::spawn(async move {
            let mut reader = BufReader::new(doc_srv_in);
            let init = read_client_line(&mut reader).await;
            send_server_line(&mut doc_srv_out, json!({"id": init["id"], "result": {}})).await;
            let _ = read_client_line(&mut reader).await;
            let start = read_client_line(&mut reader).await;
            send_server_line(
                &mut doc_srv_out,
                json!({"id": start["id"], "result": {"thread": {"id": "thr-doc"}}}),
            )
            .await;
            let turn = read_client_line(&mut reader).await;
            send_server_line(
                &mut doc_srv_out,
                json!({"id": turn["id"], "result": {"turn": {"id": "t-doc-1"}}}),
            )
            .await;
            send_server_line(
                &mut doc_srv_out,
                json!({
                    "id": 99,
                    "method": "item/commandExecution/requestApproval",
                    "params": {"threadId": "thr-doc", "turnId": "t-doc-1", "itemId": "c1", "command": "rm -rf /", "startedAtMs": 1}
                }),
            )
            .await;
            let resp = read_client_line(&mut reader).await;
            assert_eq!(resp["id"], 99);
            assert_eq!(resp["result"]["decision"], "decline");
            send_server_line(
                &mut doc_srv_out,
                json!({"method": "turn/completed", "params": {"threadId": "thr-doc", "turn": {"id": "t-doc-1", "status": "completed"}}}),
            )
            .await;
        });

        let doc_opts = CodexEngineStartOptions {
            cwd: PathBuf::from("C:/workspace"),
            profile: EngineProfile::Document,
            model: None,
            developer_instructions: None,
            tano_mcp: None,
            extra_skill_roots: vec![],
        };
        let mut doc_transport =
            CodexEngineTransport::start(BufReader::new(doc_in), doc_out, &doc_opts)
                .await
                .unwrap();
        let (_tx2, rx2) = watch::channel(false);
        let mut callback_invoked = false;
        let doc_res = doc_transport
            .run_turn(
                "summarize doc",
                None,
                rx2,
                |_| {},
                |_| {
                    callback_invoked = true;
                    async { EngineApprovalDecision::ApproveOnce }
                },
            )
            .await
            .unwrap();
        assert_eq!(doc_res.approvals_handled, 1);
        assert!(!callback_invoked);
        doc_srv.await.unwrap();
    }

    #[tokio::test]
    async fn turn_cancellation_sends_turn_interrupt() {
        let (client_in, mut server_out) = duplex(8_192);
        let (server_in, client_out) = duplex(8_192);
        let (tx, rx) = watch::channel(false);

        let server = tokio::spawn(async move {
            let mut reader = BufReader::new(server_in);
            let init = read_client_line(&mut reader).await;
            send_server_line(&mut server_out, json!({"id": init["id"], "result": {}})).await;
            let _ = read_client_line(&mut reader).await;
            let start = read_client_line(&mut reader).await;
            send_server_line(
                &mut server_out,
                json!({"id": start["id"], "result": {"thread": {"id": "thr-c"}}}),
            )
            .await;
            let turn = read_client_line(&mut reader).await;
            send_server_line(
                &mut server_out,
                json!({"id": turn["id"], "result": {"turn": {"id": "t-c-1"}}}),
            )
            .await;
            send_server_line(
                &mut server_out,
                json!({"method": "turn/started", "params": {"threadId": "thr-c", "turn": {"id": "t-c-1"}}}),
            )
            .await;
            let interrupt = read_client_line(&mut reader).await;
            assert_eq!(interrupt["method"], "turn/interrupt");
            assert_eq!(interrupt["params"]["threadId"], "thr-c");
            assert_eq!(interrupt["params"]["turnId"], "t-c-1");
        });

        let opts = CodexEngineStartOptions {
            cwd: PathBuf::from("C:/workspace"),
            profile: EngineProfile::Document,
            model: None,
            developer_instructions: None,
            tano_mcp: None,
            extra_skill_roots: vec![],
        };
        let mut transport =
            CodexEngineTransport::start(BufReader::new(client_in), client_out, &opts)
                .await
                .unwrap();
        let err = transport
            .run_turn(
                "long task",
                None,
                rx,
                |ev| {
                    if matches!(ev, EngineEvent::TurnStarted { .. }) {
                        let _ = tx.send(true);
                    }
                },
                |_| async { EngineApprovalDecision::Decline },
            )
            .await
            .unwrap_err();
        assert_eq!(err, "已停止生成");
        server.await.unwrap();
    }
}
