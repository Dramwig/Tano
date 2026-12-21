// SPDX-License-Identifier: Apache-2.0
//! A single cooperating local client, not a generic path editor. No secret,
//! environment lookup or other clients' login files are involved.
use super::routing::id_ok;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClientFile {
    version: u8,
    port: u16,
    alias: String,
}
impl ClientFile {
    fn check(&self) -> Result<(), String> {
        if self.version != 1 || self.port < 1024 || !id_ok(&self.alias) {
            return Err("客户端配置无效".into());
        }
        Ok(())
    }
}
pub(super) fn directory(app: &Path) -> Result<PathBuf, String> {
    let dir = app.join("model-gateway");
    fs::create_dir_all(&dir).map_err(|_| "无法创建网关应用数据目录")?;
    if dir
        .symlink_metadata()
        .map_err(|_| "无法验证目录")?
        .file_type()
        .is_symlink()
        || dir.canonicalize().map_err(|_| "目录不可用")?.parent()
            != Some(app.canonicalize().map_err(|_| "目录不可用")?.as_path())
    {
        return Err("禁止网关目录重定向".into());
    }
    Ok(dir)
}

fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match path.symlink_metadata() {
        Ok(m) if m.is_file() && m.len() <= 2048 => {
            Ok(Some(fs::read(path).map_err(|_| "读取配置失败")?))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err("不支持该客户端文件或链接".into()),
    }
}

type Undo = (Option<String>, Option<String>);
const EXTERNAL: &str = "用户已修改客户端，保留当前内容及原始备份";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Transition {
    undo: Undo,
    prior: Option<Undo>,
    preserved: String,
    staged: Option<String>,
}

// A single bounded predecessor suffices. Never look up older records merely
// because an external editor restored bytes matching an earlier version.
fn resolve(dir: &Path, raw: &[u8], current: Option<String>) -> Result<Undo, String> {
    if let Ok(legacy) = serde_json::from_slice::<Undo>(raw) {
        return if legacy.0 == current {
            Ok(legacy)
        } else {
            Err(EXTERNAL.into())
        };
    }
    let step: Transition = serde_json::from_slice(raw).map_err(|_| "备份记录无效")?;
    let id = uuid::Uuid::parse_str(&step.preserved).map_err(|_| "备份记录无效")?;
    let retained = read(&dir.join(format!("{id}.previous")))?;
    let moved = retained.is_some();
    let staged = match &step.staged {
        Some(name)
            if name.starts_with(".tmp")
                && name.len() <= 64
                && name[4..].bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            read(&dir.join(name))?.is_some_and(|v| Some(digest(&v)) == step.undo.0)
        }
        None => false,
        _ => return Err("备份记录无效".into()),
    };
    // An intact stage distinguishes the rename gap from a user deleting
    // client.json after a successful installation.
    if !moved && current == step.undo.1 && (step.undo.0.is_none() || staged) {
        return step
            .prior
            .filter(|p| p.0 == current)
            .ok_or_else(|| "没有可恢复的客户端备份".into());
    }
    if current == step.undo.0 && !staged {
        if step.undo.1.is_some() && (!moved || retained.as_deref().map(digest) != step.undo.1) {
            return Err(EXTERNAL.into());
        }
        return Ok(step.undo);
    }
    if moved && staged && current.is_none() && retained.as_deref().map(digest) == step.undo.1 {
        return Ok((None, step.undo.1));
    }
    Err(EXTERNAL.into())
}

