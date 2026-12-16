// SPDX-License-Identifier: Apache-2.0
//! Minimal desktop host example that links ONLY `tano-host` (L1 workbench host)
//! without `tano-native` (L2/L3 storage, git, mail, plans, ssh, assistant).
//!
//! Demonstrates ADR 0003 W5: a third-party or workspace-less Tano workbench
//! desktop shell can boot directly on `tano-host`, while unlinked native
//! commands report structured capability absence (`[tano-host:capability-absent]`)
//! instead of failing at compile time or crashing at runtime.

#[tauri::command]
fn startup_ready(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    window.show().map_err(|error| error.to_string())?;
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let _ = window;
    Ok(())
}

/// Build the configured `tauri::Builder` using only `tano-host`.
pub fn build_minimal_host() -> tauri::Builder<tauri::Wry> {
    tano_host::configure_with_commands(
        tauri::Builder::default(),
        &["startup_ready"],
        tauri::generate_handler![startup_ready],
    )
}

fn main() {
    let _builder = build_minimal_host();
    println!(
        "tano-host-minimal-example configured on tano-host {}",
        env!("CARGO_PKG_VERSION")
    );
}
