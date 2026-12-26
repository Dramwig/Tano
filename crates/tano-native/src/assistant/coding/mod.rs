pub(crate) mod lsp;
pub(crate) mod pty;
pub(crate) mod runtime;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant},
};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
};

use crate::{with_workspace_session, AppState};

const MAX_READ_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_WRITE_FILE_BYTES: usize = 1024 * 1024;
const MAX_READ_OUTPUT_BYTES: usize = 32 * 1024;
const DEFAULT_READ_LINES: usize = 400;
const MAX_READ_LINES: usize = 1000;
const DEFAULT_FIND_LIMIT: usize = 100;
const MAX_FIND_LIMIT: usize = 300;
const DEFAULT_GREP_LIMIT: usize = 50;
const MAX_GREP_LIMIT: usize = 200;
const MAX_GREP_FILE_BYTES: u64 = 1024 * 1024;
const MAX_GREP_LINE_CHARS: usize = 300;
const DEFAULT_SHELL_TIMEOUT_MS: u64 = 60_000;
const MAX_SHELL_TIMEOUT_MS: u64 = 300_000;
const MAX_SHELL_RAW_BYTES: u64 = 512 * 1024;
const SHELL_HEAD_BYTES: usize = 4 * 1024;
const SHELL_TAIL_BYTES: usize = 20 * 1024;
const MAX_PROJECT_RULE_BYTES: usize = 16 * 1024;
const PROJECT_RULE_CANDIDATES: &[&str] = &["AGENTS.md", "CLAUDE.md"];

