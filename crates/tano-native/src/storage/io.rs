use super::{
    hash,
    identity::{assert_workspace_identity, database},
    is_markdown, is_structured_doc, modified,
    path_guard::{ensure_file_parent, is_workspace_data_path, resolve, resolve_storage},
    Snapshot, WriteResult, MAX_DOCUMENT_BYTES, MAX_WORKSPACE_ENTRIES,
};
pub use crate::temporary::temporary;
use crate::{error::NativeError, SessionMode};
use rusqlite::params;
use std::{fs, io::Read, path::Path};

/// Bounded regular-file reader that rejects symlinks and oversized payloads.
pub fn read_bounded(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(|_| "目标文件已不可用")?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() > limit as u64 {
        return Err("需要普通文件，且文件不能超过容量限制".into());
    }
    let mut result = Vec::new();
    fs::File::open(path)
        .map_err(|_| "无法读取目标文件")?
        .take(limit as u64 + 1)
        .read_to_end(&mut result)
        .map_err(|_| "无法读取目标文件")?;
    if result.len() > limit {
        return Err("目标文件超过容量限制".into());
    }
    Ok(result)
}

/// Unlike recycling a directory, this never removes hidden or concurrently added children.
pub fn remove_empty_folder(root: &Path, workspace_id: &str, relative: &str) -> Result<(), String> {
    assert_workspace_identity(root, workspace_id)?;
    remove_user_folder(root, relative)
}

pub(crate) fn remove_user_folder(root: &Path, relative: &str) -> Result<(), String> {
    let target = resolve(root, relative, true)?;
    if fs::symlink_metadata(root.join(relative))
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err(NativeError::SymlinkEscape("不能转换符号链接文件夹").into());
    }
    if !fs::symlink_metadata(&target)
        .map_err(|e| e.to_string())?
        .is_dir()
    {
        return Err(NativeError::InvalidPath("只能移除空文件夹").into());
    }
    fs::remove_dir(target).map_err(|e| format!("文件夹不为空或无法移除：{e}"))
}

fn is_conflict_copy(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "json")
        && path.ancestors().any(|p| p.ends_with(".tano/conflicts"))
}

fn is_workspace_module_package_file(path: &Path) -> bool {
    if path.file_name().and_then(|name| name.to_str()) != Some("package.json") {
        return false;
    }
    let Some(module_dir) = path.parent() else {
        return false;
    };
    let Some(modules_dir) = module_dir.parent() else {
        return false;
    };
    let Some(tano_dir) = modules_dir.parent() else {
        return false;
    };
    modules_dir.file_name().and_then(|name| name.to_str()) == Some("modules")
        && tano_dir.file_name().and_then(|name| name.to_str()) == Some(".tano")
}

/// Portable recommendations are input only. Keep them out of the document
/// writer, which uses read() for conditional writes.
pub(crate) fn read_workspace_input(path: &Path) -> Result<Snapshot, String> {
    if path.ends_with(".tano/rules/recommended-modules.json") {
        return read_utf8_bounded(path, 16 * 1024, true);
    }
    read(path)
}

pub fn read(path: &Path) -> Result<Snapshot, String> {
    if !is_markdown(path)
        && !is_structured_doc(path)
        && !is_workspace_module_package_file(path)
        && !is_conflict_copy(path)
        && path.file_name().is_none_or(|name| {
            name != "capabilities.json"
                && !name.to_string_lossy().ends_with(".tano.json")
                && !name.to_string_lossy().ends_with(".tano-relations.json")
        })
    {
        return Err(NativeError::UnsupportedFormat("当前版本仅编辑 Markdown 文档和数据表").into());
    }
    read_utf8_bounded(path, MAX_DOCUMENT_BYTES, false)
}

pub(crate) fn read_code(path: &Path) -> Result<Snapshot, String> {
    if !super::is_editable_code_path(path) {
        return Err(NativeError::UnsupportedFormat("此文件类型不支持代码/纯文本编辑").into());
    }
    read_utf8_bounded(path, 2 * 1024 * 1024, true)
}

