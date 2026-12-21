// SPDX-License-Identifier: Apache-2.0
//! Automated assertions verifying that `native.execution` and all `execution_*`
//! IPC commands are excluded under default Cargo features (stable release builds)
//! and included only when `--features execution` is explicitly enabled.

use tano_native::registered_host_builder;

#[test]
fn register_modules_gates_native_execution_by_cargo_feature() {
    let snapshot = registered_host_builder().snapshot(&[]);

    #[cfg(not(feature = "execution"))]
    {
        assert!(
            !snapshot.modules.iter().any(|m| m == "native.execution"),
            "default features must NOT register native.execution module"
        );
        assert!(
            !snapshot
                .capabilities
                .iter()
                .any(|c| c == "native.execution"),
            "default features must NOT expose native.execution capability"
        );
        assert!(
            !snapshot
                .commands
                .iter()
                .any(|c| c.starts_with("execution_")),
            "default features must NOT register any execution_* IPC commands: {:?}",
            snapshot.commands
        );
    }

    #[cfg(all(desktop, feature = "execution"))]
    {
        assert!(
            snapshot.modules.iter().any(|m| m == "native.execution"),
            "--features execution on desktop must register native.execution module"
        );
        assert!(
            snapshot
                .capabilities
                .iter()
                .any(|c| c == "native.execution"),
            "--features execution on desktop must expose native.execution capability"
        );
        for cmd in [
            "execution_list_backends",
            "execution_submit",
            "execution_status",
            "execution_logs",
            "execution_cancel",
            "execution_read_artifact",
        ] {
            assert!(
                snapshot.commands.iter().any(|c| c == cmd),
                "--features execution on desktop must register {cmd}"
            );
        }
    }
}

#[test]
#[cfg(desktop)]
fn assistant_features_register_independent_native_command_groups() {
    let snapshot = registered_host_builder().snapshot(&[]);
    for (id, linked, commands) in [
        (
            "native.models",
            cfg!(feature = "models"),
            &["models_complete", "models_cancel"][..],
        ),
        (
            "native.models-extensions",
            cfg!(feature = "models-extensions"),
            &[
                "assistant_models",
                "assistant_cc_switch_scan",
                "assistant_quota",
                "assistant_connection_key",
                "assistant_catalog_cancel",
            ][..],
        ),
        (
            "native.agent-harness",
            cfg!(feature = "agent-harness"),
            &[
                "assistant_mcp_servers_list",
                "assistant_cli_models",
                "assistant_request",
                "assistant_pty_spawn",
                "assistant_cancel",
            ][..],
        ),
        (
            "native.live-bridge",
            cfg!(feature = "agent-gateway"),
            &["live_bridge_take", "live_bridge_status"][..],
        ),
    ] {
        assert_eq!(snapshot.modules.iter().any(|m| m == id), linked, "{id}");
        for command in commands {
            assert_eq!(
                snapshot.commands.iter().filter(|c| *c == command).count(),
                usize::from(linked),
                "{command}"
            );
        }
    }
    assert!(!snapshot.modules.iter().any(|m| m == "native.assistant"));
}
