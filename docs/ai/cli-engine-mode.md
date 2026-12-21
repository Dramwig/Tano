# Official CLI Engine Mode (E0 Selection & E1 Design)

> SPDX-License-Identifier: Apache-2.0

## Background

Desktop Tano previously treated local `codex` and `claude` CLIs as "model-only" pipes: disabling all native tools, spawning a fresh ephemeral process on every turn, and forcing a custom JSON `outputSchema` to simulate tool calls. That approach had high latency, could not reuse CLI session caching, and looked closest to routing subscription credentials as a raw model API.

Engine Mode flips the integration to the official rich-client pattern: the verified local CLI runs its own Agent loop, while Tano provides the workbench UI, session-scoped `tano-mcp` tools, portable skills, and human-in-the-loop approval. Personal subscriptions are used strictly through official CLIs—Tano never extracts or forwards subscription OAuth tokens.

## E0 Verified CLI Capabilities & Protocol Selection (2026-12-21)

Verified locally against installed official CLI binaries (read-only `--version` / `--help` / `generate-json-schema`, zero model requests):

| CLI | Verified Version | Selected Transport | Session-Scoped MCP | Skills Injection | Approvals |
| --- | --- | --- | --- | --- | --- |
| **Codex CLI** | `0.179.0` | `codex app-server --listen stdio://` (persistent JSON-RPC) | `thread/start` `config.mcp_servers.tano` (no global `config.toml` edits) | `skills/extraRoots/set` | `approvalPolicy: "on-request"`, `approvalsReviewer: "user"` via JSON-RPC server requests |
| **Claude Code** | `2.1.352` | Native `--input-format stream-json --output-format stream-json` (primary; zero third-party adapter dependency); `claude-agent-acp` kept as optional fallback | `--mcp-config <json>` + `--strict-mcp-config` | Session temp skill mount + `--append-system-prompt` | `--restricted` / permission callback bridged to Tano approval UI |
| **Gemini CLI** | Not installed locally | Native `gemini --acp` (E2/E3) | ACP `session/new` `mcpServers` | Session temp skill mount | ACP `session/request_permission` |

### Codex `app-server` 0.179.0 Verified RPC Surface

1. **Lifecycle**: `initialize` → `initialized` → `thread/start` (`ephemeral: false`, `cwd`, `sandbox`, `approvalPolicy: "on-request"`, `approvalsReviewer: "user"`, `developerInstructions`, `config.mcp_servers.tano`) → optional `skills/extraRoots/set` → repeated `turn/start` on the same persistent child process → `turn/interrupt` on cancel → `ProcessTree` drop & child reap on session close.
2. **Approval ServerRequests handled by Tano**:
   - `item/commandExecution/requestApproval` → `{ "decision": "accept" | "acceptForSession" | "decline" | "cancel" }`
   - `item/fileChange/requestApproval` → `{ "decision": "accept" | "acceptForSession" | "decline" | "cancel" }`
   - `item/permissions/requestApproval` → `{ "permissions": ..., "scope": "turn" | "session" }`
   - `mcpServer/elicitation/request` → user decision or cancel
   - Legacy fallbacks: `execCommandApproval`, `applyPatchApproval`
3. **No forced JSON schema**: Engine Mode turns omit `outputSchema` so the CLI streams natural text deltas (`item/agentMessage/delta`) and calls `tano-mcp` tools directly.

## Profiles & Safety Invariants

- **Document Profile (default)**:
  - `sandbox: "read-only"`.
  - Session-scoped `tano-mcp` runs with `--access review`, so every workspace write goes through `tano_propose_changes` → human review in Tano → conditional write with base hash.
  - Unexpected native command-execution or direct file-write approval escalations are automatically declined by the host guardrail.
- **Developer Profile (opt-in)**:
  - `sandbox: "workspace-write"`, `approvalPolicy: "on-request"`, `approvalsReviewer: "user"`.
  - Command and file-change approvals are forwarded to Tano's approval surface; direct file edits on disk are treated as ordinary external edits under Tano's conflict-preserving buffer contract.

## Phased Rollout

- **E0 (Completed 2026-12-21)**: Protocol selection, Codex `app-server` schema verification, and deterministic protocol fixtures.
- **E1 (In Progress)**: Rust persistent `CodexEngineSession` (`crates/tano-native/src/assistant/cli/engine.rs`), Tauri IPC session/approval bridge, and workbench `cliEngine` (`dev`) UI integration.
- **E2**: Claude Code (`stream-json`) and Gemini CLI (`--acp`) adapters, session skill mounting, and Developer profile external-edit diff/undo bar.
- **E3**: Generic custom ACP engines and migrating default CLI connections to Engine Mode (retaining model-only mode as an explicit legacy option).
