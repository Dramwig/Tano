// SPDX-License-Identifier: Apache-2.0
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionCapabilities {
    pub gpu: bool,
    pub network_policies: Vec<String>,
    pub workspace_access_modes: Vec<String>,
    pub supports_reconnect: bool,
    pub max_timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionBackendDescriptor {
    pub id: String,
    pub kind: String,
    pub label: String,
    pub available: bool,
    pub unavailable_reason: Option<String>,
    pub platforms: Vec<String>,
    pub capabilities: NativeExecutionCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionLimits {
    pub timeout_ms: u64,
    pub max_memory_mb: u64,
    pub max_cpu_cores: f64,
    pub gpu: Option<bool>,
    pub network_policy: String,
    pub max_artifact_bytes: u64,
    pub max_log_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionInputRef {
    pub file_id: String,
    pub path: String,
    pub base_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionSubmitRequest {
    pub job_id: String,
    pub backend_id: String,
    pub backend_kind: String,
    pub image: Option<String>,
    pub command: String,
    pub args: Vec<String>,
    pub workdir: Option<String>,
    pub workspace_root: Option<String>,
    pub env_allowlist: Option<Vec<String>>,
    pub inputs: Vec<NativeExecutionInputRef>,
    pub workspace_access: String,
    pub limits: NativeExecutionLimits,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionArtifact {
    pub relative_path: String,
    pub mime_type: String,
    pub bytes: u64,
    pub sha256: String,
    pub preview_kind: String,
    pub oversized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionUsageReceipt {
    pub cpu_seconds: f64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionReceipt {
    pub job_id: String,
    pub backend_id: String,
    pub backend_kind: String,
    pub runtime_digest: Option<String>,
    pub workdir: Option<String>,
    pub command: String,
    pub args: Vec<String>,
    pub exit_code: Option<i32>,
    pub started_at: String,
    pub finished_at: String,
    pub inputs: Vec<NativeExecutionInputRef>,
    pub artifacts: Vec<NativeExecutionArtifact>,
    pub usage: NativeExecutionUsageReceipt,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionStatusResponse {
    pub state: String,
    pub receipt: Option<NativeExecutionReceipt>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionLogChunk {
    pub job_id: String,
    pub cursor: u64,
    pub stream: String,
    pub text: String,
    pub timestamp: String,
    pub truncated: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExecutionLogPage {
    pub job_id: String,
    pub chunks: Vec<NativeExecutionLogChunk>,
    pub next_cursor: u64,
    pub done: bool,
}