fn read_utf8_bounded(path: &Path, limit: u64, reject_nul: bool) -> Result<Snapshot, String> {
    let metadata = fs::metadata(path).map_err(|e| e.to_string())?;
    if metadata.len() > limit {
        return Err(NativeError::SizeLimit("文档超过编辑大小限制，请使用外部编辑器").into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    if reject_nul && bytes.contains(&0) {
        return Err(NativeError::UnsupportedFormat("检测到二进制文件，无法作为纯文本编辑").into());
    }
    let content = String::from_utf8(bytes.clone())
        .map_err(|_| NativeError::InvalidEncoding("文档必须使用 UTF-8 编码"))?;
    Ok(Snapshot {
        content,
        hash: hash(&bytes),
        modified: modified(&metadata),
    })
}

pub fn create_atomic(path: &Path, content: &[u8]) -> Result<(), String> {
    temporary(path, content)?
        .persist_noclobber(path)
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn validate_create_input(path: &Path, content: &str, code: bool) -> Result<(), String> {
    if code {
        if !super::is_editable_code_path(path) {
            return Err(
                NativeError::UnsupportedFormat("此文件类型不支持作为代码/纯文本创建").into(),
            );
        }
        if content.len() as u64 > 2 * 1024 * 1024 {
            return Err(NativeError::SizeLimit("代码/文本文件不能超过 2 MB").into());
        }
        if content.as_bytes().contains(&0) {
            return Err(NativeError::InvalidEncoding("纯文本内容不能包含空字节").into());
        }
        return Ok(());
    }
    if !is_markdown(path)
        && !is_structured_doc(path)
        && !is_workspace_module_package_file(path)
        && !is_conflict_copy(path)
        && path.file_name().is_none_or(|name| {
            name != "capabilities.json"
                && !name.to_string_lossy().ends_with(".tano.json")
                && !name.to_string_lossy().ends_with(".tano-relations.json")
        })
    {
        return Err(
            NativeError::UnsupportedFormat("请使用 .md、.markdown 或 .table.json 扩展名").into(),
        );
    }
    if content.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err(NativeError::SizeLimit("文档不能超过 8 MB").into());
    }
    Ok(())
}

pub fn create(path: &Path, content: &str) -> Result<(), String> {
    validate_create_input(path, content, false)?;
    create_atomic(path, content.as_bytes())
}

pub(crate) fn create_code(path: &Path, content: &str) -> Result<(), String> {
    validate_create_input(path, content, true)?;
    create_atomic(path, content.as_bytes())
}

pub(crate) fn write_code(
    path: &Path,
    content: &str,
    expected: &str,
) -> Result<WriteResult, String> {
    if !super::is_editable_code_path(path) {
        return Err(NativeError::UnsupportedFormat("此文件类型不支持代码/纯文本编辑").into());
    }
    if !path.exists() {
        return Ok(WriteResult::Missing);
    }
    if content.len() as u64 > 2 * 1024 * 1024 {
        return Err(NativeError::SizeLimit("代码/文本文件不能超过 2 MB").into());
    }
    if content.as_bytes().contains(&0) {
        return Err(NativeError::InvalidEncoding("纯文本内容不能包含空字节").into());
    }
    let current = read_code(path)?;
    if current.hash != expected {
        return Ok(WriteResult::Conflict { snapshot: current });
    }
    if content == current.content {
        return Ok(WriteResult::Saved { snapshot: current });
    }
    let staged = temporary(path, content.as_bytes())?;
    staged
        .as_file()
        .set_permissions(fs::metadata(path).map_err(|e| e.to_string())?.permissions())
        .map_err(|e| e.to_string())?;
    let _write_lock = FileWriteLock::acquire(path)?;
    if !path.exists() {
        return Ok(WriteResult::Missing);
    }
    let latest = read_code(path)?;
    if latest.hash != expected {
        return Ok(WriteResult::Conflict { snapshot: latest });
    }
    staged.persist(path).map_err(|e| e.to_string())?;
    Ok(WriteResult::Saved {
        snapshot: Snapshot {
            content: content.into(),
            hash: hash(content.as_bytes()),
            modified: modified(&fs::metadata(path).map_err(|e| e.to_string())?),
        },
    })
}

struct FileWriteLock {
    lock_path: std::path::PathBuf,
}

impl FileWriteLock {
    fn acquire(target: &Path) -> Result<Self, String> {
        let parent = target.parent().ok_or("目标文件路径无效")?;
        let name = target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file");
        let key = &hash(name.as_bytes())[..16];
        let lock_path = parent.join(format!(".tano-write-{key}.lock"));
        for _ in 0..25 {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&lock_path)
            {
                Ok(_) => return Ok(Self { lock_path }),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    if let Ok(meta) = fs::metadata(&lock_path) {
                        if let Ok(age) = meta.modified().and_then(|m| {
                            std::time::SystemTime::now()
                                .duration_since(m)
                                .map_err(|_| std::io::Error::other("clock"))
                        }) {
                            if age.as_secs() > 30 {
                                let _ = fs::remove_file(&lock_path);
                                continue;
                            }
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }
                Err(err) => return Err(err.to_string()),
            }
        }
        Err("文件正被其他 Tano 进程写入，请稍后重试".into())
    }
}

impl Drop for FileWriteLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.lock_path);
    }
}

