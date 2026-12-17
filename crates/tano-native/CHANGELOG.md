# Changelog — `tano-native`

> SPDX-License-Identifier: Apache-2.0

## 0.22.1 (2026-12-17)

### Security & Feature Gating

- **Removed `execution` from default Cargo features**: In `0.22.0`, `execution` was included in `default` features. Starting in `0.22.1`, `execution` must be explicitly enabled (`features = ["execution"]`). Stable production desktop builds using default features no longer compile or register `native.execution` or any `execution_*` IPC commands.
- **Native-rendered OS execution confirmation**: When `execution` is explicitly enabled (development-channel hosts), `execution_submit` places jobs into a native `pending` state and displays a native OS confirmation dialog (never main-window DOM) showing the backend, full command and arguments, working directory, volume mounts and staging path, effective environment variable allowlist, network status, and resource limits.
  - `local-process` requires explicit native confirmation on every invocation with no exceptions.
  - `local-container` supports optional in-memory native session grants strictly scoped to the current host process session, identical container image, identical command template, and `networkPolicy == "none"`. Session grant state lives exclusively in Rust memory and cannot be supplied or overridden by JavaScript.
  - Caller-declared risk levels (such as `read_only`) are never trusted by the native layer.
- **Upgrade advisory**: Third-party hosts built against `tano-native = "0.22.0"` with default features enabled should upgrade to `0.22.1` immediately so `execution_*` IPC commands are excluded unless explicitly opted in.

## 0.22.0 (2026-12-17)

- Added the `execution` Cargo feature (`local-container` and `local-process` backends, bounded ring-buffer logs, environment allowlist isolation, and Windows Job Object / Unix process-group tree cleanup). *Note: `0.22.0` included `execution` in `default` features without native-side confirmation; upgrade to `0.22.1`.*
