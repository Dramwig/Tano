// SPDX-License-Identifier: Apache-2.0
//! Device profiles. Only the conditional replacement of current commits a revision.
//! A staged revision is never loaded by scanning directories. Mirrors are derived
//! from committed data and never treated as approval records.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
};
use tauri::{Emitter, Webview};

const LIMIT: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Operation {
    Head,
    Read {
        hash: String,
    },
    Stage {
        hash: String,
        text: String,
    },
    Publish {
        #[serde(rename = "baseHash")]
        base_hash: Option<String>,
        hash: String,
    },
    PreserveConflict {
        hash: String,
    },
    Conflicts,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    version: u8,
    distro_id: String,
    suites: Vec<String>,
    modules: BTreeMap<String, bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    home: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    id: String,
    name: String,
    selection: Selection,
    #[serde(skip_serializing_if = "Option::is_none")]
    upgrade_snapshot: Option<BTreeMap<String, bool>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    version: u8,
    distro_id: String,
    revision: u64,
    previous_hash: Option<String>,
    current_id: String,
    profiles: Vec<Profile>,
}

fn valid_id(s: &str) -> bool {
    s.len() <= 192
        && s.split('.').all(|part| {
            part.starts_with(|c: char| c.is_ascii_lowercase())
                && part
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        })
}
fn safe_directory_id(s: &str) -> bool {
    let base = s.split('.').next().unwrap_or_default();
    valid_id(s)
        && !matches!(base, "current" | "nul" | "con" | "aux" | "prn")
        && !(base.len() == 4
            && (base.starts_with("com") || base.starts_with("lpt"))
            && base.as_bytes()[3].is_ascii_digit())
}
fn valid_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn digest(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}
fn decode(text: &str, distro: &str) -> Result<Document, String> {
    if text.len() > LIMIT {
        return Err("档案超过 2 MiB".into());
    }
    let doc: Document = serde_json::from_str(text).map_err(|_| "档案数据格式无效")?;
    if doc.version != 1
        || doc.distro_id != distro
        || !(1..=9_007_199_254_740_991).contains(&doc.revision)
        || match doc.previous_hash.as_deref() {
            None => doc.revision != 1,
            Some(hash) => doc.revision == 1 || !valid_hash(hash),
        }
    {
        return Err("无效的档案版本".into());
    }
    let mut ids = BTreeSet::new();
    for p in &doc.profiles {
        let s = &p.selection;
        if !safe_directory_id(&p.id)
            || !ids.insert(&p.id)
            || p.name.trim().is_empty()
            || s.version != 1
            || s.distro_id != distro
            || s.suites.iter().collect::<BTreeSet<_>>().len() != s.suites.len()
            || s.suites
                .iter()
                .chain(s.modules.keys())
                .chain(p.upgrade_snapshot.iter().flat_map(|m| m.keys()))
                .any(|id| !valid_id(id))
            || s.home.as_deref().is_some_and(|home| {
                let route = home.strip_prefix("view:").unwrap_or(home);
                !route.starts_with(|c: char| c.is_ascii_lowercase())
                    || route.bytes().any(|c| {
                        !c.is_ascii_lowercase() && !c.is_ascii_digit() && !matches!(c, b'-' | b'.')
                    })
            })
        {
            return Err("档案选择或目录标识无效".into());
        }
    }
    if !ids.contains(&doc.current_id) {
        return Err("当前档案不存在".into());
    }
    Ok(doc)
}

fn io_error(e: io::Error) -> String {
    format!("档案存储错误：{}", e.kind())
}
fn check(path: &Path, directory: bool) -> Result<bool, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(io_error(e)),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("档案路径不能使用重解析点".into());
        }
    }
    if meta.is_symlink()
        || if directory {
            !meta.is_dir()
        } else {
            !meta.is_file() || meta.len() > LIMIT as u64
        }
    {
        return Err("档案路径类型或大小无效".into());
    }
    Ok(true)
}
fn directory(root: &Path, name: &str) -> Result<PathBuf, String> {
    let path = root.join(name);
    if !check(&path, true)? {
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(io_error(e)),
        }
        if !check(&path, true)? {
            return Err("档案目录已改变".into());
        }
    }
    Ok(path)
}
fn read(path: &Path) -> Result<Option<String>, String> {
    if !check(path, false)? {
        return Ok(None);
    }
    fs::read_to_string(path).map(Some).map_err(io_error)
}
fn replace(path: &Path, text: &str, base: Option<&str>) -> Result<(), String> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(io_error)?;
    tmp.write_all(text.as_bytes()).map_err(io_error)?;
    tmp.as_file().sync_all().map_err(io_error)?;
    if read(path)?.as_deref() != base {
        return Err("档案已被其他程序修改".into());
    }
    #[cfg(test)]
    tests::restart::checkpoint(path, false);
    if base.is_some() {
        tmp.persist(path)
    } else {
        tmp.persist_noclobber(path)
    }
    .map_err(|e| io_error(e.error))?;
    #[cfg(test)]
    tests::restart::checkpoint(path, true);
    #[cfg(unix)]
    if let Ok(dir) = File::open(path.parent().unwrap()) {
        let _ = dir.sync_all();
    }
    Ok(())
}

