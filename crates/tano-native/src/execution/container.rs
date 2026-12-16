// SPDX-License-Identifier: Apache-2.0
use std::path::Path;
use std::process::Command;

use super::types::NativeExecutionSubmitRequest;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContainerEngine {
    Docker,
    Podman,
}

impl ContainerEngine {
    pub fn binary(self) -> &'static str {
        match self {
            Self::Docker => "docker",
            Self::Podman => "podman",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Docker => "Local Container (Docker)",
            Self::Podman => "Local Container (Podman)",
        }
    }
}

/// Detects an installed container runtime without invoking any user code.
pub fn detect_container_engine() -> Option<ContainerEngine> {
    for engine in [ContainerEngine::Docker, ContainerEngine::Podman] {
        let ok = Command::new(engine.binary())
            .arg("--version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if ok {
            return Some(engine);
        }
    }
    None
}

pub fn container_name(job_id: &str) -> String {
    let safe: String = job_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .take(48)
        .collect();
    format!("tano-exec-{safe}")
}

/// Builds strict isolated `docker run` / `podman run` arguments:
/// - Read-only mount for workspace (`:ro`), never writable
/// - Dedicated writable `/staging` volume for outputs
/// - Hard memory, CPU, and network policy limits
pub fn build_container_args(
    request: &NativeExecutionSubmitRequest,
    staging_dir: &Path,
) -> Result<Vec<String>, String> {
    let image = request
        .image
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_whitespace))
        .ok_or_else(|| "local-container requires a valid non-empty image".to_string())?;

    let mut args = vec![
        "run".to_string(),
        "--rm".to_string(),
        "--name".to_string(),
        container_name(&request.job_id),
        "--memory".to_string(),
        format!("{}m", request.limits.max_memory_mb.max(64)),
        "--cpus".to_string(),
        format!("{:.2}", request.limits.max_cpu_cores.max(0.25)),
    ];

    match request.limits.network_policy.as_str() {
        "none" => {
            args.push("--network".to_string());
            args.push("none".to_string());
        }
        "restricted" | "full" => {}
        other => return Err(format!("Unsupported networkPolicy: {other}")),
    }

    if let Some(root) = request.workspace_root.as_deref().filter(|s| !s.is_empty()) {
        if request.workspace_access == "direct-write" {
            return Err("local-container forbids direct-write workspace mounts".to_string());
        }
        if request.workspace_access != "none" {
            args.push("-v".to_string());
            args.push(format!("{root}:/workspace:ro"));
        }
    }

    args.push("-v".to_string());
    args.push(format!("{}:/staging", staging_dir.display()));
    args.push("-w".to_string());
    args.push("/staging".to_string());
    args.push(image.to_string());
    args.push(request.command.clone());
    args.extend(request.args.iter().cloned());

    Ok(args)
}
