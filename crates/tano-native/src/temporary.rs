// SPDX-License-Identifier: Apache-2.0
use std::{io::Write, path::Path};

pub fn temporary(path: &Path, content: &[u8]) -> Result<tempfile::NamedTempFile, String> {
    let mut file = tempfile::Builder::new()
        .prefix(".tano-")
        .tempfile_in(path.parent().ok_or("无效路径")?)
        .map_err(|e| e.to_string())?;
    file.write_all(content).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    Ok(file)
}