struct Store<'a> {
    _lock: File,
    root: PathBuf,
    distro: &'a str,
}
impl<'a> Store<'a> {
    fn open(data: &Path, distro: &'a str) -> Result<Self, String> {
        if !safe_directory_id(distro) {
            return Err("发行版标识无效".into());
        }
        let data = if distro == "tano.document-workbench" {
            data.to_owned()
        } else {
            directory(&directory(data, "distributions")?, distro)?
        };
        let root = directory(&data, "profiles")?;
        let lock = root.join(".lock");
        check(&lock, false)?;
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock)
            .map_err(io_error)?;
        file.lock().map_err(io_error)?;
        Ok(Self {
            _lock: file,
            root,
            distro,
        })
    }

    fn head(&self) -> Result<Option<String>, String> {
        let head = read(&self.root.join("current"))?;
        if head.as_deref().is_some_and(|h| !valid_hash(h)) {
            return Err("档案指针损坏".into());
        }
        Ok(head)
    }
    fn revision_path(&self, hash: &str) -> Result<PathBuf, String> {
        if !valid_hash(hash) {
            return Err("档案摘要无效".into());
        }
        Ok(directory(&self.root, ".revisions")?.join(format!("{hash}.json")))
    }
    fn revision(&self, hash: &str) -> Result<Option<String>, String> {
        let text = read(&self.revision_path(hash)?)?;
        if text.as_ref().is_some_and(|t| digest(t) != hash) {
            return Err("档案内容与摘要不一致".into());
        }
        Ok(text)
    }
    fn document(&self, hash: &str) -> Result<Document, String> {
        decode(&self.revision(hash)?.ok_or("缺少档案版本")?, self.distro)
    }
    fn stage(&self, hash: &str, text: &str) -> Result<(), String> {
        if text.len() > LIMIT || digest(text) != hash {
            return Err("档案内容与摘要不一致".into());
        }
        decode(text, self.distro)?;
        if let Some(old) = self.revision(hash)? {
            if old != text {
                return Err("不可变档案冲突".into());
            }
            return Ok(());
        }
        replace(&self.revision_path(hash)?, text, None)
    }
    fn conflict(&self, hash: &str) -> Result<(), String> {
        self.document(hash)?;
        let path = directory(&self.root, ".conflicts")?.join(hash);
        if read(&path)?.is_none() {
            replace(&path, hash, None)?
        }
        Ok(())
    }
    fn preflight_mirrors(&self, target: &mut Document) -> Result<(), String> {
        if let Some(base) = &target.previous_hash {
            let current = self.document(base)?;
            self.mirrors(&current, false)?;
            // Existing mirrors may legitimately lag behind the current head.
            // Publish repairs those before validating the next revision.
            target
                .profiles
                .retain(|p| !current.profiles.iter().any(|old| old.id == p.id));
        }
        // New and reintroduced profiles can already have externally edited files.
        self.mirrors(target, false)
    }
    fn mirrors(&self, doc: &Document, write: bool) -> Result<(), String> {
        for profile in &doc.profiles {
            let path = directory(&self.root, &profile.id)?.join("composition.json");
            let text = serde_json::to_string(profile).map_err(|_| "档案编码失败")?;
            let old = read(&path)?;
            if old.as_deref() == Some(&text) {
                continue;
            }
            if let Some(existing) = &old {
                // An interrupted publication may leave a mirror one generation
                // behind. Accept only a committed ancestor's exact bytes.
                let mut ancestor = doc.previous_hash.clone();
                let mut expected_revision = doc.revision;
                let mut known = false;
                while let Some(hash) = ancestor {
                    let previous = self.document(&hash)?;
                    if previous.revision + 1 != expected_revision {
                        return Err("档案历史损坏".into());
                    }
                    if let Some(p) = previous.profiles.iter().find(|p| p.id == profile.id) {
                        known = serde_json::to_string(p).ok().as_ref() == Some(existing);
                        break;
                    }
                    expected_revision = previous.revision;
                    ancestor = previous.previous_hash;
                }
                if !known {
                    return Err("档案镜像存在外部修改，已保留双方内容".into());
                }
            }
            if write {
                replace(&path, &text, old.as_deref())?
            }
        }
        Ok(())
    }
    fn publish(&self, base: Option<&str>, hash: &str) -> Result<bool, String> {
        let doc = self.document(hash)?;
        if doc.previous_hash.as_deref() != base {
            return Err("档案预览与基准不匹配".into());
        }
        if self.head()?.as_deref() != base {
            return Ok(false);
        }
        if let Some(base) = base {
            let old = self.document(base)?;
            if old.revision + 1 != doc.revision {
                return Err("档案版本顺序无效".into());
            }
            // Repair a prior interrupted mirror write only if its bytes are known.
            if let Err(e) = self.mirrors(&old, true) {
                self.conflict(hash)?;
                return Err(e);
            }
        }
        if let Err(e) = self.mirrors(&doc, false) {
            self.conflict(hash)?;
            return Err(e);
        }
        replace(&self.root.join("current"), hash, base)?;
        // The CAS above is the only commit point. After it succeeds the caller
        // must never undo runtime state just because a derived mirror failed.
        if self.mirrors(&doc, true).is_err() {
            eprintln!("档案已提交，镜像待下次读取时修复")
        }
        Ok(true)
    }
    fn run(&self, operation: Operation) -> Result<Value, String> {
        Ok(match operation {
            Operation::Head => {
                let head = self.head()?;
                if let Some(hash) = &head {
                    let doc = self.document(hash)?;
                    if self.mirrors(&doc, true).is_err() {
                        eprintln!("档案镜像需要人工检查，保留当前版本和外部变更")
                    }
                }
                json!(head)
            }
            Operation::Read { hash } => json!(self.revision(&hash)?),
            Operation::Stage { hash, text } => {
                self.stage(&hash, &text)?;
                // Reject known mirror conflicts before the caller unloads any
                // modules. Publish still checks again for edits during activation.
                let mut target = self.document(&hash)?;
                if target.previous_hash == self.head()? {
                    if let Err(error) = self.preflight_mirrors(&mut target) {
                        self.conflict(&hash)?;
                        return Err(error);
                    }
                }
                Value::Null
            }
            Operation::Publish { base_hash, hash } => {
                json!(self.publish(base_hash.as_deref(), &hash)?)
            }
            Operation::PreserveConflict { hash } => {
                self.conflict(&hash)?;
                Value::Null
            }
            Operation::Conflicts => {
                let mut hashes = Vec::new();
                for item in fs::read_dir(directory(&self.root, ".conflicts")?).map_err(io_error)? {
                    let entry = item.map_err(io_error)?;
                    let hash = entry.file_name().to_string_lossy().into_owned();
                    if valid_hash(&hash) && read(&entry.path())?.as_deref() == Some(&hash) {
                        hashes.push(hash)
                    }
                }
                hashes.sort();
                json!(hashes)
            }
        })
    }
}

