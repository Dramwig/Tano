// SPDX-License-Identifier: Apache-2.0
//! Remote SSH workspace storage operations with full Tano invariants:
//! - `.tano/config.json` (v1) and `.tano/identities.json` (v1) on remote server
//! - Local SQLite `index.sqlite` cache for stable short IDs, scan fingerprints, and FTS5 search
//! - Strict base-hash compare-and-swap atomic writes and symlink escape defense
//! - Remote attachments, Excel backup-and-save, and bounded-cache `tano-asset://` responses

use super::{
    transport::{RemoteScannedEntry, RemoteTransport, RemoteWriteCheckOutcome},
    types::{RemoteConnectionPhase, RemoteTrashMode, RemoteWorkspaceInfo},
    uri::{join_remote_posix, remote_display_name},
};
use crate::{
    assets,
    assistant_files::FileChangeRequest,
    error::NativeError,
    identity_manifest::{self, IdentityFile, IdentityManifest},
    storage::{
        self, allocate_reference_id, claim_reference_id, database, hash, is_editable_code_path,
        is_markdown, is_short_id, is_workspace_data_path, Entry, Snapshot, Workspace, WriteResult,
        MAX_DOCUMENT_BYTES, MAX_WORKSPACE_ENTRIES,
    },
};
use rusqlite::{params, Transaction};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::http::{Request, Response, StatusCode};

const MAX_CODE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_ASSET_BYTES: u64 = 50 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;
const ASSET_CACHE_MAX_BYTES: usize = 32 * 1024 * 1024;

#[derive(Default)]
pub struct AssetCache {
    entries: HashMap<String, Vec<u8>>,
    order: VecDeque<String>,
    total_bytes: usize,
}

impl AssetCache {
    pub fn get(&mut self, key: &str) -> Option<Vec<u8>> {
        let bytes = self.entries.get(key)?.clone();
        self.order.retain(|k| k != key);
        self.order.push_back(key.to_owned());
        Some(bytes)
    }

    pub fn insert(&mut self, key: String, bytes: Vec<u8>) {
        if bytes.len() > ASSET_CACHE_MAX_BYTES / 2 {
            return;
        }
        if let Some(old) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.len());
            self.order.retain(|k| k != &key);
        }
        while self.total_bytes + bytes.len() > ASSET_CACHE_MAX_BYTES {
            let Some(evict) = self.order.pop_front() else {
                break;
            };
            if let Some(removed) = self.entries.remove(&evict) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.len());
            }
        }
        self.total_bytes += bytes.len();
        self.order.push_back(key.clone());
        self.entries.insert(key, bytes);
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
        self.total_bytes = 0;
    }
}

fn is_standard_document_path(relative: &str) -> bool {
    let p = Path::new(relative);
    is_markdown(p)
        || storage::is_structured_doc(p)
        || p.file_name().is_some_and(|name| {
            let s = name.to_string_lossy();
            s == "capabilities.json"
                || s.ends_with(".tano.json")
                || s.ends_with(".tano-relations.json")
        })
}

fn validate_editable_relative(relative: &str) -> Result<bool, String> {
    let data_path = is_workspace_data_path(relative);
    storage::validate_relative_path(relative, data_path)?;
    if is_standard_document_path(relative) {
        Ok(false)
    } else if !data_path && is_editable_code_path(Path::new(relative)) {
        Ok(true)
    } else {
        Err(
            NativeError::UnsupportedFormat("当前版本仅编辑 Markdown、数据表和常见代码/纯文本文件")
                .into(),
        )
    }
}

pub(crate) async fn ensure_no_symlink_chain(
    transport: &dyn RemoteTransport,
    root: &str,
    relative: &str,
) -> Result<String, String> {
    let full = join_remote_posix(root, relative).map_err(|e| e.to_string())?;
    let mut current = root.to_owned();
    for segment in relative.split('/').filter(|s| !s.is_empty()) {
        current = if current == "/" {
            format!("/{segment}")
        } else {
            format!("{current}/{segment}")
        };
        if let Some(stat) = transport.lstat(&current).await.map_err(|e| e.to_string())? {
            if stat.is_symlink {
                return Err(
                    NativeError::SymlinkEscape("为保护工作空间，不跟随远端符号链接").into(),
                );
            }
        }
    }
    Ok(full)
}

async fn ensure_remote_parent_dirs(
    transport: &dyn RemoteTransport,
    root: &str,
    relative: &str,
) -> Result<String, String> {
    let data_path = is_workspace_data_path(relative);
    storage::validate_relative_path(relative, data_path)?;
    let parts: Vec<&str> = relative.split('/').collect();
    // Pre-flight check all existing prefixes before creating any directory on the remote host.
    for count in 1..=parts.len() {
        let prefix_rel = parts[..count].join("/");
        let prefix_abs = join_remote_posix(root, &prefix_rel).map_err(|e| e.to_string())?;
        match transport
            .lstat(&prefix_abs)
            .await
            .map_err(|e| e.to_string())?
        {
            Some(stat) if stat.is_symlink => {
                return Err(
                    NativeError::SymlinkEscape("为保护工作空间，不跟随远端符号链接").into(),
                );
            }
            Some(stat) if count < parts.len() && !stat.is_dir => {
                return Err(NativeError::InvalidPath("远端目标父路径不是文件夹").into());
            }
            Some(_) => {}
            None => break,
        }
    }
    for count in 1..parts.len() {
        let parent_rel = parts[..count].join("/");
        let parent_abs = ensure_no_symlink_chain(transport, root, &parent_rel).await?;
        match transport
            .lstat(&parent_abs)
            .await
            .map_err(|e| e.to_string())?
        {
            Some(stat) if stat.is_dir && !stat.is_symlink => {}
            Some(stat) if stat.is_symlink => {
                return Err(
                    NativeError::SymlinkEscape("为保护工作空间，不跟随远端符号链接").into(),
                );
            }
            Some(_) => {
                return Err(NativeError::InvalidPath("远端目标父路径不是文件夹").into());
            }
            None => {
                if let Err(err) = transport.mkdir(&parent_abs).await {
                    // Handle concurrent creation races by re-checking lstat before failing.
                    match transport
                        .lstat(&parent_abs)
                        .await
                        .map_err(|e| e.to_string())?
                    {
                        Some(stat) if stat.is_dir && !stat.is_symlink => {}
                        Some(stat) if stat.is_symlink => {
                            return Err(NativeError::SymlinkEscape(
                                "为保护工作空间，不跟随远端符号链接",
                            )
                            .into());
                        }
                        Some(_) => {
                            return Err(NativeError::InvalidPath("远端目标父路径不是文件夹").into());
                        }
                        None => return Err(err.to_string()),
                    }
                } else {
                    match transport
                        .lstat(&parent_abs)
                        .await
                        .map_err(|e| e.to_string())?
                    {
                        Some(stat) if stat.is_dir && !stat.is_symlink => {}
                        Some(stat) if stat.is_symlink => {
                            return Err(NativeError::SymlinkEscape(
                                "为保护工作空间，不跟随远端符号链接",
                            )
                            .into());
                        }
                        _ => {
                            return Err(NativeError::InvalidPath("远端目标父路径不是文件夹").into());
                        }
                    }
                }
            }
        }
    }
    ensure_no_symlink_chain(transport, root, relative).await
}

mod attachments;
mod documents;
mod manifest;
mod scan;

pub use attachments::*;
pub use documents::*;
pub use manifest::*;
pub use scan::*;
