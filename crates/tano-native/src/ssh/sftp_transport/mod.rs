// SPDX-License-Identifier: Apache-2.0
//! Phase 1 RemoteTransport implementation over multiplexed `russh` + `russh-sftp`.
//! Zero remote installation required; supports `~/.ssh/config`, `ProxyJump`,
//! `ProxyCommand`, OS SSH Agent, key/password/keyboard-interactive auth,
//! strict host-key TOFU/MITM checks, single-RTT fast scan/hash, atomic base-hash writes,
//! and adaptive remote watching.

use super::{
    agent,
    challenges::SshChallengePrompter,
    config::{default_identity_files, resolve_jump_hop, ResolvedSshTarget},
    credentials::{self, SshSecrets},
    known_hosts::{self, HostKeyCheck},
    transport::{
        RemoteExecOutput, RemoteScannedEntry, RemoteStat, RemoteTransport, RemoteWatchEvent,
        RemoteWatchHandle, RemoteWriteCheckOutcome,
    },
    types::{
        RemoteDirEntry, RemoteServerCapabilities, SshAuthMethod, SshAuthPromptEvent,
        SshAuthPromptItem, SshHostKeyPromptEvent,
    },
    uri::{join_remote_posix, normalize_remote_posix_path, shell_single_quote},
};
use crate::{
    error::NativeError,
    storage::{self, is_workspace_data_directory, is_workspace_data_path},
};
use async_trait::async_trait;
use russh::{
    client::{self, AuthResult, Handle, KeyboardInteractiveAuthResponse},
    keys::{
        load_secret_key, Algorithm, Error as KeyError, HashAlg, PrivateKeyWithHashAlg,
        PublicKeyOrCertificate,
    },
    ChannelMsg, Disconnect,
};
use russh_sftp::{
    client::SftpSession,
    protocol::{FileAttributes, OpenFlags, StatusCode},
};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    pin::Pin,
    process::Stdio,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf},
    net::TcpStream,
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{mpsc, watch},
};

const MAX_READ_BYTES: u64 = 50 * 1024 * 1024;
const MAX_JUMP_DEPTH: usize = 4;

#[derive(Clone)]
pub struct ConnectOptions {
    pub app_data: PathBuf,
    pub prompter: Arc<dyn SshChallengePrompter>,
    /// Optional explicit secrets override (used in isolated tests without touching OS keyring).
    pub secrets_override: Option<SshSecrets>,
    pub use_keyring: bool,
    pub use_os_agent: bool,
}

mod client_auth;
mod exec;
mod transport_impl;

use client_auth::{connect_target_boxed, ClientHandler};
use exec::{exec_on_handle, leased_exec, probe_remote, ExecChannel, ExecConnection};
use transport_impl::{attrs_to_stat, map_sftp_err};

type SessionCheck = Arc<dyn Fn() -> Result<(), String> + Send + Sync>;

#[derive(Clone)]
pub struct SshSftpTransport {
    check: SessionCheck,
    _target: ResolvedSshTarget,
    handle: ExecConnection,
    _jump_handles: Arc<Vec<Handle<ClientHandler>>>,
    sftp: Arc<SftpSession>,
    capabilities: RemoteServerCapabilities,
    home: String,
    _sha_tool: Option<String>,
}

impl SshSftpTransport {
    #[cfg(test)]
    pub(super) fn pending_opens(&self) -> Arc<tokio::sync::Semaphore> {
        self.handle.pending.clone()
    }

    pub(super) fn begin_close(&self) {
        self.handle.closed.send_replace(true);
        self.handle.pending.close();
    }

    // Sessions share a connection but never each other's activation.
    pub(super) fn for_session(
        &self,
        check: impl Fn() -> Result<(), String> + Send + Sync + 'static,
    ) -> Self {
        Self {
            check: Arc::new(check),
            ..self.clone()
        }
    }

    fn active(&self) -> Result<(), NativeError> {
        (self.check)().map_err(NativeError::Message)?;
        self.handle.connected().map_err(NativeError::Message)
    }