pub(super) struct Change {
    pub path: PathBuf,
    before: Option<Vec<u8>>,
    after: Option<Vec<u8>>,
    head: Option<Vec<u8>>,
    restoring: bool,
}
impl Change {
    pub fn prepare(dir: &Path, proposed: Option<(u16, String)>) -> Result<Self, String> {
        let path = dir.join("client.json");
        let before = read(&path)?;
        let head = read(&dir.join("restore.json")).map_err(|_| "恢复记录不可读，未替换客户端")?;
        let restoring = proposed.is_none();
        let after = if let Some((port, alias)) = proposed {
            let candidate = ClientFile {
                version: 1,
                port,
                alias,
            };
            candidate.check()?;
            if let Some(bytes) = &before {
                serde_json::from_slice::<ClientFile>(bytes)
                    .map_err(|_| "现有文件不属于此客户端，已保留")?
                    .check()?;
            }
            Some(serde_json::to_vec_pretty(&candidate).map_err(|_| "无效配置")?)
        } else {
            let record = head.as_deref().ok_or("没有可恢复的客户端备份")?;
            let (_, original) = resolve(dir, record, before.as_deref().map(digest))?;
            match original {
                None => None,
                Some(hash) => {
                    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
                        return Err("备份无效".into());
                    }
                    let bytes = read(&dir.join(format!("{hash}.backup")))?.ok_or("备份缺失")?;
                    if digest(&bytes) != hash {
                        return Err("备份已变化".into());
                    }
                    serde_json::from_slice::<ClientFile>(&bytes)
                        .map_err(|_| "备份格式无效")?
                        .check()?;
                    Some(bytes)
                }
            }
        };
        Ok(Self {
            path,
            before,
            after,
            head,
            restoring,
        })
    }
    pub fn describe(&self) -> String {
        let display = |bytes: &Option<Vec<u8>>| {
            bytes
                .as_ref()
                .map(|b| String::from_utf8_lossy(b).into_owned())
                .unwrap_or_else(|| "文件不存在".into())
        };
        format!(
            "修改同页示例客户端？不会写入密钥。\n{}\n修改前\n{}\n修改后\n{}",
            self.path.display(),
            display(&self.before),
            display(&self.after)
        )
    }
    pub fn commit(self) -> Result<String, String> {
        const CONFLICT: &str = "客户端已被修改，保留双方版本，请检查应用数据目录";
        let dir = self.path.parent().unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("client.lock"))
            .map_err(|_| "客户端配置不可写")?;
        lock.try_lock().map_err(|_| "客户端正在配置")?;
        if self.before != read(&self.path)? || self.head != read(&dir.join("restore.json"))? {
            return Err(CONFLICT.into());
        }
        if self.restoring {
            // Re-read all dependencies after the user has reviewed the diff.
            let fresh = Self::prepare(dir, None)?;
            if fresh.before != self.before || fresh.head != self.head || fresh.after != self.after {
                return Err(CONFLICT.into());
            }
        }
        if self.before == self.after {
            return Ok(self.path.display().to_string());
        }
        let stage = |data: &[u8]| -> Result<tempfile::NamedTempFile, String> {
            let mut f = tempfile::Builder::new()
                .prefix(".tmp")
                .rand_bytes(16)
                .tempfile_in(dir)
                .map_err(|_| "暂存失败")?;
            f.write_all(data)
                .and_then(|_| f.as_file().sync_all())
                .map_err(|_| "暂存失败")?;
            Ok(f)
        };
        let next = self.after.as_deref().map(stage).transpose()?;
        let hash = self.before.as_deref().map(digest);
        if let (Some(bytes), Some(h)) = (&self.before, &hash) {
            let backup = dir.join(format!("{h}.backup"));
            if !backup.try_exists().map_err(|_| "无法检查备份")? {
                stage(bytes)?
                    .persist_noclobber(&backup)
                    .map_err(|_| "无法备份")?;
            }
            if read(&backup)?.as_ref() != Some(bytes) {
                return Err("备份不匹配".into());
            }
        }
        let expected = self.after.as_deref().map(digest);
        let id = uuid::Uuid::new_v4();
        let prior = self
            .head
            .as_deref()
            .and_then(|raw| resolve(dir, raw, hash.clone()).ok());
        let transition = Transition {
            undo: (expected.clone(), hash),
            prior,
            preserved: id.to_string(),
            staged: next
                .as_ref()
                .map(|f| f.path().file_name().unwrap().to_string_lossy().into_owned()),
        };
        let record = serde_json::to_vec(&transition).map_err(|_| "无法创建恢复记录")?;
        if let Some(expected) = &expected {
            stage(&record)?
                .persist(dir.join(format!("{expected}.restore.json")))
                .map_err(|_| "恢复记录写入失败，未替换客户端。请检查应用数据目录权限后重试")?;
        }
        // Publish the head while the old client and backup are still intact.
        // No fallible receipt writes remain after installing client.json.
        stage(&record)?
            .persist(dir.join("restore.json"))
            .map_err(|_| "恢复记录写入失败，未替换客户端。请检查应用数据目录权限后重试")?;
        #[cfg(test)]
        tests::checkpoint(1);
        let mut previous = None;
        if self.before.is_some() {
            // Retain the original inode even when an editor has it open.
            let preserved = dir.join(format!("{id}.previous"));
            #[cfg(test)]
            tests::late_edit(&self.path);
            if fs::rename(&self.path, &preserved).is_err() {
                // Leave the synced stage as evidence that this transition
                // never installed. Dropping it would invalidate the prior undo.
                if let Some(file) = next {
                    file.keep()
                        .map_err(|_| "客户端被占用，保留旧配置但未能保留暂存文件")?;
                }
                return Err(CONFLICT.into());
            }
            if !matches!(read(&preserved), Ok(bytes) if bytes==self.before) {
                let _ = fs::hard_link(&preserved, &self.path);
                return Err(format!("{CONFLICT}。保留文件 {}", preserved.display()));
            }
            previous = Some(preserved);
            #[cfg(test)]
            tests::checkpoint(2);
        }
        if let Some(f) = next {
            if let Err(err) = f.persist_noclobber(&self.path) {
                let _ = err.file.keep();
                if let Some(previous) = previous {
                    let _ = fs::hard_link(previous, &self.path);
                }
                return Err(CONFLICT.into());
            }
        }
        #[cfg(test)]
        tests::checkpoint(3);
        Ok(self.path.display().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    thread_local! { static STOP:std::cell::Cell<u8>=const{std::cell::Cell::new(0)}; }
    pub(super) fn late_edit(path: &Path) {
        if STOP.get() == 9 {
            STOP.set(0);
            fs::write(path, vec![b'x'; 2049]).unwrap();
        }
    }
    #[cfg(windows)]
    #[test]
    fn locked_client_keeps_prior_undo() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let path = dir.join("client.json");
        let original = br#"{"version":1,"port":16543,"alias":"before"}"#;
        fs::write(&path, original).unwrap();
        Change::prepare(&dir, Some((12345, "one".into())))
            .unwrap()
            .commit()
            .unwrap();
        let first = fs::read(&path).unwrap();
        let lock = fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&path)
            .unwrap();
        let update = Change::prepare(&dir, Some((12345, "two".into()))).unwrap();
        assert!(update.commit().is_err());
        drop(lock);
        assert_eq!(fs::read(&path).unwrap(), first);
        Change::prepare(&dir, None).unwrap().commit().unwrap();
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[test]
    fn compatible_with_existing_two_hash_receipts() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let path = dir.join("client.json");
        let original = br#"{"version":1,"port":16543,"alias":"before"}"#;
        let current = br#"{"version":1,"port":16543,"alias":"current"}"#;
        fs::write(&path, current).unwrap();
        fs::write(dir.join(format!("{}.backup", digest(original))), original).unwrap();
        fs::write(
            dir.join("restore.json"),
            serde_json::to_vec(&(digest(current), digest(original))).unwrap(),
        )
        .unwrap();
        Change::prepare(&dir, None).unwrap().commit().unwrap();
        assert_eq!(fs::read(path).unwrap(), original);
    }

    #[test]
    fn oversized_edit_during_rename_is_preserved_at_original_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let path = dir.join("client.json");
        Change::prepare(&dir, Some((12345, "one".into())))
            .unwrap()
            .commit()
            .unwrap();
        let next = Change::prepare(&dir, Some((12345, "two".into()))).unwrap();
        STOP.set(9);
        assert!(next.commit().unwrap_err().contains(".previous"));
        assert_eq!(fs::read(path).unwrap(), vec![b'x'; 2049]);
    }

    #[test]
    fn edited_backup_invalidates_reviewed_restore() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let path = dir.join("client.json");
        for alias in ["one", "two"] {
            Change::prepare(&dir, Some((12345, alias.into())))
                .unwrap()
                .commit()
                .unwrap();
        }
        let before = fs::read(&path).unwrap();
        let restore = Change::prepare(&dir, None).unwrap();
        let hash = digest(restore.after.as_deref().unwrap());
        fs::write(dir.join(format!("{hash}.backup")), b"edited").unwrap();
        assert!(restore.commit().is_err());
        assert_eq!(fs::read(path).unwrap(), before);
    }

    pub(super) fn checkpoint(step: u8) {
        if STOP.get() == step {
            std::process::exit(86)
        }
    }

    #[test]
    fn interrupted_configuration_is_recoverable() {
        use std::process::Command;
        const KEY: &str = "TANO_TEST_GATEWAY_INTERRUPT";
        if let Ok(step) = std::env::var(KEY) {
            let dir = std::env::current_dir().unwrap();
            assert!(dir.join("isolated.gateway.test").is_file());
            let code = step.parse::<u8>().unwrap();
            STOP.set(code % 10);
            Change::prepare(
                &dir,
                (!(11..=23).contains(&code)).then(|| (12345, "two".into())),
            )
            .unwrap()
            .commit()
            .unwrap();
            panic!("checkpoint missed");
        }
        // Units select the exit checkpoint. Tens select update, deletion
        // with/without an external edit, or mutation of a recovery dependency.
        for step in [1, 2, 3, 11, 12, 13, 21, 32, 42] {
            let tmp = tempfile::tempdir().unwrap();
            let dir = directory(tmp.path()).unwrap();
            fs::write(dir.join("isolated.gateway.test"), []).unwrap();
            let path = dir.join("client.json");
            let original = br#"{"version":1,"port":16543,"alias":"before"}"#;
            if !(11..=23).contains(&step) {
                fs::write(&path, original).unwrap();
            }
            Change::prepare(&dir, Some((12345, "one".into())))
                .unwrap()
                .commit()
                .unwrap();
            let first = fs::read(&path).unwrap();
            let status = Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "model_gateway::client_config::tests::interrupted_configuration_is_recoverable",
                ])
                .current_dir(&dir)
                .env(KEY, step.to_string())
                .status()
                .unwrap();
            assert_eq!(status.code(), Some(86));
            if step == 11 {
                fs::remove_file(&path).unwrap();
                assert!(Change::prepare(&dir, None).is_err());
                continue;
            }
            if step == 21 {
                let undo = Change::prepare(&dir, None).unwrap();
                assert!(undo.after.is_none());
                undo.commit().unwrap();
                assert!(!path.exists());
                continue;
            }
            if step >= 30 {
                let plan = Change::prepare(&dir, None).unwrap();
                let record: Transition =
                    serde_json::from_slice(plan.head.as_deref().unwrap()).unwrap();
                if step == 32 {
                    fs::write(
                        dir.join(format!("{}.previous", record.preserved)),
                        b"external",
                    )
                    .unwrap();
                } else {
                    fs::remove_file(dir.join(record.staged.unwrap())).unwrap();
                }
                assert!(plan.commit().is_err());
                assert!(!path.exists());
                continue;
            }
            assert_eq!(path.exists(), step == 1 || step == 3);
            let recovery = Change::prepare(&dir, None).unwrap();
            assert_eq!(
                recovery.after.as_deref(),
                Some(if step == 1 {
                    original.as_slice()
                } else {
                    first.as_slice()
                })
            );
            recovery.commit().unwrap();
            assert_eq!(
                fs::read(path).unwrap(),
                if step == 1 { original.to_vec() } else { first }
            );
        }
    }

    #[test]
    fn external_reversion_and_deletion_do_not_reopen_old_receipts() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let path = dir.join("client.json");
        let set = |name: &str| {
            Change::prepare(&dir, Some((12345, name.into())))
                .unwrap()
                .commit()
                .unwrap()
        };
        set("one");
        let first = fs::read(&path).unwrap();
        let pending = Change::prepare(&dir, None).unwrap();
        set("two");
        let second = fs::read(&path).unwrap();
        fs::write(&path, &first).unwrap();
        assert!(Change::prepare(&dir, None).is_err());
        assert!(pending.commit().is_err());
        fs::remove_file(&path).unwrap();
        assert!(Change::prepare(&dir, None).is_err());
        fs::write(&path, second).unwrap();
        Change::prepare(&dir, None).unwrap().commit().unwrap();
        assert_eq!(fs::read(path).unwrap(), first);
    }

    #[test]
    fn blocked_restore_head_keeps_original_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let path = dir.join("client.json");
        let original = br#"{"version":1,"port":16543,"alias":"before"}"#;
        fs::write(&path, original).unwrap();
        fs::create_dir(dir.join("restore.json")).unwrap();
        assert!(Change::prepare(&dir, Some((12345, "two".into())))
            .err()
            .unwrap()
            .contains("恢复记录"));
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    #[test]
    fn unusable_restore_index_never_replaces_client_or_loses_previous_restore() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let path = dir.join("client.json");
        Change::prepare(&dir, Some((12345, "one".into())))
            .unwrap()
            .commit()
            .unwrap();
        let before = fs::read(&path).unwrap();
        let next = Change::prepare(&dir, Some((12345, "two".into()))).unwrap();
        let expected = digest(next.after.as_deref().unwrap());
        fs::create_dir(dir.join(format!("{expected}.restore.json"))).unwrap();
        assert!(next.commit().unwrap_err().contains("恢复记录"));
        assert_eq!(fs::read(&path).unwrap(), before);
        Change::prepare(&dir, None).unwrap().commit().unwrap();
        assert!(!path.exists());
    }
    #[test]
    fn conditional_restore_preserves_external_edits() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = directory(tmp.path()).unwrap();
        let original = br#"{"version":1,"port":16543,"alias":"before"}"#;
        let path = dir.join("client.json");
        fs::write(&path, original).unwrap();
        let plan = || Change::prepare(&dir, Some((12345, "coding".into()))).unwrap();
        let stale = plan();
        plan().commit().unwrap();
        assert!(stale.commit().is_err());
        let published = fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&published).contains("key"));
        let restore = Change::prepare(&dir, None).unwrap();
        fs::write(&path, "external edit").unwrap();
        assert!(restore.commit().is_err());
        assert!(Change::prepare(&dir, None)
            .err()
            .unwrap()
            .contains("用户已修改客户端"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "external edit");
        fs::write(&path, published).unwrap();
        Change::prepare(&dir, None).unwrap().commit().unwrap();
        assert_eq!(fs::read(&path).unwrap(), original);
    }
}
