# Tano Board — Workspace-less Reference Distro (ADR 0003 W7)

Reference workbench distribution built strictly on **L0 (`@tano.page/kernel`) + L1 (`@tano.page/protocol`, `@tano.page/workbench`)** with zero `@tano.page/workspace` and zero `@tano.page/distro-docs` dependencies.

## What It Proves

- **Sandboxed modules**: `board.kanban` (Kanban board) and `board.dashboard` (metrics dashboard) run in the `sandboxed` execution domain via `SandboxedModulePackage`.
- **Module-scoped app storage with conditional writes**: persists board cards, settings, and tab session state via `kernel.storage` (`writeIfMatch` base-hash CAS).
- **Workbench contribution points**: commands, settings pages, resource schemes (`board`), buffers, and tab views with session restore across reboots.
- **Approval-gated install, hot-swap, rollback, and Agent rewrite**: installs a third sandboxed module (`board.notes`) behind an approval presenter, hot-swaps `board.dashboard` via an Agent rewrite proposal, and rolls back cleanly.
- **AUTP visibility**: exposes board views and cards through `UiTreeRegistry` so agents can inspect and act on the live UI tree.

## Commands

```bash
npm install
npm run typecheck
npm test
npm run build
```