    pub async fn connect(
        target: ResolvedSshTarget,
        options: ConnectOptions,
    ) -> Result<(Self, Duration), String> {
        let started = Instant::now();
        let (handle, jump_handles) = connect_target_boxed(target.clone(), options, 0).await?;
        let handle = ExecConnection::new(handle);

        let sftp_channel = handle
            .client
            .channel_open_session()
            .await
            .map_err(|e| format!("无法打开 SFTP 通道：{e}"))?;
        sftp_channel
            .request_subsystem(true, "sftp")
            .await
            .map_err(|e| format!("远端服务器未启用 SFTP 子系统：{e}"))?;
        let sftp = SftpSession::new(sftp_channel.into_stream())
            .await
            .map_err(|e| format!("SFTP 会话初始化失败：{e}"))?;
        sftp.set_timeout(30);
        let sftp = Arc::new(sftp);

        let (capabilities, probed_home, sha_tool) = probe_remote(&handle).await;
        let home = match probed_home {
            Some(dir) if dir.starts_with('/') => {
                normalize_remote_posix_path(&dir).unwrap_or("/".into())
            }
            _ => sftp
                .canonicalize(".")
                .await
                .ok()
                .and_then(|p| normalize_remote_posix_path(&p).ok())
                .unwrap_or_else(|| "/".into()),
        };

        let elapsed = started.elapsed();
        Ok((
            Self {
                _target: target,
                handle,
                _jump_handles: Arc::new(jump_handles),
                check: Arc::new(|| Ok(())),
                sftp,
                capabilities,
                home,
                _sha_tool: sha_tool,
            },
            elapsed,
        ))
    }

    async fn check_no_symlink_components(
        &self,
        root: &str,
        relative: &str,
    ) -> Result<String, NativeError> {
        let full = join_remote_posix(root, relative)?;
        let mut current = normalize_remote_posix_path(root)?;
        for segment in relative.split('/').filter(|s| !s.is_empty()) {
            current = if current == "/" {
                format!("/{segment}")
            } else {
                format!("{current}/{segment}")
            };
            if let Some(stat) = self.lstat(&current).await? {
                if stat.is_symlink {
                    return Err(NativeError::SymlinkEscape(
                        "为保护工作空间，不跟随远端符号链接",
                    ));
                }
            }
        }
        Ok(full)
    }

