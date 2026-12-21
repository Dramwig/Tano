// SPDX-License-Identifier: Apache-2.0
//! Device JSON is not editable workspace content. Keep names and limits local.
use serde::Serialize;
use std::{fs, io::ErrorKind, path::Path};

#[derive(Clone, Copy)]
pub(super) enum DeviceFile {
    Accounts,
    Sync,
}

#[derive(Default, Serialize)]
pub(super) struct State {
    pub content: String,
    pub hash: String,
}

fn plain(path: &Path) -> Result<bool, String> {
    let m = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
        other => other.map_err(|e| e.to_string())?,
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return Err("计划数据不能使用重解析点".into());
        }
    }
    if !m.is_file() || m.len() > 32_000_000 {
        return Err("计划数据文件类型或大小无效".into());
    }
    Ok(true)
}

impl DeviceFile {
    fn name(self) -> &'static str {
        match self {
            Self::Accounts => "planning-connections.json",
            Self::Sync => "planning-sync.json",
        }
    }
    pub fn read(self, data: &Path) -> Result<State, String> {
        let path = data.join(self.name());
        if !plain(&path)? {
            return Ok(State::default());
        }
        let content = fs::read_to_string(path).map_err(|e| e.to_string())?;
        Ok(State {
            hash: crate::storage::hash(content.as_bytes()),
            content,
        })
    }
    pub fn write(self, data: &Path, expected: &str, content: String) -> Result<State, String> {
        if content.len() > 32_000_000 {
            return Err("计划数据过大".into());
        }
        serde_json::from_str::<serde_json::Value>(&content).map_err(|_| "计划数据无效")?;
        let path = data.join(self.name());
        let lock_path = data.join("planning.lock");
        plain(&lock_path)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(lock_path)
            .map_err(|e| e.to_string())?;
        lock.lock().map_err(|e| e.to_string())?;
        let before = self.read(data)?;
        if before.hash != expected {
            return Err("计划数据已变化，请重新载入后重试".into());
        }
        if before.content == content {
            return Ok(before);
        }
        let staged = crate::temporary::temporary(&path, content.as_bytes())?;
        if expected.is_empty() {
            staged.persist_noclobber(&path).map_err(|e| e.to_string())?;
        } else {
            staged
                .as_file()
                .set_permissions(
                    fs::metadata(&path)
                        .map_err(|e| e.to_string())?
                        .permissions(),
                )
                .map_err(|e| e.to_string())?;
            if self.read(data)?.hash != expected {
                return Err("计划数据已变化，请重新载入后重试".into());
            }
            staged.persist(&path).map_err(|e| e.to_string())?;
        }
        Ok(State {
            hash: crate::storage::hash(content.as_bytes()),
            content,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exactly_one_writer_can_publish_against_a_revision() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        for file in [DeviceFile::Accounts, DeviceFile::Sync] {
            let base = file.write(data, "", "{}".into()).unwrap();
            let gate = std::sync::Barrier::new(2);
            let results = std::thread::scope(|s| {
                let tasks = [1, 2].map(|v| {
                    let gate = &gate;
                    let hash = &base.hash;
                    s.spawn(move || {
                        gate.wait();
                        file.write(data, hash, format!(r#"{{"writer":{v}}}"#))
                    })
                });
                tasks.map(|task| task.join().unwrap())
            });
            let saved: Vec<_> = results.into_iter().filter_map(Result::ok).collect();
            assert_eq!(saved.len(), 1);
            assert_eq!(file.read(data).unwrap().content, saved[0].content);
        }
    }
    #[test]
    fn device_json_is_conditional_and_not_a_workspace_document() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        for file in [DeviceFile::Accounts, DeviceFile::Sync] {
            let path = data.join(file.name());
            assert!(file.read(data).unwrap().hash.is_empty());
            assert!(file.write(data, "", "bad".into()).is_err());
            assert!(!path.exists());
            let first = file.write(data, "", "{}".into()).unwrap();
            assert!(crate::storage::read(&path).is_err());
            assert_eq!(first.hash, file.read(data).unwrap().hash);
            let next = file
                .write(data, &first.hash, r#"{"version":1}"#.into())
                .unwrap();
            assert_ne!(next.hash, first.hash);
            assert!(file.write(data, &first.hash, "{}".into()).is_err());
            fs::write(&path, "external").unwrap();
            assert!(file.write(data, &next.hash, "{}".into()).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), "external");
            fs::remove_file(&path).unwrap();
            assert!(file.write(data, &next.hash, "{}".into()).is_err());
            assert!(!path.exists());
        }
    }
}