impl Document {
    fn enabled(&self, id: &str, suites: &[&str]) -> bool {
        let Some(profile) = self.profiles.iter().find(|p| p.id == self.current_id) else {
            return false;
        };
        profile
            .selection
            .modules
            .get(id)
            .copied()
            .or_else(|| profile.upgrade_snapshot.as_ref()?.get(id).copied())
            .unwrap_or_else(|| {
                // Host-declared base modules have no suite membership. Explicit
                // choices and upgrade snapshots above still take precedence.
                suites.is_empty()
                    || profile
                        .selection
                        .suites
                        .iter()
                        .any(|s| suites.contains(&s.as_str()))
            })
    }
}

pub(crate) fn selection(
    app: &tauri::AppHandle,
    p: crate::activation::FactoryActivation,
) -> Result<(Option<String>, bool), String> {
    let store = Store::open(&crate::app_data(app)?, p.distro_id)?;
    let head = store.head()?;
    // A host without a committed profile uses its immutable factory policy.
    let enabled = match &head {
        None => p.legacy_enabled,
        Some(hash) => store.document(hash)?.enabled(p.binding.module_id, p.suites),
    };
    Ok((head, enabled))
}

fn permitted(window: &str, operation: &Operation) -> bool {
    window == "main"
        || (window.starts_with("file-")
            && matches!(
                operation,
                Operation::Head | Operation::Read { .. } | Operation::Conflicts
            ))
}

#[tauri::command]
pub(crate) async fn host_profile_store(
    app: tauri::AppHandle,
    webview: Webview,
    distro_id: String,
    operation: Operation,
) -> Result<Value, String> {
    if !permitted(webview.label(), &operation) {
        return Err("此窗口不可访问设备档案".into());
    }
    let data = crate::app_data(&app)?;
    let publish = matches!(operation, Operation::Publish { .. });
    let namespace = distro_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        Store::open(&data, &namespace)?.run(operation)
    })
    .await
    .map_err(|_| "档案任务中断")??;
    if publish && result == true {
        use tauri::Manager;
        if let Some(state) = app.try_state::<crate::activation::NativeActivations>() {
            state.profile_changed(&app, &distro_id);
        }
        let _ = app.emit("tano:profile-changed", &distro_id);
    }
    Ok(result)
}

#[cfg(test)]
mod tests;
