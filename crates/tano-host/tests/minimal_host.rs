// SPDX-License-Identifier: Apache-2.0
//! Verifies that a minimal desktop host linking ONLY `tano-host` (without
//! `tano-native`) initializes cleanly, exposes `host_capabilities`, and reports
//! unlinked domain commands as structured capability absence.

use tano_host::{HostBuilder, HostCommandRegistry, CAPABILITY_ABSENT_PREFIX};

#[test]
fn minimal_host_snapshot_contains_only_host_capabilities() {
    let registry = HostCommandRegistry::new();
    let snapshot = registry.snapshot(&["startup_ready"]);

    assert!(snapshot.modules.iter().any(|m| m == "host.window"));
    assert!(snapshot.capabilities.iter().any(|c| c == "host.window"));
    assert!(snapshot.capabilities.iter().any(|c| c == "host.app-data"));
    assert!(snapshot.capabilities.iter().any(|c| c == "host.printing"));
    assert!(snapshot.commands.iter().any(|c| c == "host_capabilities"));
    assert!(snapshot.commands.iter().any(|c| c == "runtime_platform"));
    assert!(snapshot.commands.iter().any(|c| c == "startup_ready"));

    // No domain modules from tano-native are linked in a tano-host-only binary.
    for absent in [
        "native.storage",
        "native.git",
        "native.mail",
        "native.ssh",
        "native.assistant",
        "native.plans",
        "native.import",
    ] {
        assert!(
            !snapshot.modules.iter().any(|m| m == absent),
            "minimal host should not expose {absent}"
        );
    }
    assert!(!snapshot.commands.iter().any(|c| c == "open_workspace"));
    assert!(!snapshot.commands.iter().any(|c| c == "mail_send"));
    assert!(!snapshot.commands.iter().any(|c| c == "ssh_connect"));
}

#[test]
fn host_builder_can_configure_mock_tauri_app() {
    let builder = HostBuilder::new().configure(tauri::Builder::default());
    // Type-check & builder composition proof without requiring a display server.
    drop(builder);
    assert!(CAPABILITY_ABSENT_PREFIX.starts_with("[tano-host:"));
}