pub fn write(path: &Path, content: &str, expected: &str) -> Result<WriteResult, String> {
    if !path.exists() {
        return Ok(WriteResult::Missing);
    }
    if content.len() as u64 > MAX_DOCUMENT_BYTES {
        return Err(NativeError::SizeLimit("文档不能超过 8 MB").into());
    }
    let current = read(path)?;
    if current.hash != expected {
        return Ok(WriteResult::Conflict { snapshot: current });
    }
    if content == current.content {
        return Ok(WriteResult::Saved { snapshot: current });
    }
    let staged = temporary(path, content.as_bytes())?;
    staged
        .as_file()
        .set_permissions(fs::metadata(path).map_err(|e| e.to_string())?.permissions())
        .map_err(|e| e.to_string())?;
    // Check again after staging under the shared write lock: serialize against MCP/desktop writers.
    let _write_lock = FileWriteLock::acquire(path)?;
    if !path.exists() {
        return Ok(WriteResult::Missing);
    }
    let latest = read(path)?;
    if latest.hash != expected {
        return Ok(WriteResult::Conflict { snapshot: latest });
    }
    staged.persist(path).map_err(|e| e.to_string())?;
    // Return exactly the bytes we committed, not a potentially newer external write.
    Ok(WriteResult::Saved {
        snapshot: Snapshot {
            content: content.into(),
            hash: hash(content.as_bytes()),
            modified: modified(&fs::metadata(path).map_err(|e| e.to_string())?),
        },
    })
}

#[cfg(windows)]
fn rename_noclobber(source: &Path, destination: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let from: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // Without MOVEFILE_REPLACE_EXISTING, a concurrent destination creation fails safely.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(any(target_os = "android", target_os = "linux"))]
fn rename_noclobber(source: &Path, destination: &Path) -> std::io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(source.as_os_str().as_bytes())?;
    let to = CString::new(destination.as_os_str().as_bytes())?;
    // renameat2 preserves the inode and atomically refuses an existing destination.
    // Android API 26–29 needs the syscall because Bionic lacks the wrapper.
    // SAFETY: both C strings outlive the syscall; no pointer is retained.
    let result = unsafe {
        libc::syscall(
            libc::SYS_renameat2,
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn rename_noclobber(source: &Path, destination: &Path) -> std::io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(source.as_os_str().as_bytes())?;
    let to = CString::new(destination.as_os_str().as_bytes())?;
    // renamex_np with RENAME_EXCL atomically moves both files and directories without clobbering.
    let result = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    if result != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(any(
    windows,
    target_os = "android",
    target_os = "linux",
    target_os = "macos",
    target_os = "ios"
)))]
fn rename_noclobber(source: &Path, destination: &Path) -> std::io::Result<()> {
    fs::hard_link(source, destination)?;
    if let Err(error) = fs::remove_file(source) {
        let _ = fs::remove_file(destination);
        return Err(error);
    }
    Ok(())
}

pub fn rename(
    root: &Path,
    workspace_id: &str,
    from: &str,
    to: &str,
    cache: &Path,
) -> Result<(), String> {
    rename_mode(root, workspace_id, from, to, cache, SessionMode::Managed)
}

pub(crate) fn rename_mode(
    root: &Path,
    workspace_id: &str,
    from: &str,
    to: &str,
    cache: &Path,
    mode: SessionMode,
) -> Result<(), String> {
    mode.check_path(from)?;
    mode.check_path(to)?;
    let source = resolve(root, from, true)?;
    let destination = resolve(root, to, false)?;
    if !source.is_file() || !(is_markdown(&destination) || is_structured_doc(&destination)) {
        return Err(NativeError::UnsupportedFormat("只能重命名 Markdown 文件和数据表").into());
    }
    move_entry_mode(root, workspace_id, from, to, cache, mode)
}

pub fn move_entry(
    root: &Path,
    workspace_id: &str,
    from: &str,
    to: &str,
    cache: &Path,
) -> Result<(), String> {
    move_entry_mode(root, workspace_id, from, to, cache, SessionMode::Managed)
}

pub(crate) fn move_entry_mode(
    root: &Path,
    workspace_id: &str,
    from: &str,
    to: &str,
    cache: &Path,
    mode: SessionMode,
) -> Result<(), String> {
    mode.check_path(from)?;
    mode.check_path(to)?;
    if from == to || to.starts_with(&format!("{from}/")) {
        return Err(NativeError::InvalidPath("不能将文件夹移动到自身或子文件夹").into());
    }
    let source = resolve_storage(root, from, true)?;
    let destination = if is_workspace_data_path(to) {
        ensure_file_parent(root, to)?
    } else {
        resolve(root, to, false)?
    };
    let metadata = fs::symlink_metadata(&source).map_err(|e| e.to_string())?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err(NativeError::InvalidPath("只能移动普通文件或文件夹").into());
    }
    if destination.exists() {
        return Err(NativeError::AlreadyExists("目标名称已经存在").into());
    }
    let mut connection = database(cache)?;
    let transaction = connection.transaction().map_err(|e| e.to_string())?;
    let destination_prefix = format!("{to}/");
    transaction
        .execute(
            "DELETE FROM files WHERE workspace_id=?1 AND (path=?2 OR substr(path,1,length(?3))=?3)",
            params![workspace_id, to, destination_prefix],
        )
        .map_err(|e| e.to_string())?;
    if mode == SessionMode::Managed {
        crate::identity_manifest::begin_move(root, workspace_id, cache, from, to)?;
    }
    rename_noclobber(&source, &destination).map_err(|e| e.to_string())?;
    let source_prefix = format!("{from}/");
    transaction
        .execute(
            "UPDATE files SET path=?1 || substr(path,length(?2)+1) WHERE workspace_id=?3 AND (path=?2 OR substr(path,1,length(?4))=?4)",
            params![to, from, workspace_id, source_prefix],
        )
        .map_err(|e| e.to_string())?;
    transaction.commit().map_err(|e| e.to_string())?;
    if mode == SessionMode::Managed {
        crate::identity_manifest::recover_move(root, workspace_id, cache)?;
    }
    Ok(())
}

