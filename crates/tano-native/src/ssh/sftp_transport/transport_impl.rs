// SPDX-License-Identifier: Apache-2.0
use super::*;

pub(super) fn attrs_to_stat(attrs: &FileAttributes) -> RemoteStat {
    let ft = attrs.file_type();
    let size = attrs.size.unwrap_or(0);
    let modified_ms = u64::from(attrs.mtime.unwrap_or(0)) * 1000;
    let stamp = format!("sftp:{size}:{modified_ms}");
    RemoteStat {
        is_dir: ft.is_dir(),
        is_file: ft.is_file(),
        is_symlink: ft.is_symlink(),
        size,
        modified_ms,
        permissions: attrs.permissions,
        native_key: String::new(),
        stamp,
    }
}

pub(super) fn map_sftp_err(context: &str, err: russh_sftp::client::error::Error) -> NativeError {
    match err {
        russh_sftp::client::error::Error::Status(status)
            if status.status_code == StatusCode::NoSuchFile =>
        {
            NativeError::NotFound("远端文件或目录不存在")
        }
        russh_sftp::client::error::Error::Status(status)
            if status.status_code == StatusCode::PermissionDenied =>
        {
            NativeError::Message(format!("{context}：远端服务器拒绝访问（权限不足）"))
        }
        other => NativeError::Message(format!("{context}：{other}")),
    }
}

