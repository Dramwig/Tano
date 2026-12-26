use crate::error::{NativeError, NativeResult};
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

pub const MAX_DOCUMENT_PARENT_DEPTH: usize = 16;

pub(crate) fn ignored_workspace_name(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target" | "dist")
}

/// Existing components must be plain filesystem entries inside the selected root.
pub fn resolve(root: &Path, relative: &str, must_exist: bool) -> Result<PathBuf, String> {
    resolve_path(root, relative, must_exist, false).map_err(String::from)
}

fn is_valid_workspace_module_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 80 {
        return false;
    }
    id.split('.').all(|segment| {
        let mut bytes = segment.bytes();
        let Some(first) = bytes.next() else {
            return false;
        };
        first.is_ascii_lowercase()
            && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

fn is_sha256_hex(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_workspace_module_data_path(relative: &str) -> bool {
    let Some(rest) = relative.strip_prefix("modules/") else {
        return false;
    };
    if rest == "policy.tano.json" {
        return true;
    }
    let parts: Vec<&str> = rest.split('/').collect();
    match parts.as_slice() {
        [module_id, "package.json"] => is_valid_workspace_module_id(module_id),
        [module_id, "assets", digest] => {
            is_valid_workspace_module_id(module_id) && is_sha256_hex(digest)
        }
        _ => false,
    }
}

fn is_workspace_module_data_directory(path: &str) -> bool {
    if path == "modules" {
        return true;
    }
    let Some(rest) = path.strip_prefix("modules/") else {
        return false;
    };
    let parts: Vec<&str> = rest.split('/').collect();
    match parts.as_slice() {
        [module_id] => is_valid_workspace_module_id(module_id),
        [module_id, "assets"] => is_valid_workspace_module_id(module_id),
        _ => false,
    }
}

// Keep native classification aligned with the shared vectors. The published
// protocol dependency recognizes a smaller set of portable data paths.
pub fn is_workspace_data_path(path: &str) -> bool {
    let Some(relative) = path.strip_prefix(".tano/") else {
        return false;
    };
    matches!(
        relative,
        "capabilities.json"
            | "folders.tano.json"
            | "settings.tano.json"
            | "plugins.tano.json"
            | "relations.tano-relations.json"
            | "rules/assistant.md"
            | "rules/recommended-modules.json"
    ) || is_workspace_module_data_path(relative)
        || (relative.starts_with("objects/") && relative.ends_with(".tano.json"))
        || (relative.starts_with("conflicts/") && relative.ends_with(".json"))
        || relative.strip_prefix("templates/").is_some_and(|name| {
            name.strip_suffix(".md")
                .is_some_and(tano_protocol::is_short_id)
        })
        || relative.strip_prefix("views/").is_some_and(|name| {
            name.strip_suffix(".tano.json").is_some_and(|id| {
                !id.is_empty()
                    && id.len() <= 64
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            })
        })
        || [
            "annotations/",
            "discussions/",
            "document-layout/",
            "suggestions/",
            "tables/",
            "files/",
        ]
        .iter()
        .any(|prefix| {
            relative.strip_prefix(prefix).is_some_and(|name| {
                name.strip_suffix(".tano.json")
                    .is_some_and(tano_protocol::is_short_id)
            })
        })
}

pub fn is_workspace_data_directory(relative: &str) -> bool {
    if relative == ".tano" {
        return true;
    }
    let Some(path) = relative.strip_prefix(".tano/") else {
        return false;
    };
    matches!(
        path,
        "objects"
            | "conflicts"
            | "annotations"
            | "discussions"
            | "document-layout"
            | "suggestions"
            | "tables"
            | "rules"
            | "templates"
            | "views"
            | "files"
    ) || is_workspace_module_data_directory(path)
        || path.starts_with("objects/")
        || path.starts_with("conflicts/")
}

pub(crate) fn create_data_directory(root: &Path, relative: &str) -> Result<(), String> {
    if !is_workspace_data_directory(relative) {
        return Err("空间数据目录无效".into());
    }
    let target = resolve_path(root, relative, false, true).map_err(String::from)?;
    fs::create_dir(target).map_err(|e| e.to_string())
}

pub fn resolve_storage(root: &Path, relative: &str, must_exist: bool) -> Result<PathBuf, String> {
    resolve_path(root, relative, must_exist, is_workspace_data_path(relative)).map_err(String::from)
}

pub(crate) fn validate_relative_path(relative: &str, workspace_data: bool) -> Result<(), String> {
    validate_relative_path_inner(relative, workspace_data).map_err(String::from)
}

fn validate_relative_path_inner(relative: &str, workspace_data: bool) -> NativeResult<()> {
    if relative.is_empty()
        || relative.len() > 900
        || relative.contains('\\')
        || relative.contains(':')
    {
        return Err(NativeError::InvalidPath("无效的工作空间相对路径"));
    }
    // Check raw components too: Path::components normalizes embedded `.` segments.
    if relative
        .split('/')
        .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(NativeError::SymlinkEscape("路径不能离开工作空间"));
    }
    for (index, component) in Path::new(relative).components().enumerate() {
        let Component::Normal(name) = component else {
            return Err(NativeError::SymlinkEscape("路径不能离开工作空间"));
        };
        let name_string = name.to_string_lossy();
        if (name_string.starts_with('.')
            && !(workspace_data && index == 0 && name_string == ".tano"))
            || name_string.ends_with('.')
            || name_string.ends_with(' ')
            || name_string
                .chars()
                .any(|c| c.is_control() || "<>\"|?*".contains(c))
        {
            return Err(NativeError::InvalidPath("不支持隐藏路径或保留字符"));
        }
    }
    Ok(())
}

fn resolve_path(
    root: &Path,
    relative: &str,
    must_exist: bool,
    workspace_data: bool,
) -> NativeResult<PathBuf> {
    validate_relative_path_inner(relative, workspace_data)?;
    let mut current = root.to_path_buf();
    for component in Path::new(relative).components() {
        current.push(component.as_os_str());
        if let Ok(metadata) = fs::symlink_metadata(&current) {
            if super::is_link(&metadata) {
                return Err(NativeError::SymlinkEscape("为保护工作空间，不跟随符号链接"));
            }
            let canonical = fs::canonicalize(&current)?;
            if !canonical.starts_with(root) {
                return Err(NativeError::SymlinkEscape("路径不能离开工作空间"));
            }
        }
    }
    if must_exist && !current.exists() {
        return Err(NativeError::NotFound("文件已不存在"));
    }
    let parent = current
        .parent()
        .ok_or(NativeError::InvalidPath("无效路径"))?;
    if !parent.is_dir() {
        return Err(NativeError::NotFound("目标文件夹不存在"));
    }
    Ok(current)
}

/// Validate the whole destination before creating any parents. Hidden access is
/// granted only to the portable data allowlist, never config.json or other dotfiles.
pub fn ensure_file_parent(root: &Path, relative: &str) -> Result<PathBuf, String> {
    ensure_file_parent_inner(root, relative).map_err(String::from)
}

/// Create missing non-hidden parent directories for a user document create request.
/// Rejects `.tano/`, hidden segments, symlinks, workspace escapes, and excessive depth
/// before creating any directory on disk.
pub fn ensure_user_file_parent(root: &Path, relative: &str) -> Result<PathBuf, String> {
    ensure_user_file_parent_inner(root, relative).map_err(String::from)
}

fn ensure_user_file_parent_inner(root: &Path, relative: &str) -> NativeResult<PathBuf> {
    if relative == ".tano" || relative.starts_with(".tano/") {
        return Err(NativeError::InvalidPath(
            "不能在 .tano 内部目录下自动创建文件夹",
        ));
    }
    validate_relative_path_inner(relative, false)?;
    let parts: Vec<_> = relative.split('/').collect();
    if parts.len().saturating_sub(1) > MAX_DOCUMENT_PARENT_DEPTH {
        return Err(NativeError::InvalidPath(
            "目标目录层级超过上限（最多 16 级）",
        ));
    }
    // Pre-flight check all existing path components before creating any directory.
    let mut probe = root.to_path_buf();
    for (idx, part) in parts.iter().enumerate() {
        probe.push(part);
        if let Ok(metadata) = fs::symlink_metadata(&probe) {
            if super::is_link(&metadata) {
                return Err(NativeError::SymlinkEscape("为保护工作空间，不跟随符号链接"));
            }
            let canonical = fs::canonicalize(&probe)?;
            if !canonical.starts_with(root) {
                return Err(NativeError::SymlinkEscape("路径不能离开工作空间"));
            }
            if idx + 1 < parts.len() && !metadata.is_dir() {
                return Err(NativeError::InvalidPath("目标父路径不是文件夹"));
            }
        } else {
            break;
        }
    }
    for count in 1..parts.len() {
        let parent = resolve_path(root, &parts[..count].join("/"), false, false)?;
        if !parent.exists() {
            match fs::create_dir(&parent) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(NativeError::Io(error)),
            }
        }
        // Recheck a concurrently created directory, including its symlink status.
        let parent = resolve_path(root, &parts[..count].join("/"), true, false)?;
        if !parent.is_dir() {
            return Err(NativeError::InvalidPath("目标父路径不是文件夹"));
        }
    }
    resolve_path(root, relative, false, false)
}

fn ensure_file_parent_inner(root: &Path, relative: &str) -> NativeResult<PathBuf> {
    let workspace_data = is_workspace_data_path(relative);
    let parts: Vec<_> = relative.split('/').collect();
    validate_relative_path_inner(relative, workspace_data)?;
    for count in 1..parts.len() {
        let parent = resolve_path(root, &parts[..count].join("/"), false, workspace_data)?;
        if !parent.exists() {
            match fs::create_dir(&parent) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(NativeError::Io(error)),
            }
        }
        // Recheck a concurrently created directory, including its symlink status.
        let parent = resolve_path(root, &parts[..count].join("/"), true, workspace_data)?;
        if !parent.is_dir() {
            return Err(NativeError::InvalidPath("目标父路径不是文件夹"));
        }
    }
    resolve_path(root, relative, false, workspace_data)
}