/// Move a single file under the session lock. Both mounts share this index.
/// A cross-volume copy must succeed and still match the source before recycling.
#[cfg(desktop)]
pub(crate) fn move_between_mounts(
    source: &crate::Session,
    destination: &crate::Session,
    from: &str,
    to: &str,
    cache: &Path,
) -> Result<(), String> {
    if source.mode != SessionMode::Mount
        || destination.mode != SessionMode::Mount
        || source.id == destination.id
    {
        return Err("仅支持在两个本地挂载目录之间移动文件".into());
    }
    let src = resolve(&source.root, from, true)?;
    if !src.is_file() {
        return Err("跨目录移动仅支持普通文件".into());
    }
    let dst = super::ensure_user_file_parent(&destination.root, to)?;
    if dst.exists() {
        return Err(NativeError::AlreadyExists("目标名称已经存在").into());
    }
    let mut db = database(cache)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let id: String = tx
        .query_row(
            "SELECT id FROM files WHERE workspace_id=?1 AND path=?2 AND deleted=0",
            params![source.id, from],
            |r| r.get(0),
        )
        .map_err(|_| "源文件身份已变化，请刷新后重试")?;
    tx.execute(
        "DELETE FROM files WHERE workspace_id=?1 AND path=?2",
        params![destination.id, to],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE files SET workspace_id=?3,path=?4 WHERE workspace_id=?1 AND path=?2",
        params![source.id, from, destination.id, to],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM reference_ids WHERE workspace_id=?1 AND id=?2",
        params![source.id, id],
    )
    .map_err(|e| e.to_string())?;
    super::claim_reference_id(&tx, &destination.id, &id)?;
    if let Err(error) = rename_noclobber(&src, &dst) {
        // Match the previous text-document copy/recycle behavior across volumes.
        // Never retry a failed rename by replacing a destination.
        if error.kind() != std::io::ErrorKind::CrossesDevices {
            return Err(error.to_string());
        }
        let snapshot = if super::is_editable_code_path(&src) {
            read_code(&src)?
        } else {
            read(&src)?
        };
        let code = super::is_editable_code_path(&dst);
        validate_create_input(&dst, &snapshot.content, code)?;
        create_atomic(&dst, snapshot.content.as_bytes())?;
        for path in [&dst, &src] {
            let bytes = read_bounded(path, MAX_DOCUMENT_BYTES as usize)?;
            if hash(&bytes) != snapshot.hash {
                return Err("移动期间文件已变化，两个副本均已保留".into());
            }
        }
        trash::delete(&src).map_err(|e| format!("已复制文件，源文件未能移入回收站：{e}"))?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// Keep deleted identities reserved, including children recycled with a folder.
pub(crate) fn mark_deleted(cache: &Path, workspace: &str, path: &str) -> Result<(), String> {
    database(cache)?.execute(
        "UPDATE files SET deleted=1 WHERE workspace_id=?1 AND (path=?2 OR substr(path,1,length(?2)+1)=?2 || '/')",
        params![workspace, path],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

fn check_copy_tree(source: &Path, count: &mut usize) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink() || (!metadata.is_file() && !metadata.is_dir()) {
        return Err(NativeError::SymlinkEscape("副本包含符号链接或不支持的文件类型").into());
    }
    *count += 1;
    if *count > MAX_WORKSPACE_ENTRIES {
        return Err(format!("副本超过 {MAX_WORKSPACE_ENTRIES} 个文件或文件夹"));
    }
    if metadata.is_dir() {
        for item in fs::read_dir(source).map_err(|e| e.to_string())? {
            check_copy_tree(&item.map_err(|e| e.to_string())?.path(), count)?;
        }
    }
    Ok(())
}

fn copy_tree(source: &Path, destination: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink() {
        return Err(NativeError::SymlinkEscape("复制时遇到符号链接，已停止").into());
    }
    if metadata.is_dir() {
        fs::create_dir(destination).map_err(|e| e.to_string())?;
        for item in fs::read_dir(source).map_err(|e| e.to_string())? {
            let item = item.map_err(|e| e.to_string())?;
            copy_tree(&item.path(), &destination.join(item.file_name()))?;
        }
    } else if metadata.is_file() {
        let mut input = fs::File::open(source).map_err(|e| e.to_string())?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .map_err(|e| e.to_string())?;
        std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
        output.sync_all().map_err(|e| e.to_string())?;
    } else {
        return Err(NativeError::InvalidPath("只能复制普通文件或文件夹").into());
    }
    Ok(())
}

pub fn duplicate_entry(root: &Path, from: &str) -> Result<String, String> {
    let source = resolve(root, from, true)?;
    let metadata = fs::symlink_metadata(&source).map_err(|e| e.to_string())?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err(NativeError::InvalidPath("只能复制普通文件或文件夹").into());
    }
    let mut count = 0;
    check_copy_tree(&source, &mut count)?;
    let name = source
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("文件名包含无法复制的字符")?;
    let (stem, extension) = if metadata.is_file() && is_structured_doc(&source) {
        name.split_at(name.len() - ".table.json".len())
    } else if metadata.is_file() {
        match name.rfind('.') {
            Some(dot) if dot > 0 => (&name[..dot], &name[dot..]),
            _ => (name, ""),
        }
    } else {
        (name, "")
    };
    let parent = from.rsplit_once('/').map(|(parent, _)| parent);
    for number in 1..=10_000 {
        let suffix = if number == 1 {
            " 副本".to_string()
        } else {
            format!(" 副本 {number}")
        };
        let candidate = format!("{stem}{suffix}{extension}");
        let relative = match parent {
            Some(parent) => format!("{parent}/{candidate}"),
            None => candidate,
        };
        let destination = resolve(root, &relative, false)?;
        if destination.exists() {
            continue;
        }
        let parent_dir = destination.parent().ok_or("目标父目录无效")?;
        let staging = tempfile::Builder::new()
            .prefix(".tano-copy-")
            .tempdir_in(parent_dir)
            .map_err(|error| format!("创建副本临时目录失败：{error}"))?;
        let staged_target = staging.path().join("entry");
        copy_tree(&source, &staged_target)
            .map_err(|error| format!("创建副本失败（已自动清理临时内容）：{error}"))?;
        rename_noclobber(&staged_target, &destination)
            .map_err(|error| format!("提交副本失败（已自动清理临时内容）：{error}"))?;
        return Ok(relative);
    }
    Err("副本名称已用尽".into())
}
