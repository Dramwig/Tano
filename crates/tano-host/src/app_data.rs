// SPDX-License-Identifier: Apache-2.0
use std::path::PathBuf;
use tauri::Manager;

/// Returns (and creates if missing) the host's application data directory.
pub fn app_data(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    Ok(directory)
}