#[async_trait]
impl RemoteTransport for SshSftpTransport {
    fn transport_kind(&self) -> &'static str {
        "sftp"
    }

    fn capabilities(&self) -> RemoteServerCapabilities {
        self.capabilities.clone()
    }

    async fn health_check(&self) -> Result<Duration, NativeError> {
        self.active()?;
        let started = Instant::now();
        self.sftp
            .symlink_metadata(&self.home)
            .await
            .map_err(|e| map_sftp_err("SSH 连接健康检查失败", e))?;
        Ok(started.elapsed())
    }

    async fn canonicalize_dir(&self, remote_path: &str) -> Result<String, NativeError> {
        self.active()?;
        let expanded = if remote_path == "~" {
            self.home.clone()
        } else if let Some(rest) = remote_path.strip_prefix("~/") {
            join_remote_posix(&self.home, rest)?
        } else {
            normalize_remote_posix_path(remote_path)?
        };
        let canonical = self
            .sftp
            .canonicalize(&expanded)
            .await
            .map_err(|e| map_sftp_err("无法访问远端目录，请确认路径存在", e))?;
        let canonical = normalize_remote_posix_path(&canonical)?;
        let meta = self
            .sftp
            .metadata(&canonical)
            .await
            .map_err(|e| map_sftp_err("无法读取远端目录属性", e))?;
        if !meta.file_type().is_dir() {
            return Err(NativeError::InvalidPath("请选择一个远端文件夹"));
        }
        Ok(canonical)
    }

    async fn home_dir(&self) -> Result<String, NativeError> {
        self.active()?;
        Ok(self.home.clone())
    }

    async fn list_dir(
        &self,
        remote_path: &str,
        include_hidden: bool,
    ) -> Result<Vec<RemoteDirEntry>, NativeError> {
        self.active()?;
        let dir = self.canonicalize_dir(remote_path).await?;
        let read_dir = self
            .sftp
            .read_dir(&dir)
            .await
            .map_err(|e| map_sftp_err("无法列出远端目录", e))?;
        let mut entries = Vec::new();
        for item in read_dir {
            let name = item.file_name();
            if name == "." || name == ".." {
                continue;
            }
            let is_hidden = name.starts_with('.');
            if is_hidden && !include_hidden {
                continue;
            }
            let attrs = item.metadata();
            let stat = attrs_to_stat(&attrs);
            let full = if dir == "/" {
                format!("/{name}")
            } else {
                format!("{dir}/{name}")
            };
            let kind = if stat.is_dir {
                "directory"
            } else if stat.is_file {
                "file"
            } else {
                "other"
            };
            entries.push(RemoteDirEntry {
                name,
                path: full,
                kind: kind.into(),
                size: stat.size,
                modified: stat.modified_ms,
                is_symlink: stat.is_symlink,
                is_hidden,
            });
        }
        entries.sort_by(|a, b| {
            let a_dir = a.kind == "directory";
            let b_dir = b.kind == "directory";
            b_dir
                .cmp(&a_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        self.active()?;
        Ok(entries)
    }

    async fn lstat(&self, remote_path: &str) -> Result<Option<RemoteStat>, NativeError> {
        self.active()?;
        match self.sftp.symlink_metadata(remote_path).await {
            Ok(attrs) => Ok(Some(attrs_to_stat(&attrs))),
            Err(russh_sftp::client::error::Error::Status(status))
                if status.status_code == StatusCode::NoSuchFile =>
            {
                Ok(None)
            }
            Err(err) => Err(map_sftp_err("无法获取远端文件属性", err)),
        }
    }

    async fn scan_tree(
        &self,
        root: &str,
        limit: usize,
    ) -> Result<Vec<RemoteScannedEntry>, NativeError> {
        self.active()?;
        let root = normalize_remote_posix_path(root)?;
        if self.capabilities.fast_scan {
            let result = self.scan_tree_python(&root, limit).await;
            self.active()?;
            match result {
                Ok(entries) => return Ok(entries),
                Err(NativeError::SizeLimit(msg)) => return Err(NativeError::SizeLimit(msg)),
                Err(_) => {
                    // Fall back to pure SFTP walk if python3 fails unexpectedly.
                }
            }
        }
        self.scan_tree_sftp(&root, limit).await
    }

    async fn batch_hash(
        &self,
        root: &str,
        relative_paths: &[String],
    ) -> Result<HashMap<String, String>, NativeError> {
        self.active()?;
        if relative_paths.is_empty() {
            return Ok(HashMap::new());
        }
        let root = normalize_remote_posix_path(root)?;
        for rel in relative_paths {
            storage::validate_relative_path(rel, is_workspace_data_path(rel))
                .map_err(NativeError::Message)?;
        }

        if self.capabilities.fast_scan {
            let script = r#"
import hashlib, os, stat, sys
root = sys.argv[1]
for line in sys.stdin:
    rel = line.rstrip("\n")
    if not rel:
        continue
    full = os.path.join(root, rel)
    try:
        st = os.lstat(full)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            continue
        h = hashlib.sha256()
        with open(full, "rb") as f:
            while True:
                chunk = f.read(65536)
                if not chunk:
                    break
                h.update(chunk)
        print(h.hexdigest() + "\t" + rel)
    except OSError:
        continue
"#;
            let cmd = format!(
                "python3 -c {} {}",
                shell_single_quote(script)?,
                shell_single_quote(&root)?
            );
            let stdin = format!("{}\n", relative_paths.join("\n"));
            if let Ok(out) = self
                .exec_bounded(
                    &cmd,
                    Some(stdin.as_bytes()),
                    8 * 1024 * 1024,
                    32 * 1024,
                    Duration::from_secs(60),
                )
                .await
            {
                if out.exit_code == 0 {
                    let mut map = HashMap::new();
                    for line in String::from_utf8_lossy(&out.stdout).lines() {
                        if let Some((digest, rel)) = line.split_once('\t') {
                            if digest.len() == 64 {
                                map.insert(rel.to_owned(), digest.to_owned());
                            }
                        }
                    }
                    self.active()?;
                    return Ok(map);
                }
            }
        }

        self.active()?;
        // Pure SFTP fallback (bounded sequential/chunked read)
        let mut map = HashMap::with_capacity(relative_paths.len());
        for rel in relative_paths {
            let full = self.check_no_symlink_components(&root, rel).await?;
            if let Ok((bytes, _)) = self.read_bytes(&full, MAX_READ_BYTES).await {
                map.insert(rel.clone(), storage::hash(&bytes));
            }
        }
        self.active()?;
        Ok(map)
    }

    async fn read_bytes(
        &self,
        remote_path: &str,
        max_bytes: u64,
    ) -> Result<(Vec<u8>, RemoteStat), NativeError> {
        self.active()?;
        let path = normalize_remote_posix_path(remote_path)?;
        let stat = self
            .lstat(&path)
            .await?
            .ok_or(NativeError::NotFound("远端文件不存在"))?;
        if stat.is_symlink {
            return Err(NativeError::SymlinkEscape(
                "为保护工作空间，不跟随远端符号链接",
            ));
        }
        if !stat.is_file {
            return Err(NativeError::InvalidPath("远端路径不是普通文件"));
        }
        if stat.size > max_bytes {
            return Err(NativeError::SizeLimit("远端文件超过允许的大小限制"));
        }
        self.active()?;
        let mut file = self
            .sftp
            .open(&path)
            .await
            .map_err(|e| map_sftp_err("无法打开远端文件", e))?;
        let mut bytes = Vec::with_capacity(stat.size.min(1024 * 1024) as usize);
        let mut chunk = vec![0u8; 64 * 1024];
        loop {
            if let Err(error) = self.active() {
                let _ = file.close().await;
                return Err(error);
            }
            let n = file
                .read(&mut chunk)
                .await
                .map_err(|e| NativeError::Message(format!("读取远端文件失败：{e}")))?;
            if n == 0 {
                break;
            }
            if (bytes.len() + n) as u64 > max_bytes {
                let _ = file.close().await;
                return Err(NativeError::SizeLimit("远端文件超过允许的大小限制"));
            }
            bytes.extend_from_slice(&chunk[..n]);
        }
        let _ = file.close().await;
        self.active()?;
        Ok((bytes, stat))
    }

    async fn write_atomic_checked(
        &self,
        root: &str,
        relative: &str,
        bytes: &[u8],
        expected_hash: Option<&str>,
    ) -> Result<RemoteWriteCheckOutcome, NativeError> {
        self.active()?;
        storage::validate_relative_path(relative, is_workspace_data_path(relative))
            .map_err(NativeError::Message)?;
        let target = self.check_no_symlink_components(root, relative).await?;
        let existing = self.lstat(&target).await?;

        let preserve_mode = match (&existing, expected_hash) {
            (None, Some(_)) => return Ok(RemoteWriteCheckOutcome::Missing),
            (Some(_), None) => return Err(NativeError::AlreadyExists("同名文件已存在")),
            (Some(stat), Some(expected)) => {
                if stat.is_symlink || !stat.is_file {
                    return Err(NativeError::SymlinkEscape("目标不是工作区内的普通文件"));
                }
                let (current_bytes, current_stat) =
                    self.read_bytes(&target, MAX_READ_BYTES).await?;
                let current_hash = storage::hash(&current_bytes);
                if current_hash != expected {
                    return Ok(RemoteWriteCheckOutcome::Conflict {
                        current_bytes,
                        current_hash,
                        modified_ms: current_stat.modified_ms,
                    });
                }
                if current_bytes == bytes {
                    return Ok(RemoteWriteCheckOutcome::Saved {
                        modified_ms: current_stat.modified_ms,
                    });
                }
                stat.permissions
            }
            (None, None) => None,
        };

        let parent = target
            .rsplit_once('/')
            .map(|(p, _)| if p.is_empty() { "/" } else { p })
            .unwrap_or("/");
        let tmp_name = format!(".tano-{}.tmp", uuid::Uuid::new_v4());
        let tmp_path = if parent == "/" {
            format!("/{tmp_name}")
        } else {
            format!("{parent}/{tmp_name}")
        };

        let mut attrs = FileAttributes::empty();
        if let Some(mode) = preserve_mode {
            attrs.permissions = Some(mode & 0o777);
        }
        self.active()?;
        let mut file = self
            .sftp
            .open_with_flags_and_attributes(
                &tmp_path,
                OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                attrs,
            )
            .await
            .map_err(|e| map_sftp_err("无法创建远端临时文件", e))?;
        if let Err(err) = self.active() {
            let _ = file.close().await;
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(err);
        }
        if let Err(err) = file.write_all(bytes).await {
            let _ = file.close().await;
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(NativeError::Message(format!("写入远端临时文件失败：{err}")));
        }
        let _ = file.flush().await;
        if let Err(err) = file.close().await {
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(NativeError::Message(format!("关闭远端临时文件失败：{err}")));
        }

        // Re-verify base hash right before atomic commit to shrink race window.
        let verified = async {
            if let Some(expected) = expected_hash {
                match self.lstat(&target).await? {
                    None => {
                        return Ok(Some(RemoteWriteCheckOutcome::Missing));
                    }
                    Some(stat) if stat.is_symlink || !stat.is_file => {
                        return Err(NativeError::SymlinkEscape("目标在写入期间已变为符号链接"));
                    }
                    Some(_) => {
                        let (latest_bytes, latest_stat) =
                            self.read_bytes(&target, MAX_READ_BYTES).await?;
                        let latest_hash = storage::hash(&latest_bytes);
                        if latest_hash != expected {
                            return Ok(Some(RemoteWriteCheckOutcome::Conflict {
                                current_bytes: latest_bytes,
                                current_hash: latest_hash,
                                modified_ms: latest_stat.modified_ms,
                            }));
                        }
                    }
                }
            }

            Ok(None)
        }
        .await;
        match verified {
            Ok(None) => {}
            Ok(Some(outcome)) => {
                let _ = self.sftp.remove_file(&tmp_path).await;
                return Ok(outcome);
            }
            Err(error) => {
                let _ = self.sftp.remove_file(&tmp_path).await;
                return Err(error);
            }
        }

        // Once backup rename begins, complete or restore even after revocation.
        let commit_res = async {
            self.active()?;
            if expected_hash.is_none() {
                // SFTP v3 rename fails if destination exists (atomic noclobber create).
                self.sftp
                    .rename(&tmp_path, &target)
                    .await
                    .map_err(|e| map_sftp_err("原子创建远端文件失败", e))
            } else if self.capabilities.shell {
                // Atomic POSIX rename(2) via `mv -f`.
                let cmd = format!(
                    "mv -f -- {} {}",
                    shell_single_quote(&tmp_path)?,
                    shell_single_quote(&target)?
                );
                let out = self
                    .exec_bounded(&cmd, None, 4096, 8192, Duration::from_secs(15))
                    .await?;
                if out.exit_code == 0 {
                    Ok(())
                } else {
                    Err(NativeError::Message(format!(
                        "替换远端文件失败：{}",
                        String::from_utf8_lossy(&out.stderr).trim()
                    )))
                }
            } else {
                // SFTP-only server fallback: rename existing to backup, move tmp in place, remove backup.
                let backup_path = if parent == "/" {
                    format!("/.tano-bak-{}.tmp", uuid::Uuid::new_v4())
                } else {
                    format!("{parent}/.tano-bak-{}.tmp", uuid::Uuid::new_v4())
                };
                self.sftp
                    .rename(&target, &backup_path)
                    .await
                    .map_err(|e| map_sftp_err("无法暂存远端旧文件", e))?;
                match self.sftp.rename(&tmp_path, &target).await {
                    Ok(()) => {
                        let _ = self.sftp.remove_file(&backup_path).await;
                        Ok(())
                    }
                    Err(err) => {
                        let _ = self.sftp.rename(&backup_path, &target).await;
                        Err(map_sftp_err("替换远端文件失败", err))
                    }
                }
            }
        }
        .await;

        if let Err(err) = commit_res {
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(err);
        }

        let updated = self
            .lstat(&target)
            .await
            .ok()
            .flatten()
            .ok_or_else(|| {
                NativeError::Message("远端写入已提交，无法核实最新状态，请重新读取后再操作".into())
            })?
            .modified_ms;
        Ok(RemoteWriteCheckOutcome::Saved {
            modified_ms: updated,
        })
    }

    async fn write_atomic_replace(
        &self,
        remote_path: &str,
        bytes: &[u8],
    ) -> Result<RemoteStat, NativeError> {
        self.active()?;
        let target = normalize_remote_posix_path(remote_path)?;
        let parent = target
            .rsplit_once('/')
            .map(|(p, _)| if p.is_empty() { "/" } else { p })
            .unwrap_or("/");
        let tmp_name = format!(".tano-{}.tmp", uuid::Uuid::new_v4());
        let tmp_path = if parent == "/" {
            format!("/{tmp_name}")
        } else {
            format!("{parent}/{tmp_name}")
        };
        self.active()?;
        let mut file = self
            .sftp
            .open_with_flags(
                &tmp_path,
                OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            )
            .await
            .map_err(|e| map_sftp_err("无法创建远端临时文件", e))?;
        if let Err(err) = self.active() {
            let _ = file.close().await;
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(err);
        }
        if let Err(err) = file.write_all(bytes).await {
            let _ = file.close().await;
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(NativeError::Message(format!("写入远端文件失败：{err}")));
        }
        let _ = file.flush().await;
        if let Err(e) = file.close().await {
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(NativeError::Message(format!("关闭远端文件失败：{e}")));
        }

        // Once backup rename begins, complete or restore even after revocation.
        let replaced = async {
            self.active()?;
            if self.capabilities.shell {
                let cmd = format!(
                    "mv -f -- {} {}",
                    shell_single_quote(&tmp_path)?,
                    shell_single_quote(&target)?
                );
                let out = self
                    .exec_bounded(&cmd, None, 4096, 8192, Duration::from_secs(15))
                    .await?;
                if out.exit_code == 0 {
                    Ok(())
                } else {
                    Err(NativeError::Message(format!(
                        "原子替换远端文件失败：{}",
                        String::from_utf8_lossy(&out.stderr).trim()
                    )))
                }
            } else {
                match self.sftp.rename(&tmp_path, &target).await {
                    Ok(()) => Ok(()),
                    Err(_) => {
                        self.active()?;
                        let backup = format!("{tmp_path}.bak");
                        let _ = self.sftp.rename(&target, &backup).await;
                        match self.sftp.rename(&tmp_path, &target).await {
                            Ok(()) => {
                                let _ = self.sftp.remove_file(&backup).await;
                                Ok(())
                            }
                            Err(e) => {
                                let _ = self.sftp.rename(&backup, &target).await;
                                Err(map_sftp_err("替换远端文件失败", e))
                            }
                        }
                    }
                }
            }
        }
        .await;
        if let Err(err) = replaced {
            let _ = self.sftp.remove_file(&tmp_path).await;
            return Err(err);
        }
        self.lstat(&target).await.ok().flatten().ok_or_else(|| {
            NativeError::Message("远端替换已提交，无法核实最新状态，请重新读取后再操作".into())
        })
    }

    async fn mkdir(&self, remote_path: &str) -> Result<(), NativeError> {
        self.active()?;
        let path = normalize_remote_posix_path(remote_path)?;
        self.sftp
            .create_dir(&path)
            .await
            .map_err(|e| map_sftp_err("无法创建远端文件夹", e))
    }

    async fn mkdir_all(&self, remote_path: &str) -> Result<(), NativeError> {
        self.active()?;
        let path = normalize_remote_posix_path(remote_path)?;
        if path == "/" {
            return Ok(());
        }
        let mut current = String::new();
        for segment in path.split('/').filter(|s| !s.is_empty()) {
            current.push('/');
            current.push_str(segment);
            match self.lstat(&current).await? {
                Some(stat) if stat.is_dir && !stat.is_symlink => {}
                Some(stat) if stat.is_symlink => {
                    return Err(NativeError::SymlinkEscape("远端路径包含符号链接目录"));
                }
                Some(_) => {
                    return Err(NativeError::InvalidPath("远端父路径不是文件夹"));
                }
                None => {
                    self.active()?;
                    self.sftp
                        .create_dir(&current)
                        .await
                        .map_err(|e| map_sftp_err("无法创建远端目录", e))?;
                }
            }
        }
        Ok(())
    }

    async fn rmdir(&self, remote_path: &str) -> Result<(), NativeError> {
        self.active()?;
        let path = normalize_remote_posix_path(remote_path)?;
        self.sftp
            .remove_dir(&path)
            .await
            .map_err(|e| map_sftp_err("远端文件夹不为空或无法移除", e))
    }

    async fn rename_noclobber(&self, from: &str, to: &str) -> Result<(), NativeError> {
        self.active()?;
        let from = normalize_remote_posix_path(from)?;
        let to = normalize_remote_posix_path(to)?;
        if self.lstat(&to).await?.is_some() {
            return Err(NativeError::AlreadyExists("目标名称已经存在"));
        }
        self.active()?;
        self.sftp
            .rename(&from, &to)
            .await
            .map_err(|e| map_sftp_err("重命名或移动远端条目失败", e))
    }

    async fn remove_file(&self, remote_path: &str) -> Result<(), NativeError> {
        self.active()?;
        let path = normalize_remote_posix_path(remote_path)?;
        self.sftp
            .remove_file(&path)
            .await
            .map_err(|e| map_sftp_err("删除远端文件失败", e))
    }

    async fn remove_dir_recursive(&self, remote_path: &str) -> Result<(), NativeError> {
        self.active()?;
        let root = normalize_remote_posix_path(remote_path)?;
        if root == "/" {
            return Err(NativeError::InvalidPath("拒绝删除根目录"));
        }
        let mut stack = vec![(root, false)];
        let mut visited = HashSet::new();
        while let Some((dir, expanded)) = stack.pop() {
            self.active()?;
            if expanded {
                self.sftp
                    .remove_dir(&dir)
                    .await
                    .map_err(|e| map_sftp_err("删除远端目录失败", e))?;
                continue;
            }
            if !visited.insert(dir.clone()) {
                continue;
            }
            stack.push((dir.clone(), true));
            let items = self
                .sftp
                .read_dir(&dir)
                .await
                .map_err(|e| map_sftp_err("读取远端目录失败", e))?;
            for item in items {
                let name = item.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let child = format!("{dir}/{name}");
                let stat = attrs_to_stat(&item.metadata());
                if stat.is_dir && !stat.is_symlink {
                    stack.push((child, false));
                } else {
                    self.active()?;
                    self.sftp
                        .remove_file(&child)
                        .await
                        .map_err(|e| map_sftp_err("删除远端文件失败", e))?;
                }
            }
        }
        Ok(())
    }

    async fn exec_bounded(
        &self,
        command: &str,
        stdin: Option<&[u8]>,
        stdout_limit: usize,
        stderr_limit: usize,
        timeout: Duration,
    ) -> Result<RemoteExecOutput, NativeError> {
        self.active()?;
        if !self.capabilities.shell {
            return Err(NativeError::PlatformUnavailable(
                "当前远端服务器仅支持 SFTP，不支持远端 Shell 命令",
            ));
        }
        exec_on_handle(
            Some(&self.check),
            &self.handle,
            command,
            stdin,
            stdout_limit,
            stderr_limit,
            timeout,
        )
        .await
    }

    async fn exec_stream_lines(
        &self,
        command: &str,
        stdin_payload: Vec<u8>,
        max_bytes: usize,
        cancel: watch::Receiver<bool>,
        on_line: Box<dyn Fn(Vec<u8>) -> Result<(), String> + Send>,
    ) -> Result<(i32, Vec<u8>, Vec<u8>), NativeError> {
        self.active()?;
        if !self.capabilities.shell {
            return Err(NativeError::PlatformUnavailable(
                "当前远端服务器不支持执行远端 CLI",
            ));
        }
        let check = || {
            (self.check)()?;
            self.handle.connected()?;
            if cancel.has_changed().is_err() || *cancel.borrow() {
                return Err("已停止远端生成".into());
            }
            Ok(())
        };
        leased_exec(check, async move {
            let mut guard = ExecChannel::open(&self.handle, Some(&self.check)).await?;
            let channel = guard.0.as_mut().unwrap();
            check().map_err(NativeError::Message)?;
            channel
                .exec(true, command)
                .await
                .map_err(|e| NativeError::Message(format!("无法启动远端 CLI：{e}")))?;
            check().map_err(NativeError::Message)?;
            if !stdin_payload.is_empty() {
                channel
                    .data(&stdin_payload[..])
                    .await
                    .map_err(|e| NativeError::Message(format!("发送远端 CLI 输入失败：{e}")))?;
            }
            channel
                .eof()
                .await
                .map_err(|e| NativeError::Message(format!("关闭远端 CLI 输入失败：{e}")))?;

            let mut stdout = Vec::new();
            let mut stderr = Vec::new();
            let mut pending_line = Vec::new();
            let mut exit_code = -1;

            while let Some(msg) = channel.wait().await {
                check().map_err(NativeError::Message)?;
                match msg {
                    ChannelMsg::Data { data } => {
                        if stdout.len() + data.len() > max_bytes {
                            return Err(NativeError::SizeLimit("远端 CLI 输出超过大小限制"));
                        }
                        stdout.extend_from_slice(&data);
                        pending_line.extend_from_slice(&data);
                        while let Some(pos) = pending_line.iter().position(|&b| b == b'\n') {
                            let line: Vec<u8> = pending_line.drain(..=pos).collect();
                            check().map_err(NativeError::Message)?;
                            if let Err(err) = on_line(line) {
                                return Err(NativeError::Message(err));
                            }
                        }
                    }
                    ChannelMsg::ExtendedData { data, ext } if ext == 1 => {
                        if stderr.len() + data.len() <= 256 * 1024 {
                            stderr.extend_from_slice(&data);
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status } => {
                        exit_code = exit_status as i32;
                    }
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
            guard.0.take();
            check().map_err(NativeError::Message)?;
            if !pending_line.is_empty() {
                if let Err(err) = on_line(pending_line) {
                    return Err(NativeError::Message(err));
                }
            }
            Ok((exit_code, stdout, stderr))
        })
        .await
    }

    async fn start_watch(
        &self,
        root: &str,
        poll_interval: Duration,
        tx: mpsc::Sender<RemoteWatchEvent>,
    ) -> Result<RemoteWatchHandle, NativeError> {
        self.active()?;
        let root = normalize_remote_posix_path(root)?;
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let handle = self.handle.clone();
        let sftp = self.sftp.clone();
        let use_inotify = self.capabilities.inotify && self.capabilities.shell;
        let use_python = self.capabilities.fast_scan && self.capabilities.shell;
        let interval = poll_interval.clamp(Duration::from_secs(2), Duration::from_secs(60));

        let check = self.check.clone();
        tokio::spawn(async move {
            let watching = || {
                check()?;
                if *handle.closed.borrow()
                    || cancel_rx.has_changed().is_err()
                    || *cancel_rx.borrow()
                {
                    return Err("监听已停止".into());
                }
                Ok(())
            };
            // Guard every await, including queue backpressure and fingerprint I/O.
            let _ = crate::activation::while_active(watching, async {
                if use_inotify {
                    if let Ok(quoted_root) = shell_single_quote(&root) {
                    let cmd = format!(
                        "if command -v inotifywait >/dev/null 2>&1; then \
                         inotifywait -m -r -q -e modify,create,delete,move,attrib \
                         --exclude '/(\\.git|node_modules|target|dist)(/|$)' -- {quoted_root}; \
                         elif command -v fswatch >/dev/null 2>&1; then \
                         fswatch -r --exclude '/(\\.git|node_modules|target|dist)(/|$)' {quoted_root}; fi"
                    );
                        if let Ok(mut guard) = ExecChannel::open(&handle, Some(&check)).await {
                            watching()?;
                            let channel = guard.0.as_mut().unwrap();
                            if channel.exec(true, cmd).await.is_ok() {
                                let mut last_emit = Instant::now() - Duration::from_secs(1);
                                while let Some(msg) = channel.wait().await {
                                    match msg {
                                        ChannelMsg::Data { data } if !data.is_empty() && last_emit.elapsed() >= Duration::from_millis(250) => {
                                            watching()?;
                                            last_emit = Instant::now();
                                            if tx.send(RemoteWatchEvent::Changed).await.is_err() { return Ok(()); }
                                        }
                                        ChannelMsg::Close => break,
                                        _ => {}
                                    }
                                }
                                guard.0.take();
                            }
                        }
                    }
                }

                let mut last_fingerprint = None;
                loop {
                    tokio::time::sleep(interval).await;
                    let next = compute_light_fingerprint(&check, &handle, &sftp, &root, use_python).await;
                    watching()?;
                    let event = match next {
                        Ok(fp) => {
                            let changed = last_fingerprint.as_ref().is_some_and(|prev| prev != &fp);
                            last_fingerprint = Some(fp);
                            if !changed { continue; }
                            RemoteWatchEvent::Changed
                        }
                        Err(err) => RemoteWatchEvent::Error(err),
                    };
                    if tx.send(event).await.is_err() { return Ok(()); }
                }
            }).await;
        });

        Ok(RemoteWatchHandle::new(cancel_tx))
    }

    async fn close(&self) {
        self.begin_close();
        let _ = self.sftp.close().await;
        let _ = self
            .handle
            .client
            .disconnect(Disconnect::ByApplication, "Tano disconnected", "en")
            .await;
    }
}

async fn compute_light_fingerprint(
    check: &SessionCheck,
    handle: &ExecConnection,
    sftp: &SftpSession,
    root: &str,
    use_python: bool,
) -> Result<String, String> {
    if use_python {
        let script = r#"
import hashlib, os, stat, sys
root = sys.argv[1]
h = hashlib.sha256()
IGNORED = {"node_modules", "target", "dist"}
for dirpath, dirnames, filenames in os.walk(root):
    rel_dir = os.path.relpath(dirpath, root)
    dirnames[:] = sorted(d for d in dirnames if not (d.startswith(".") and not (rel_dir == "." and d == ".tano")) and d not in IGNORED)
    for name in sorted(filenames):
        if name.startswith(".") and not rel_dir.startswith(".tano"):
            continue
        full = os.path.join(dirpath, name)
        try:
            st = os.lstat(full)
            if stat.S_ISLNK(st.st_mode):
                continue
            h.update(f"{rel_dir}/{name}:{st.st_size}:{getattr(st, 'st_mtime_ns', int(st.st_mtime))}\n".encode())
        except OSError:
            pass
print(h.hexdigest())
"#;
        let cmd = format!(
            "python3 -c {} {}",
            shell_single_quote(script).map_err(|e| e.to_string())?,
            shell_single_quote(root).map_err(|e| e.to_string())?
        );
        if let Ok(out) = exec_on_handle(
            Some(check),
            handle,
            &cmd,
            None,
            4096,
            4096,
            Duration::from_secs(10),
        )
        .await
        {
            if out.exit_code == 0 {
                return Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned());
            }
        }
    }
    // Pure SFTP top-level + .tano mtime summary fallback
    let mut parts = Vec::new();
    for dir in [root.to_owned(), format!("{root}/.tano")] {
        check()?;
        if let Ok(entries) = sftp.read_dir(&dir).await {
            for entry in entries {
                let name = entry.file_name();
                if name == "." || name == ".." {
                    continue;
                }
                let m = entry.metadata();
                parts.push(format!(
                    "{dir}/{name}:{}:{}",
                    m.size.unwrap_or(0),
                    m.mtime.unwrap_or(0)
                ));
            }
        }
    }
    parts.sort();
    Ok(storage::hash(parts.join("\n").as_bytes()))
}