    async fn scan_tree_python(
        &self,
        root: &str,
        limit: usize,
    ) -> Result<Vec<RemoteScannedEntry>, NativeError> {
        let script = r#"
import json, os, stat, sys
root = sys.argv[1]
limit = int(sys.argv[2])
IGNORED = {"node_modules", "target", "dist"}
DATA_DIRS = {".tano", ".tano/objects", ".tano/conflicts", ".tano/annotations", ".tano/discussions", ".tano/document-layout", ".tano/suggestions", ".tano/tables", ".tano/rules", ".tano/templates", ".tano/views", ".tano/files", ".tano/modules"}
def is_data_dir(rel):
    if rel in DATA_DIRS or rel.startswith(".tano/objects/") or rel.startswith(".tano/conflicts/"):
        return True
    if rel.startswith(".tano/modules/"):
        parts = rel[len(".tano/modules/"):].split("/")
        return len(parts) == 1 or (len(parts) == 2 and parts[1] == "assets")
    return False
def is_data_path(rel):
    if not rel.startswith(".tano/"):
        return False
    sub = rel[6:]
    if sub in ("capabilities.json", "settings.tano.json", "relations.tano-relations.json", "plugins.tano.json", "modules/policy.tano.json"):
        return True
    if sub.startswith("modules/"):
        parts = sub[len("modules/"):].split("/")
        if len(parts) == 2 and parts[1] == "package.json":
            return True
        if len(parts) == 3 and parts[1] == "assets" and len(parts[2]) == 64:
            return True
        return False
    if sub.startswith(("objects/", "annotations/", "discussions/", "document-layout/", "suggestions/", "tables/", "templates/", "views/", "files/")) and sub.endswith(".tano.json"):
        return True
    if sub.startswith("conflicts/") and (sub.endswith(".md") or sub.endswith(".table.json") or sub.endswith(".tano.json")):
        return True
    if sub == "rules/assistant.md" or (sub.startswith("rules/") and sub.endswith(".md")):
        return True
    return False
visited = 0
def walk(cur, prefix):
    global visited
    try:
        names = sorted(os.listdir(cur))
    except OSError as exc:
        sys.stderr.write(str(exc))
        sys.exit(2)
    for name in names:
        rel = name if not prefix else prefix + "/" + name
        internal = rel == ".tano" or rel.startswith(".tano/")
        if rel != ".tano" and (name.startswith(".") or name in IGNORED):
            continue
        full = os.path.join(cur, name)
        try:
            st = os.lstat(full)
        except OSError:
            continue
        mode = st.st_mode
        if stat.S_ISLNK(mode):
            continue
        is_dir = stat.S_ISDIR(mode)
        is_file = stat.S_ISREG(mode)
        if not is_dir and not is_file:
            continue
        if internal and is_file and not is_data_path(rel):
            continue
        if visited >= limit:
            sys.stderr.write("LIMIT_EXCEEDED")
            sys.exit(3)
        visited += 1
        if internal and is_dir:
            if is_data_dir(rel):
                walk(full, rel)
            continue
        mtime_ns = getattr(st, "st_mtime_ns", int(st.st_mtime * 1_000_000_000))
        ctime_ns = getattr(st, "st_ctime_ns", mtime_ns)
        nkey = f"{st.st_dev}:{st.st_ino}"
        stamp = f"{nkey}:{st.st_size}:{mtime_ns}:{ctime_ns}"
        print(json.dumps({"p": rel, "n": name, "d": is_dir, "s": st.st_size, "m": mtime_ns // 1_000_000, "k": nkey, "t": stamp}, ensure_ascii=False))
        if is_dir:
            walk(full, rel)
walk(root, "")
"#;
        let cmd = format!(
            "python3 -c {} {} {}",
            shell_single_quote(script)?,
            shell_single_quote(root)?,
            limit
        );
        let out = self
            .exec_bounded(
                &cmd,
                None,
                32 * 1024 * 1024,
                32 * 1024,
                Duration::from_secs(45),
            )
            .await?;
        if out.exit_code == 3 {
            return Err(NativeError::SizeLimit(
                "远端工作空间文件数量超过上限，请选择更小的子目录",
            ));
        }
        if out.exit_code != 0 {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(NativeError::Message(format!(
                "远端目录扫描失败：{}",
                err.trim()
            )));
        }
        #[derive(serde::Deserialize)]
        struct Row {
            p: String,
            n: String,
            d: bool,
            s: u64,
            m: u64,
            k: String,
            t: String,
        }
        let mut entries = Vec::new();
        for line in out.stdout.split(|&b| b == b'\n') {
            if line.is_empty() {
                continue;
            }
            let row: Row = serde_json::from_slice(line)
                .map_err(|_| NativeError::Message("远端扫描输出格式无效".into()))?;
            entries.push(RemoteScannedEntry {
                path: row.p,
                name: row.n,
                is_dir: row.d,
                size: row.s,
                modified_ms: row.m,
                native_key: row.k,
                stamp: row.t,
            });
        }
        self.active()?;
        Ok(entries)
    }

    async fn scan_tree_sftp(
        &self,
        root: &str,
        limit: usize,
    ) -> Result<Vec<RemoteScannedEntry>, NativeError> {
        let mut entries = Vec::new();
        let mut queue = vec![String::new()];
        let mut visited = 0usize;
        while let Some(prefix) = queue.pop() {
            let dir_path = join_remote_posix(root, &prefix)?;
            self.active()?;
            let read_dir = self
                .sftp
                .read_dir(&dir_path)
                .await
                .map_err(|e| map_sftp_err("读取远端目录失败", e))?;
            for item in read_dir {
                let name = item.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let rel = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                let internal = rel == ".tano" || rel.starts_with(".tano/");
                if rel != ".tano" && storage::ignored_workspace_name(&name) {
                    continue;
                }
                let attrs = item.metadata();
                let stat = attrs_to_stat(&attrs);
                if stat.is_symlink || (!stat.is_dir && !stat.is_file) {
                    continue;
                }
                if internal && stat.is_file && !is_workspace_data_path(&rel) {
                    continue;
                }
                if visited >= limit {
                    return Err(NativeError::SizeLimit(
                        "远端工作空间文件数量超过上限，请选择更小的子目录",
                    ));
                }
                visited += 1;
                if internal && stat.is_dir {
                    if is_workspace_data_directory(&rel) {
                        queue.push(rel);
                    }
                    continue;
                }
                entries.push(RemoteScannedEntry {
                    path: rel.clone(),
                    name,
                    is_dir: stat.is_dir,
                    size: stat.size,
                    modified_ms: stat.modified_ms,
                    native_key: stat.native_key,
                    stamp: stat.stamp,
                });
                if stat.is_dir {
                    queue.push(rel);
                }
            }
        }
        self.active()?;
        Ok(entries)
    }
}
