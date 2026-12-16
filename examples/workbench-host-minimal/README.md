# Minimal `tano-host` Desktop Host Example (ADR 0003 W5)

> SPDX-License-Identifier: Apache-2.0

This minimal Rust example links **only `tano-host`** (zero dependency on `tano-native`, SQLite, Git, mail, plans, SSH, or assistant modules).

It verifies that a minimal workbench desktop host can configure Tauri with `tano_host::configure_with_commands(...)`, expose `host_capabilities`, and gracefully report unlinked domain commands as `[tano-host:capability-absent]`.

```powershell
cargo check --manifest-path examples/workbench-host-minimal/Cargo.toml
```
