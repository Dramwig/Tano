// SPDX-License-Identifier: Apache-2.0
use std::collections::VecDeque;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};

use sha2::{Digest, Sha256};

use super::types::{NativeExecutionArtifact, NativeExecutionLogChunk, NativeExecutionLogPage};

const SENSITIVE_ENV_TOKENS: &[&str] = &[
    "SECRET",
    "TOKEN",
    "KEY",
    "PASSWORD",
    "PASSWD",
    "CREDENTIAL",
    "AUTH",
    "COOKIE",
    "PRIVATE",
    "DATABASE_URL",
];

pub fn is_sensitive_env_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    SENSITIVE_ENV_TOKENS.iter().any(|tok| upper.contains(tok))
}

pub fn is_safe_relative_path(raw: &str) -> bool {
    if raw.is_empty() || raw.contains('\0') {
        return false;
    }
    let path = Path::new(raw);
    if path.is_absolute() {
        return false;
    }
    for comp in path.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
            _ => {}
        }
    }
    true
}

/// Applies strict environment isolation: clears host env, keeps only minimal OS
/// runtime variables plus explicitly allowlisted non-sensitive variables.
pub fn configure_isolated_env(
    cmd: &mut Command,
    staging_dir: &Path,
    env_allowlist: Option<&[String]>,
) {
    cmd.env_clear();
    let baseline: &[&str] = if cfg!(windows) {
        &["PATH", "SYSTEMROOT", "WINDIR", "PATHEXT", "COMSPEC"]
    } else {
        &["PATH", "LANG", "LC_ALL"]
    };
    for key in baseline {
        if let Ok(val) = std::env::var(key) {
            cmd.env(key, val);
        }
    }
    let tmp_str = staging_dir.to_string_lossy().to_string();
    cmd.env("TMP", &tmp_str);
    cmd.env("TEMP", &tmp_str);
    cmd.env("TMPDIR", &tmp_str);
    cmd.env("TANO_STAGING_DIR", &tmp_str);

    if let Some(list) = env_allowlist {
        for name in list {
            if is_sensitive_env_name(name) {
                continue;
            }
            if let Ok(val) = std::env::var(name) {
                cmd.env(name, val);
            }
        }
    }
}

/// Bounded ring buffer for stdout/stderr/system log chunks.
pub struct BoundedLogBuffer {
    job_id: String,
    max_bytes: usize,
    total_bytes: usize,
    next_cursor: u64,
    truncated: bool,
    chunks: VecDeque<NativeExecutionLogChunk>,
}

impl BoundedLogBuffer {
    pub fn new(job_id: String, max_bytes: usize) -> Self {
        Self {
            job_id,
            max_bytes: max_bytes.max(64),
            total_bytes: 0,
            next_cursor: 1,
            truncated: false,
            chunks: VecDeque::new(),
        }
    }

    pub fn append(&mut self, stream: &str, text: String, timestamp: String) {
        let mut payload = text;
        if payload.len() > self.max_bytes {
            let start = payload.len() - self.max_bytes;
            let mut idx = start;
            while idx < payload.len() && !payload.is_char_boundary(idx) {
                idx += 1;
            }
            payload = payload[idx..].to_string();
            self.truncated = true;
        }
        let len = payload.len();
        while !self.chunks.is_empty() && self.total_bytes + len > self.max_bytes {
            if let Some(old) = self.chunks.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(old.text.len());
                self.truncated = true;
            }
        }
        let chunk = NativeExecutionLogChunk {
            job_id: self.job_id.clone(),
            cursor: self.next_cursor,
            stream: stream.to_string(),
            text: payload,
            timestamp,
            truncated: if self.truncated { Some(true) } else { None },
        };
        self.next_cursor += 1;
        self.total_bytes += len;
        self.chunks.push_back(chunk);
    }

    pub fn read(
        &self,
        after_cursor: u64,
        max_bytes: Option<usize>,
        done: bool,
    ) -> NativeExecutionLogPage {
        let limit = max_bytes.unwrap_or(usize::MAX);
        let mut out = Vec::new();
        let mut bytes = 0usize;
        for chunk in &self.chunks {
            if chunk.cursor <= after_cursor {
                continue;
            }
            if !out.is_empty() && bytes + chunk.text.len() > limit {
                break;
            }
            bytes += chunk.text.len();
            out.push(chunk.clone());
        }
        let next_cursor = out.last().map(|c| c.cursor).unwrap_or(after_cursor);
        NativeExecutionLogPage {
            job_id: self.job_id.clone(),
            chunks: out,
            next_cursor,
            done,
        }
    }

    #[cfg(test)]
    pub fn is_truncated(&self) -> bool {
        self.truncated
    }
}

/// Cross-platform deterministic process tree terminator.
/// - Windows: wraps the child in a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
/// - Unix: kills the child process group (`killpg`) as well as the child PID.
pub struct ProcessTreeGuard {
    pid: u32,
    #[cfg(windows)]
    job_handle: usize,
}

