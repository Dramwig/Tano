// SPDX-License-Identifier: Apache-2.0
#![cfg(not(any(target_os = "android", target_os = "ios")))]

#[test]
fn desktop_host_excludes_execution_unless_dev_execution_feature_is_enabled() {
    let snapshot = tano_lib::desktop_capabilities_snapshot();
    assert!(snapshot.commands.iter().any(|c| c == "startup_ready"));

    #[cfg(not(feature = "dev-execution"))]
    {
        assert!(
            !snapshot.modules.iter().any(|m| m == "native.execution"),
            "stable desktop build must NOT register native.execution"
        );
        assert!(
            !snapshot
                .commands
                .iter()
                .any(|c| c.starts_with("execution_")),
            "stable desktop build must NOT link any execution_* commands: {:?}",
            snapshot.commands
        );
    }

    #[cfg(feature = "dev-execution")]
    {
        assert!(
            snapshot.modules.iter().any(|m| m == "native.execution"),
            "dev-execution desktop build must register native.execution"
        );
        assert!(
            snapshot.commands.iter().any(|c| c == "execution_submit"),
            "dev-execution desktop build must register execution_submit"
        );
    }
}