const DEFAULT_IGNORED_DIRS: &[&str] = &[
    ".git",
    ".tano",
    "node_modules",
    "target",
    "dist",
    ".vite",
    ".turbo",
    ".next",
    "build",
    "__pycache__",
];

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeReadResult {
    pub path: String,
    pub base_hash: String,
    pub total_lines: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub content: String,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncation_notice: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeEditResult {
    pub path: String,
    pub base_hash: String,
    pub previous_hash: String,
    pub start_line: usize,
    pub end_line: usize,
    pub lines_before: usize,
    pub lines_after: usize,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeWriteResult {
    pub path: String,
    pub created: bool,
    pub base_hash: String,
    pub bytes: usize,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeFindResult {
    pub files: Vec<String>,
    pub total_matched: usize,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeGrepMatch {
    pub path: String,
    pub line: usize,
    pub text: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeGrepResult {
    pub matches: Vec<CodeGrepMatch>,
    pub scanned_files: usize,
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellExecResult {
    pub command: String,
    pub cwd: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRuleFile {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRulesResult {
    pub files: Vec<ProjectRuleFile>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn normalize_rel_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed == "." {
        return Ok(PathBuf::new());
    }
    if trimmed.starts_with('/') || trimmed.contains('\0') {
        return Err("路径必须是工作区内的相对路径".into());
    }
    let mut normalized = PathBuf::new();
    for component in Path::new(&trimmed).components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("路径不能超出当前工作区目录".into());
            }
        }
    }
    Ok(normalized)
}

fn canonical_root(root: &Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(root).map_err(|_| "无法解析工作区根目录".into())
}

fn ensure_within_root(canonical_workspace: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let canonical = std::fs::canonicalize(candidate).map_err(|_| "目标路径不存在或无法访问")?;
    if !canonical.starts_with(canonical_workspace) {
        return Err("不允许访问工作区之外的路径或符号链接".into());
    }
    Ok(canonical)
}

fn resolve_existing_file(root: &Path, rel: &str) -> Result<(PathBuf, String), String> {
    let rel_path = normalize_rel_path(rel)?;
    if rel_path.as_os_str().is_empty() {
        return Err("请提供有效的文件相对路径".into());
    }
    let canon_root = canonical_root(root)?;
    let joined = canon_root.join(&rel_path);
    let resolved = ensure_within_root(&canon_root, &joined)?;
    if !resolved.is_file() {
        return Err("目标路径不是普通文件".into());
    }
    Ok((resolved, path_to_slash(&rel_path)))
}

fn resolve_existing_dir(root: &Path, rel: Option<&str>) -> Result<(PathBuf, String), String> {
    let rel_path = normalize_rel_path(rel.unwrap_or(""))?;
    let canon_root = canonical_root(root)?;
    let joined = if rel_path.as_os_str().is_empty() {
        canon_root.clone()
    } else {
        canon_root.join(&rel_path)
    };
    let resolved = ensure_within_root(&canon_root, &joined)?;
    if !resolved.is_dir() {
        return Err("目标目录不存在或不是文件夹".into());
    }
    Ok((resolved, path_to_slash(&rel_path)))
}

fn resolve_write_file(root: &Path, rel: &str) -> Result<(PathBuf, String), String> {
    let rel_path = normalize_rel_path(rel)?;
    if rel_path.as_os_str().is_empty() {
        return Err("请提供有效的文件相对路径".into());
    }
    let canon_root = canonical_root(root)?;
    let mut current = canon_root.clone();
    for component in rel_path.components() {
        if let Component::Normal(part) = component {
            current.push(part);
            if let Ok(meta) = std::fs::symlink_metadata(&current) {
                let canon = std::fs::canonicalize(&current).map_err(|_| {
                    if meta.file_type().is_symlink() {
                        "不允许写入指向无效或工作区之外的符号链接"
                    } else {
                        "无法解析目标路径"
                    }
                })?;
                if !canon.starts_with(&canon_root) {
                    return Err("不允许写入工作区之外的路径或符号链接".into());
                }
            }
        }
    }
    Ok((canon_root.join(&rel_path), path_to_slash(&rel_path)))
}

fn path_to_slash(path: &Path) -> String {
    path.components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn is_probably_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(8192)];
    sample.contains(&0)
}

fn truncate_utf8_prefix(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn truncate_utf8_suffix(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut start = text.len() - max_bytes;
    while start < text.len() && !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

fn truncate_head_tail(text: &str, head_bytes: usize, tail_bytes: usize) -> (String, bool) {
    if text.len() <= head_bytes + tail_bytes {
        return (text.to_owned(), false);
    }
    let head = truncate_utf8_prefix(text, head_bytes);
    let tail = truncate_utf8_suffix(text, tail_bytes);
    let omitted = text.len().saturating_sub(head.len() + tail.len());
    (
        format!("{head}\n\n[输出已截断：中间省略 {omitted} 字节，保留首尾内容]\n\n{tail}"),
        true,
    )
}

fn glob_matches(pattern: &str, candidate: &str) -> bool {
    let pat = pattern.trim().replace('\\', "/");
    if pat.is_empty() || pat == "*" || pat == "**" || pat == "**/*" {
        return true;
    }
    let (p_chars, c_chars): (Vec<char>, Vec<char>) = if cfg!(windows) {
        (
            pat.to_lowercase().chars().collect(),
            candidate.to_lowercase().chars().collect(),
        )
    } else {
        (pat.chars().collect(), candidate.chars().collect())
    };
    glob_match_slice(&p_chars, &c_chars)
}

fn glob_match_slice(pat: &[char], text: &[char]) -> bool {
    let mut pi = 0;
    let mut ti = 0;
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0;
    let mut star_crosses_slash = false;

    while ti < text.len() {
        if pi + 1 < pat.len() && pat[pi] == '*' && pat[pi + 1] == '*' {
            let mut next_pi = pi + 2;
            if next_pi < pat.len() && pat[next_pi] == '/' {
                next_pi += 1;
            }
            if glob_match_slice(&pat[next_pi..], &text[ti..]) {
                return true;
            }
            ti += 1;
            continue;
        }
        if pi < pat.len() && pat[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            star_crosses_slash = false;
            pi += 1;
        } else if pi < pat.len() && (pat[pi] == '?' && text[ti] != '/' || pat[pi] == text[ti]) {
            pi += 1;
            ti += 1;
        } else if let Some(sp) = star_pi {
            if !star_crosses_slash && text[star_ti] == '/' {
                return false;
            }
            star_ti += 1;
            ti = star_ti;
            pi = sp + 1;
        } else {
            return false;
        }
    }

    while pi < pat.len() {
        if pat[pi] == '*' {
            pi += 1;
        } else if pi + 1 < pat.len() && pat[pi] == '/' && pat[pi + 1] == '*' {
            return false;
        } else {
            break;
        }
    }
    pi == pat.len()
}

pub(crate) fn code_read_impl(
    root: &Path,
    path: &str,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<CodeReadResult, String> {
    let (file_path, rel_slash) = resolve_existing_file(root, path)?;
    let meta = std::fs::metadata(&file_path).map_err(|_| "无法读取文件信息")?;
    if meta.len() > MAX_READ_FILE_BYTES {
        return Err(format!(
            "文件超过 {} MB 读取上限，请使用 grep 定位具体片段",
            MAX_READ_FILE_BYTES / (1024 * 1024)
        ));
    }
    let bytes = std::fs::read(&file_path).map_err(|_| "读取文件失败")?;
    if is_probably_binary(&bytes) {
        return Err("目标文件为二进制文件，不支持按文本读取".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "目标文件不是有效的 UTF-8 文本")?;
    let base_hash = sha256_hex(text.as_bytes());
    let lines: Vec<&str> = text.lines().collect();
    let total_lines = lines.len();
    let start_line = offset.unwrap_or(1).max(1);
    let max_lines = limit.unwrap_or(DEFAULT_READ_LINES).clamp(1, MAX_READ_LINES);

    if total_lines == 0 {
        return Ok(CodeReadResult {
            path: rel_slash,
            base_hash,
            total_lines: 0,
            start_line: 1,
            end_line: 0,
            content: String::new(),
            truncated: false,
            truncation_notice: None,
        });
    }
    if start_line > total_lines {
        return Err(format!(
            "起始行号 {start_line} 超出文件总行数 {total_lines}"
        ));
    }

    let mut out = String::new();
    let mut end_line = start_line - 1;
    let mut byte_capped = false;
    for (idx, line) in lines
        .iter()
        .enumerate()
        .skip(start_line - 1)
        .take(max_lines)
    {
        let line_no = idx + 1;
        let formatted = format!("{line_no}: {line}\n");
        if !out.is_empty() && out.len() + formatted.len() > MAX_READ_OUTPUT_BYTES {
            byte_capped = true;
            break;
        }
        out.push_str(&formatted);
        end_line = line_no;
    }

    let truncated = end_line < total_lines || byte_capped;
    let truncation_notice = if truncated {
        Some(format!(
            "[输出已截断：显示第 {start_line}-{end_line} 行，共 {total_lines} 行；可传 offset={} 继续读取]",
            end_line + 1
        ))
    } else {
        None
    };

    Ok(CodeReadResult {
        path: rel_slash,
        base_hash,
        total_lines,
        start_line,
        end_line,
        content: out,
        truncated,
        truncation_notice,
    })
}

pub(crate) fn code_edit_impl(
    root: &Path,
    path: &str,
    old_text: &str,
    new_text: &str,
    base_hash: &str,
) -> Result<CodeEditResult, String> {
    if old_text.is_empty() {
        return Err("oldText 不能为空；如需新建或整文件覆写请使用 write".into());
    }
    if base_hash.trim().is_empty() {
        return Err("缺少 baseHash，请先调用 read 读取最新文件后再修改".into());
    }
    let (file_path, rel_slash) = resolve_existing_file(root, path)?;
    let bytes = std::fs::read(&file_path).map_err(|_| "读取目标文件失败")?;
    if is_probably_binary(&bytes) {
        return Err("目标文件为二进制文件，不支持文本编辑".into());
    }
    let current = String::from_utf8(bytes).map_err(|_| "目标文件不是有效的 UTF-8 文本")?;
    let current_hash = sha256_hex(current.as_bytes());
    if current_hash != base_hash.trim() {
        return Err("文件在读取后已被外部修改（baseHash 不一致），请重新调用 read 后再试".into());
    }

    let first_idx = current.find(old_text).ok_or_else(|| {
        "未在文件中找到完全匹配的 oldText，请核对缩进与换行或先重新读取文件".to_string()
    })?;
    if current[first_idx + old_text.len()..].contains(old_text) {
        return Err("oldText 在文件中出现多次（不唯一），请补充更多上下文行以精确定位".into());
    }

    let start_line = current[..first_idx].bytes().filter(|&b| b == b'\n').count() + 1;
    let lines_before = old_text.lines().count().max(1);
    let lines_after = new_text.lines().count();
    let end_line = start_line + lines_before.saturating_sub(1);

    let mut updated = String::with_capacity(current.len() - old_text.len() + new_text.len());
    updated.push_str(&current[..first_idx]);
    updated.push_str(new_text);
    updated.push_str(&current[first_idx + old_text.len()..]);

    if updated.len() > MAX_WRITE_FILE_BYTES {
        return Err("修改后的文件超过 1 MB 写入上限".into());
    }

    std::fs::write(&file_path, updated.as_bytes()).map_err(|e| format!("写入文件失败：{e}"))?;
    let new_hash = sha256_hex(updated.as_bytes());

    Ok(CodeEditResult {
        path: rel_slash,
        base_hash: new_hash,
        previous_hash: current_hash,
        start_line,
        end_line,
        lines_before,
        lines_after,
    })
}

pub(crate) fn code_write_impl(
    root: &Path,
    path: &str,
    content: &str,
    base_hash: Option<&str>,
) -> Result<CodeWriteResult, String> {
    if content.len() > MAX_WRITE_FILE_BYTES {
        return Err("写入内容超过 1 MB 上限".into());
    }
    let (file_path, rel_slash) = resolve_write_file(root, path)?;
    let existed = file_path.exists();
    if existed {
        if !file_path.is_file() {
            return Err("目标路径已存在且不是普通文件".into());
        }
        let expected = base_hash
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "覆写已有文件必须提供 baseHash，请先调用 read".to_string())?;
        let existing_bytes = std::fs::read(&file_path).map_err(|_| "读取已有文件失败")?;
        let disk_hash = sha256_hex(&existing_bytes);
        if disk_hash != expected {
            return Err("文件已被外部修改（baseHash 不一致），已取消覆写以防丢失改动".into());
        }
    } else if let Some(parent) = file_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建父目录：{e}"))?;
        let canon_root = canonical_root(root)?;
        ensure_within_root(&canon_root, parent)?;
    }

    std::fs::write(&file_path, content.as_bytes()).map_err(|e| format!("写入文件失败：{e}"))?;
    let new_hash = sha256_hex(content.as_bytes());
    Ok(CodeWriteResult {
        path: rel_slash,
        created: !existed,
        base_hash: new_hash,
        bytes: content.len(),
    })
}

fn walk_workspace_files(
    canon_root: &Path,
    dir: &Path,
    explicit_prefix: &str,
    visitor: &mut impl FnMut(&Path, String) -> bool,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();

    for entry_path in paths {
        let Ok(meta) = std::fs::symlink_metadata(&entry_path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            let Ok(target) = std::fs::canonicalize(&entry_path) else {
                continue;
            };
            if !target.starts_with(canon_root) {
                continue;
            }
        }
        let Ok(rel) = entry_path.strip_prefix(canon_root) else {
            continue;
        };
        let rel_slash = path_to_slash(rel);
        if meta.is_dir() {
            let name = entry_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            let explicitly_requested = !explicit_prefix.is_empty()
                && (explicit_prefix == rel_slash
                    || explicit_prefix.starts_with(&format!("{rel_slash}/")));
            if !explicitly_requested && DEFAULT_IGNORED_DIRS.contains(&name) {
                continue;
            }
            walk_workspace_files(canon_root, &entry_path, explicit_prefix, visitor);
        } else if meta.is_file() && !visitor(&entry_path, rel_slash) {
            return;
        }
    }
}

pub(crate) fn code_find_impl(
    root: &Path,
    glob: Option<&str>,
    path: Option<&str>,
    limit: Option<usize>,
) -> Result<CodeFindResult, String> {
    let canon_root = canonical_root(root)?;
    let (search_dir, rel_prefix) = resolve_existing_dir(root, path)?;
    let max_items = limit.unwrap_or(DEFAULT_FIND_LIMIT).clamp(1, MAX_FIND_LIMIT);
    let pattern = glob.unwrap_or("");

    let mut files = Vec::new();
    let mut total_matched = 0usize;
    let mut truncated = false;

    walk_workspace_files(
        &canon_root,
        &search_dir,
        &rel_prefix,
        &mut |_, rel_slash| {
            if glob_matches(pattern, &rel_slash) {
                total_matched += 1;
                if files.len() < max_items {
                    files.push(rel_slash);
                } else {
                    truncated = true;
                }
            }
            total_matched < max_items * 4
        },
    );

    Ok(CodeFindResult {
        files,
        total_matched,
        truncated,
    })
}

pub(crate) fn code_grep_impl(
    root: &Path,
    pattern: &str,
    path: Option<&str>,
    glob: Option<&str>,
    limit: Option<usize>,
    case_sensitive: bool,
) -> Result<CodeGrepResult, String> {
    let needle_raw = pattern;
    if needle_raw.is_empty() {
        return Err("搜索关键字 pattern 不能为空".into());
    }
    if needle_raw.len() > 400 {
        return Err("搜索关键字过长（最多 400 字符）".into());
    }
    let canon_root = canonical_root(root)?;
    let (search_dir, rel_prefix) = resolve_existing_dir(root, path)?;
    let max_matches = limit.unwrap_or(DEFAULT_GREP_LIMIT).clamp(1, MAX_GREP_LIMIT);
    let glob_pat = glob.unwrap_or("");
    let needle = if case_sensitive {
        needle_raw.to_owned()
    } else {
        needle_raw.to_lowercase()
    };

    let mut matches = Vec::new();
    let mut scanned_files = 0usize;
    let mut truncated = false;

    walk_workspace_files(
        &canon_root,
        &search_dir,
        &rel_prefix,
        &mut |full_path, rel_slash| {
            if !glob_matches(glob_pat, &rel_slash) {
                return true;
            }
            let Ok(meta) = std::fs::metadata(full_path) else {
                return true;
            };
            if meta.len() > MAX_GREP_FILE_BYTES {
                return true;
            }
            let Ok(bytes) = std::fs::read(full_path) else {
                return true;
            };
            if is_probably_binary(&bytes) {
                return true;
            }
            let Ok(content) = String::from_utf8(bytes) else {
                return true;
            };
            scanned_files += 1;
            for (idx, line) in content.lines().enumerate() {
                let matched = if case_sensitive {
                    line.contains(&needle)
                } else {
                    line.to_lowercase().contains(&needle)
                };
                if matched {
                    if matches.len() >= max_matches {
                        truncated = true;
                        return false;
                    }
                    let preview: String = line.chars().take(MAX_GREP_LINE_CHARS).collect();
                    matches.push(CodeGrepMatch {
                        path: rel_slash.clone(),
                        line: idx + 1,
                        text: preview,
                    });
                }
            }
            true
        },
    );

    Ok(CodeGrepResult {
        matches,
        scanned_files,
        truncated,
    })
}

pub(crate) fn code_project_rules_impl(root: &Path) -> Result<ProjectRulesResult, String> {
    let canon_root = canonical_root(root)?;
    let mut files = Vec::new();
    for name in PROJECT_RULE_CANDIDATES {
        let candidate = canon_root.join(name);
        if !candidate.exists() {
            continue;
        }
        let Ok(resolved) = ensure_within_root(&canon_root, &candidate) else {
            continue;
        };
        if !resolved.is_file() {
            continue;
        }
        let Ok(bytes) = std::fs::read(&resolved) else {
            continue;
        };
        if is_probably_binary(&bytes) {
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        let content = if text.len() > MAX_PROJECT_RULE_BYTES {
            format!(
                "{}\n\n[规则文件超过 16 KB，已截断]",
                truncate_utf8_prefix(&text, MAX_PROJECT_RULE_BYTES)
            )
        } else {
            text
        };
        files.push(ProjectRuleFile {
            path: (*name).to_owned(),
            content,
        });
    }
    Ok(ProjectRulesResult { files })
}

async fn read_bounded(mut reader: impl AsyncRead + Unpin, limit: u64) -> (Vec<u8>, bool) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut overflow = false;
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let remaining = (limit as usize).saturating_sub(buf.len());
                if remaining == 0 {
                    overflow = true;
                    continue;
                }
                if n <= remaining {
                    buf.extend_from_slice(&chunk[..n]);
                } else {
                    buf.extend_from_slice(&chunk[..remaining]);
                    overflow = true;
                }
            }
        }
    }
    (buf, overflow)
}

// Both callers set kill_on_drop before spawn. Reject an uncontained
// process before returning a task id or waiting on inherited pipes.
#[cfg(windows)]
fn shell_tree(child: &tokio::process::Child) -> Result<super::cli::ProcessTree, String> {
    super::cli::ProcessTree::attach(child.id().ok_or("终端进程已退出")?)
}

pub(crate) async fn shell_exec_impl(
    root: &Path,
    command: &str,
    cwd: Option<&str>,
    timeout_ms: Option<u64>,
) -> Result<ShellExecResult, String> {
    let cmd_trimmed = command.trim();
    if cmd_trimmed.is_empty() {
        return Err("执行的命令不能为空".into());
    }
    if cmd_trimmed.len() > 8_000 {
        return Err("命令长度超过上限（8000 字符）".into());
    }
    let (work_dir, rel_cwd) = resolve_existing_dir(root, cwd)?;
    let timeout = Duration::from_millis(
        timeout_ms
            .unwrap_or(DEFAULT_SHELL_TIMEOUT_MS)
            .clamp(1_000, MAX_SHELL_TIMEOUT_MS),
    );

    let mut proc = if cfg!(windows) {
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-NonInteractive", "-Command", cmd_trimmed]);
        #[cfg(windows)]
        c.creation_flags(0x08000000);
        c
    } else {
        let mut c = Command::new("sh");
        c.args(["-c", cmd_trimmed]);
        c
    };

    proc.current_dir(&work_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let started = Instant::now();
    let mut child = proc.spawn().map_err(|e| format!("无法启动终端进程：{e}"))?;

    #[cfg(windows)]
    let tree = shell_tree(&child)?;

    let stdout_handle = child.stdout.take();
    let stderr_handle = child.stderr.take();

    let stdout_task = tokio::spawn(async move {
        match stdout_handle {
            Some(r) => read_bounded(r, MAX_SHELL_RAW_BYTES).await,
            None => (Vec::new(), false),
        }
    });
    let stderr_task = tokio::spawn(async move {
        match stderr_handle {
            Some(r) => read_bounded(r, MAX_SHELL_RAW_BYTES).await,
            None => (Vec::new(), false),
        }
    });

    let mut timed_out = false;
    let exit_code = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) => status.code(),
        Ok(Err(e)) => return Err(format!("等待命令退出失败：{e}")),
        Err(_) => {
            timed_out = true;
            let _ = child.kill().await;
            let _ = child.wait().await;
            None
        }
    };

    // A descendant can hold stdout/stderr open after the shell exits.
    // Confirm job termination before awaiting EOF, even on a normal exit.
    #[cfg(windows)]
    tree.finish_shell().await?;
    let (stdout_bytes, stdout_overflow) = stdout_task.await.unwrap_or_default();
    let (stderr_bytes, stderr_overflow) = stderr_task.await.unwrap_or_default();

    let stdout_raw = String::from_utf8_lossy(&stdout_bytes);
    let stderr_raw = String::from_utf8_lossy(&stderr_bytes);

    let (stdout, stdout_trunc) =
        truncate_head_tail(&stdout_raw, SHELL_HEAD_BYTES, SHELL_TAIL_BYTES);
    let (stderr, stderr_trunc) =
        truncate_head_tail(&stderr_raw, SHELL_HEAD_BYTES / 2, SHELL_TAIL_BYTES / 2);

    Ok(ShellExecResult {
        command: cmd_trimmed.to_owned(),
        cwd: if rel_cwd.is_empty() {
            ".".into()
        } else {
            rel_cwd
        },
        exit_code,
        timed_out,
        duration_ms: started.elapsed().as_millis() as u64,
        stdout,
        stderr,
        truncated: stdout_overflow || stderr_overflow || stdout_trunc || stderr_trunc,
        task_id: None,
        running: Some(false),
    })
}

fn code_file_root(
    workspace: &str,
    state: State<'_, AppState>,
    path: &str,
) -> Result<PathBuf, String> {
    with_workspace_session(workspace, state, |session| {
        if session.mode == crate::SessionMode::SpaceStore {
            return Err("请为代码操作选择挂载目录".into());
        }
        if session.mode == crate::SessionMode::Mount {
            let mut current = session.root.clone();
            for component in normalize_rel_path(path)?.components() {
                if component
                    .as_os_str()
                    .to_string_lossy()
                    .trim_end_matches([' ', '.'])
                    .eq_ignore_ascii_case(".tano")
                {
                    return Err("挂载目录不允许访问 .tano".into());
                }
                current.push(component);
                if std::fs::symlink_metadata(&current).is_ok_and(|m| crate::storage::is_link(&m)) {
                    return Err("挂载目录不允许通过符号链接访问代码文件".into());
                }
            }
        }
        Ok(session.root.clone())
    })
}

#[tauri::command]
pub async fn assistant_code_read(
    workspace_id: String,
    path: String,
    offset: Option<usize>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<CodeReadResult, String> {
    let root = code_file_root(&workspace_id, state, &path)?;
    tokio::task::spawn_blocking(move || code_read_impl(&root, &path, offset, limit))
        .await
        .map_err(|_| "代码读取任务异常中止".to_string())?
}

#[tauri::command]
pub async fn assistant_code_edit(
    workspace_id: String,
    path: String,
    old_text: String,
    new_text: String,
    base_hash: String,
    run_id: Option<String>,
    state: State<'_, AppState>,
    assistant_state: State<'_, super::AssistantState>,
) -> Result<CodeEditResult, String> {
    let root = code_file_root(&workspace_id, state, &path)?;
    let need_checkpoint = run_id.is_some();
    let (snapshot, edit_res) = tokio::task::spawn_blocking(move || {
        let snap = if need_checkpoint {
            resolve_existing_file(&root, &path)
                .ok()
                .and_then(|(existing, rel)| std::fs::read(&existing).ok().map(|bytes| (rel, bytes)))
        } else {
            None
        };
        let res = code_edit_impl(&root, &path, &old_text, &new_text, &base_hash);
        (snap, res)
    })
    .await
    .map_err(|_| "代码编辑任务异常中止".to_string())?;
    if let (Some(rid), Some((rel, bytes))) = (run_id.as_deref(), snapshot) {
        assistant_state
            .checkpoints
            .record_before_write(&workspace_id, rid, &rel, Some(bytes));
    }
    edit_res
}

#[tauri::command]
pub async fn assistant_code_write(
    workspace_id: String,
    path: String,
    content: String,
    base_hash: Option<String>,
    run_id: Option<String>,
    state: State<'_, AppState>,
    assistant_state: State<'_, super::AssistantState>,
) -> Result<CodeWriteResult, String> {
    let root = code_file_root(&workspace_id, state, &path)?;
    let need_checkpoint = run_id.is_some();
    let (snapshot, write_res) = tokio::task::spawn_blocking(move || {
        let snap = if need_checkpoint {
            resolve_write_file(&root, &path).ok().map(|(target, rel)| {
                let orig = if target.is_file() {
                    std::fs::read(&target).ok()
                } else {
                    None
                };
                (rel, orig)
            })
        } else {
            None
        };
        let res = code_write_impl(&root, &path, &content, base_hash.as_deref());
        (snap, res)
    })
    .await
    .map_err(|_| "代码写入任务异常中止".to_string())?;
    if let (Some(rid), Some((rel, orig))) = (run_id.as_deref(), snapshot) {
        assistant_state
            .checkpoints
            .record_before_write(&workspace_id, rid, &rel, orig);
    }
    write_res
}

#[tauri::command]
pub async fn assistant_code_find(
    workspace_id: String,
    glob: Option<String>,
    path: Option<String>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<CodeFindResult, String> {
    let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
    tokio::task::spawn_blocking(move || {
        code_find_impl(&root, glob.as_deref(), path.as_deref(), limit)
    })
    .await
    .map_err(|_| "文件遍历任务异常中止".to_string())?
}

#[tauri::command]
pub async fn assistant_code_grep(
    workspace_id: String,
    pattern: String,
    path: Option<String>,
    glob: Option<String>,
    limit: Option<usize>,
    case_sensitive: Option<bool>,
    state: State<'_, AppState>,
) -> Result<CodeGrepResult, String> {
    let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
    tokio::task::spawn_blocking(move || {
        code_grep_impl(
            &root,
            &pattern,
            path.as_deref(),
            glob.as_deref(),
            limit,
            case_sensitive.unwrap_or(false),
        )
    })
    .await
    .map_err(|_| "代码搜索任务异常中止".to_string())?
}

#[tauri::command]
pub async fn assistant_code_project_rules(
    workspace_id: String,
    state: State<'_, AppState>,
) -> Result<ProjectRulesResult, String> {
    let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
    tokio::task::spawn_blocking(move || code_project_rules_impl(&root))
        .await
        .map_err(|_| "项目规则读取任务异常中止".to_string())?
}

#[tauri::command]
pub async fn assistant_shell_exec(
    webview: tauri::Webview,
    invocation: tauri::ipc::Request<'_>,
    workspace_id: String,
    command: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    background: Option<bool>,
    state: State<'_, AppState>,
    assistant_state: State<'_, super::AssistantState>,
) -> Result<ShellExecResult, String> {
    let check = crate::activation::operation_guard(&webview, &invocation, "assistant_shell_exec");
    crate::activation::while_active(&check, async {
        let root = with_workspace_session(&workspace_id, state, |s| Ok(s.root.clone()))?;
        if background == Some(true) {
            let cmd_trimmed = command.trim();
            if cmd_trimmed.is_empty() {
                return Err("执行的命令不能为空".into());
            }
            let (work_dir, rel_cwd) = resolve_existing_dir(&root, cwd.as_deref())?;
            let _gate = assistant_state
                .admission
                .lock()
                .map_err(|_| "任务注册失败")?;
            check()?;
            let summary = assistant_state.bg_processes.spawn_background(
                &workspace_id,
                &work_dir,
                rel_cwd,
                cmd_trimmed,
            )?;
            return Ok(ShellExecResult {
                command: summary.command,
                cwd: summary.cwd,
                exit_code: None,
                timed_out: false,
                duration_ms: 0,
                stdout: String::new(),
                stderr: String::new(),
                truncated: false,
                task_id: Some(summary.task_id),
                running: Some(true),
            });
        }
        shell_exec_impl(&root, &command, cwd.as_deref(), timeout_ms).await
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_read_edit_write_enforce_base_hash_and_uniqueness() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        let created = code_write_impl(root, "src/app.ts", "const a = 1;\nconst b = 2;\n", None)
            .expect("create file");
        assert!(created.created);
        assert_eq!(created.path, "src/app.ts");

        let read = code_read_impl(root, "src/app.ts", Some(1), Some(10)).expect("read file");
        assert_eq!(read.total_lines, 2);
        assert_eq!(read.base_hash, created.base_hash);
        assert!(read.content.contains("1: const a = 1;"));

        let stale = code_edit_impl(root, "src/app.ts", "const a = 1;", "const a = 10;", "wrong");
        assert!(stale.is_err());

        let edited = code_edit_impl(
            root,
            "src/app.ts",
            "const a = 1;",
            "const a = 42;",
            &read.base_hash,
        )
        .expect("edit file");
        assert_ne!(edited.base_hash, read.base_hash);
        assert_eq!(edited.start_line, 1);

        assert!(code_write_impl(root, "src/app.ts", "dup\ndup\n", None).is_err());

        let overwritten =
            code_write_impl(root, "src/app.ts", "dup\ndup\n", Some(&edited.base_hash))
                .expect("overwrite with hash");
        assert!(!overwritten.created);

        let dup_err = code_edit_impl(root, "src/app.ts", "dup", "uniq", &overwritten.base_hash);
        assert!(dup_err.is_err());
    }

    #[test]
    fn rejects_path_traversal_outside_workspace() {
        let dir = tempfile::tempdir().unwrap();
        assert!(code_read_impl(dir.path(), "../secret.txt", None, None).is_err());
        assert!(code_write_impl(dir.path(), "../escape.txt", "nope", None).is_err());
    }

    #[test]
    fn code_find_and_grep_skip_ignored_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        code_write_impl(
            root,
            "src/main.rs",
            "fn hello() {\n    println!(\"hi\");\n}\n",
            None,
        )
        .unwrap();
        code_write_impl(root, "node_modules/pkg/index.js", "fn hello() {}\n", None).unwrap();

        let found = code_find_impl(root, Some("**/*.rs"), None, None).unwrap();
        assert_eq!(found.files, vec!["src/main.rs"]);

        let grepped = code_grep_impl(root, "hello", None, None, None, false).unwrap();
        assert_eq!(grepped.matches.len(), 1);
        assert_eq!(grepped.matches[0].path, "src/main.rs");
        assert_eq!(grepped.matches[0].line, 1);
    }

    #[test]
    fn project_rules_reads_agents_and_claude_md_with_cap() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        code_write_impl(root, "AGENTS.md", "# Rules\nAlways run tests.\n", None).unwrap();
        code_write_impl(root, "CLAUDE.md", &"x".repeat(20_000), None).unwrap();

        let res = code_project_rules_impl(root).expect("read project rules");
        assert_eq!(res.files.len(), 2);
        assert_eq!(res.files[0].path, "AGENTS.md");
        assert!(res.files[0].content.contains("Always run tests."));
        assert_eq!(res.files[1].path, "CLAUDE.md");
        assert!(res.files[1].content.contains("已截断"));
    }

    #[tokio::test]
    async fn shell_exec_runs_command_and_captures_output() {
        let dir = tempfile::tempdir().unwrap();
        let res = shell_exec_impl(dir.path(), "echo hello-tano-coding", None, Some(10_000))
            .await
            .expect("shell exec");
        assert_eq!(res.exit_code, Some(0));
        assert!(!res.timed_out);
        assert!(res.stdout.contains("hello-tano-coding"));
    }

    #[test]
    fn head_tail_truncation_keeps_tail_errors() {
        let long = format!(
            "{}MIDDLE{}TAIL_ERROR_LINE",
            "A".repeat(8000),
            "B".repeat(30_000)
        );
        let (out, truncated) = truncate_head_tail(&long, 1024, 2048);
        assert!(truncated);
        assert!(out.starts_with("AAAA"));
        assert!(out.ends_with("TAIL_ERROR_LINE"));
        assert!(out.contains("输出已截断"));
    }
}