impl ProcessTreeGuard {
    pub fn attach(child: &Child) -> Self {
        let pid = child.id();
        #[cfg(windows)]
        {
            let job_handle = attach_windows_job_object(child);
            Self { pid, job_handle }
        }
        #[cfg(not(windows))]
        {
            Self { pid }
        }
    }

    pub fn terminate_tree(&self) {
        #[cfg(windows)]
        {
            if self.job_handle != 0 {
                unsafe {
                    use windows_sys::Win32::System::JobObjects::TerminateJobObject;
                    TerminateJobObject(self.job_handle as _, 1);
                }
            }
        }
        #[cfg(unix)]
        {
            unsafe {
                let pgid = self.pid as libc::pid_t;
                libc::kill(-pgid, libc::SIGKILL);
                libc::kill(pgid, libc::SIGKILL);
            }
        }
        let _ = self.pid;
    }
}

impl Drop for ProcessTreeGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            if self.job_handle != 0 {
                unsafe {
                    use windows_sys::Win32::Foundation::CloseHandle;
                    CloseHandle(self.job_handle as _);
                }
                self.job_handle = 0;
            }
        }
    }
}

#[cfg(windows)]
fn attach_windows_job_object(child: &Child) -> usize {
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 {
            CloseHandle(job);
            return 0;
        }
        let proc_handle = child.as_raw_handle();
        if AssignProcessToJobObject(job, proc_handle as _) == 0 {
            CloseHandle(job);
            return 0;
        }
        job as usize
    }
}

pub fn spawn_process_group(cmd: &mut Command) -> Result<Child, String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
    }
    cmd.spawn()
        .map_err(|e| format!("Failed to spawn execution process: {e}"))
}

/// Scans `staging_dir` for output artifacts without following symlinks or exposing `.tano/`.
pub fn collect_staged_artifacts(
    staging_dir: &Path,
    max_artifact_bytes: u64,
) -> Vec<NativeExecutionArtifact> {
    let mut results = Vec::new();
    collect_recursive(staging_dir, staging_dir, max_artifact_bytes, &mut results);
    results.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    results
}

fn collect_recursive(
    root: &Path,
    dir: &Path,
    max_artifact_bytes: u64,
    out: &mut Vec<NativeExecutionArtifact>,
) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.starts_with(".tano/") || rel_str == ".tano" {
            continue;
        }
        if meta.is_dir() {
            collect_recursive(root, &path, max_artifact_bytes, out);
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let bytes = meta.len();
        let oversized = bytes > max_artifact_bytes;
        let sha256 = if oversized {
            String::new()
        } else {
            fs::read(&path)
                .map(|data| format!("{:x}", Sha256::digest(&data)))
                .unwrap_or_default()
        };
        let (mime_type, preview_kind) = classify_artifact(&rel_str);
        out.push(NativeExecutionArtifact {
            relative_path: rel_str,
            mime_type: mime_type.to_string(),
            bytes,
            sha256,
            preview_kind: preview_kind.to_string(),
            oversized,
        });
    }
}

fn classify_artifact(path: &str) -> (&'static str, &'static str) {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".md")
        || lower.ends_with(".txt")
        || lower.ends_with(".json")
        || lower.ends_with(".py")
        || lower.ends_with(".ts")
    {
        ("text/plain", "text-diff")
    } else if lower.ends_with(".csv") || lower.ends_with(".tsv") {
        ("text/csv", "table")
    } else if lower.ends_with(".png") {
        ("image/png", "image")
    } else if lower.ends_with(".svg") {
        ("image/svg+xml", "image")
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        ("image/jpeg", "image")
    } else {
        ("application/octet-stream", "binary")
    }
}

pub fn read_staged_artifact(staging_dir: &Path, relative_path: &str) -> Result<Vec<u8>, String> {
    if !is_safe_relative_path(relative_path)
        || relative_path.starts_with(".tano/")
        || relative_path == ".tano"
    {
        return Err(format!("Unsafe artifact path: {relative_path}"));
    }
    let full = staging_dir.join(relative_path);
    let meta = fs::symlink_metadata(&full).map_err(|e| format!("Artifact not found: {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("Artifact must be a regular non-symlink file".into());
    }
    fs::read(&full).map_err(|e| format!("Failed to read artifact: {e}"))
}

pub fn pump_stream<R: std::io::Read + Send + 'static>(
    mut reader: R,
    stream_name: &'static str,
    logs: Arc<Mutex<BoundedLogBuffer>>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    if let Ok(mut guard) = logs.lock() {
                        guard.append(stream_name, text, now_iso());
                    }
                }
                Err(_) => break,
            }
        }
    })
}

pub fn now_iso() -> String {
    let dur = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}Z", dur.as_secs())
}

pub fn resolve_safe_workdir(staging_dir: &Path, workdir: Option<&str>) -> Result<PathBuf, String> {
    let Some(rel) = workdir.filter(|s| !s.is_empty()) else {
        return Ok(staging_dir.to_path_buf());
    };
    if !is_safe_relative_path(rel) {
        return Err(format!("Unsafe workdir: {rel}"));
    }
    let target = staging_dir.join(rel);
    fs::create_dir_all(&target).map_err(|e| format!("Failed to prepare workdir: {e}"))?;
    Ok(target)
}
