# Tano documentation

English | [简体中文](i18n/zh/README.md) | [繁體中文](i18n/zh-tw/README.md) | [日本語](i18n/ja/README.md) | [Español](i18n/es/README.md) | [Deutsch](i18n/de/README.md) | [Project README](../README.md)

Tano is a File-Native Workspace: real files remain the source of truth while people and agents work in the same workspace. Start with [local development](development/local-development.md) to run the desktop app or browser demo, then browse by domain below.

> Translated overview guides and localized project READMEs live under [`i18n/`](i18n/). Deep design specs and engineering documents are organized directly by topic; some design documents are currently written in Simplified Chinese.

## Architecture & storage (`architecture/`)

| Document | Topic |
| --- | --- |
| [Architecture](architecture/architecture.md) | Storage layers, editor, and workspace identity |
| [Backup and recovery](architecture/backup-recovery.md) | Portable data, snapshots, and recovery |
| [Cloud Extension API](architecture/cloud-extension.md) | Optional overlay contract and repository boundary |
| [Workspace Contract v1 (ZH)](architecture/workspace-contract.md) | File, Object, View, stable IDs, provenance, and conflicts |
| [Product strategy (ZH)](architecture/product-strategy.md) | File-Native Workspace positioning and delivery order |
| [ADR 0001: Agent-native kernel (ZH)](architecture/agent-native-kernel.md) | Kernel/distro split, self-hosting, execution domains, roadmap |
| [ADR 0002: Full modularization (ZH)](architecture/agent-kernel-full-modularization.md) | Workspace Core boundary, module-owned state, distro manifest, Plugin V2 unification |
| [ADR 0003: General workbench platform (ZH, accepted)](architecture/workbench-platform.md) | Kernel → workbench base → optional domain modules → distros; workspace as an optional module, public workbench API |
| [ADR 0004: Execution service & agent runtime (ZH, accepted)](architecture/execution/execution-service.md) | Isolated execution backends (container/process/SSH/cloud), job lifecycle, risk approvals, conditional artifact writeback & provenance |
| [ADR 0005: Strong self-hosting & composable product (ZH, accepted)](architecture/workbench/composable-product.md) | Generability boundary and seed (incl. minimal model connection), generic native primitives, unified stage → approve → user-layer path, selection pressure, suites/profiles, dual acceptance |
| [ADR 0006: End state & guiding principles (ZH, accepted)](architecture/vision/regenerable-substrate.md) | Regenerable personal software substrate: priority order, four kinds of things, five end-state tests, model-optional, design principles |
| [ADR 0007: Intent contribution points & replaceable shell (ZH, accepted)](architecture/workbench/replaceable-shell.md) | Split the workbench base into trust mechanisms, neutral protocols and a replaceable shell module; intent-based contributions before API 1.0 |
| [ADR 0008: Module specs, data contracts & Q7 primitives (ZH, accepted)](architecture/workbench/module-spec-and-data-contracts.md) | Standardized `spec/spec.json` format, data-contract storage tiers & migration gates, shell-independent AUTP cases, and Q7 cross-host security primitives |
| [Workbench distro host API (ZH)](architecture/workbench/distro-api.md) | Versioned workbench host, contribution, and distro composition API surface |
| [Agent UI Tree Protocol v0.1 (AUTP)](architecture/agent-ui-tree-protocol.md) | Semantic UI tree contract for the built-in assistant and external harness agents |
| [W3.5 implementation plan (ZH)](development/workbench-module-composition.md) | Step-by-step implementation and acceptance for dynamic dependencies, capability events and distro overlays |
| [Standalone kernel](../packages/kernel/README.md) · [Public ABI](../packages/kernel/ABI.md) | Module and harness compatibility, host adapters and executor conformance |
| [Git and version history (ZH)](architecture/git.md) | Local Git inspection and cloud history boundary |
| [Workspace sync and Git backend (ZH)](architecture/git-sync.md) | Workspace sync architecture with Git backend |
| [Reliable Sync / Cloud (ZH)](architecture/reliable-sync.md) | Reliable sync contract and boundaries |
| [Long document performance (ZH)](architecture/long-document-performance.md) | Rendering performance for large Markdown files |
| [Workspace opening performance (ZH)](architecture/workspace-opening-performance.md) | Startup and workspace indexing performance |
| [Cold-start budget (ZH)](architecture/cold-start-budget.md) | ADR 0002 D5 browser cold-start benchmark, evidence and fixed regressions |

## AI & agents (`ai/`)

| Document | Topic |
| --- | --- |
| [Agent workflow](ai/agent-workflow.md) | Local MCP server and conditional writes |
| [Agent Gateway v1 (ZH)](ai/agent-gateway.md) | Unified stdio MCP gateway protocol and proposal flow |
| [Tano Assistant (ZH)](ai/assistant.md) | BYOK connections, references, review, and external proposals |
| [Agent Skills (`SKILL.md`) (ZH)](ai/skills.md) | Three-layer progressive `SKILL.md` discovery and injection for Tano Assistant |
| [Assistant evaluation (ZH)](ai/assistant-evaluation.md) | Real-model acceptance and scoring rubric |
| [AI / LLM collaboration plan (ZH)](ai/ai-collaboration.md) | Current implementation, boundaries, and roadmap |
| [Assistant conversation view protocol (ZH)](ai/assistant-conversation.md) | Host-owned conversations, candidate probes, sandbox events and intents |
| [Chat and assistant boundary (ZH)](ai/chat-and-assistant.md) | Boundary between cloud chat and local agents |
| [Agent Core contribution guide (ZH)](ai/agent-core-contribution.md) | Sanitized diagnostics and open-source Core issue/PR workflow |
| [Official CLI Engine Mode (E0/E1)](ai/cli-engine-mode.md) | Verified Codex `app-server`, Claude Code `stream-json`, and Gemini ACP engine protocol design, `tano-mcp` injection, and approval routing |

## Plugins (`plugins/`)

A plugin is a sandboxed module in the Plugin V2 author format, not a system separate from the kernel. Read ADR 0001/0002 above before designing features; see the first-party module prompts for the domain rules and known anti-patterns.

| Document | Topic |
| --- | --- |
| [First-party module task prompts (ZH)](plugins/first-party-plugin-prompts.md) | Module-first design rules, anti-patterns, current gaps, and per-module agent prompts |
| [Plugins & workspace governance (ZH)](plugins/plugins.md) | Plugin SDK, shared workspace rules, permissions, and dev tools |
| [Plugin API v1 reference (ZH)](plugins/plugin-api.md) | SDK methods, Vue/React starters, compatibility, and migration |
| [Plugin catalogs & publishing (ZH)](plugins/plugin-catalog.md) | Reviewed releases, immutable packages, self-hosted catalogs |
| [Plugin ecosystem blueprint (ZH)](plugins/plugin-ecosystem-blueprint.md) | Tiered trust, dual scope, extension surfaces, and Plugin Forge |
| [Theme plugins contract v2 (ZH)](plugins/theme-plugins.md) | Theme tokens, layout slots, and style contract |
| [Excalidraw plugin (ZH)](plugins/excalidraw.md) | Built-in offline whiteboard plugin and `.excalidraw.md` format |
| [Draw.io feasibility (ZH)](plugins/drawio-feasibility.md) | Offline diagram format, sandboxing, and licensing feasibility analysis |

## Features (`features/`)

| Document | Topic |
| --- | --- |
| [Third-party account imports](features/account-import.md) ([中文](features/account-import.zh.md)) | Provider applications, credentials, and import limits |
| [Office attachment reading](features/office-preview.md) | Built-in read-only Excel, Word, and PowerPoint previews |
| [File icon themes](features/file-icon-themes.md) | Built-in and custom file icon theme support |
| [Button tooltips](features/ui-tooltips.md) | Tooltip copy and interaction rules |
| [Data tables (ZH)](features/data-tables.md) | Structured `.table.json` records, views, formulas, and CSV |
| [Folder home (ZH)](features/folder-home.md) | README folder home pages and tree navigation |
| [Suggesting mode (ZH)](features/suggesting.md) | Tracked suggestions and review workflow |
| [Team workflows (ZH)](features/team-workflows.md) | Ongoing team collaboration workflows |
| [Planning sync (ZH)](features/planning-sync.md) | Calendar and Todo account sync and imports |
| [Outlook / Microsoft 365 OAuth (ZH)](features/outlook-mail-oauth.md) | Desktop mail OAuth registration and debugging |
| [Auxiliary windows (ZH)](features/auxiliary-windows.md) | Shared JavaScript multi-window architecture |
| [Clipboard formats (ZH)](features/clipboard-formats.md) | Platform copy/paste formats |
| [Interface languages (ZH)](features/i18n.md) | UI localization guidelines |
| [Windows context menus (ZH)](features/windows-shell.md) | Optional installer menus and standalone Markdown files |

## Development (`development/`)

| Document | Topic |
| --- | --- |
| [Local development](development/local-development.md) | Requirements, setup, and checks |
| [Building on Tano (ZH)](development/building-on-tano.md) | Public workbench API (`0.1.0`), contribution points, `DistroManifest`, and `create-tano-app` template |
| [Branching and integration](development/branching.md) | Branch policy, `--no-ff` merges, and release flow |
| [Local validation and manual Actions](development/local-validation.md) | Local check matrix, manual Actions, and cache cleanup |
| [Feature gating](development/feature-gating.md) ([中文](development/feature-gating.zh.md)) | `dev`/`stable` feature flags and release lifecycle |
| [Mobile development](development/mobile.md) | Android, iPhone/iPad, adaptive layout, and device checks |

## Releases & Core distribution (`release/`)

| Document | Topic |
| --- | --- |
| [Builds and releases](release/releases.md) | Desktop packages and signed updates |
| [Core package distribution](release/core-distribution.md) | npm and Rust packages, immutable pins, and registry migration |
| [Core release automation](release/release-automation.md) | Coordinated Core release and changelog workflow |
| [Tano Local official builds](release/local-release.md) | Local edition builds, provenance, and verification |

## Policy & legal (`policy/`)

| Document | Topic |
| --- | --- |
| [License and scope](policy/license.md) | Apache-2.0 license and repository scope |
| [Code signing policy](policy/code-signing-policy.md) ([中文](policy/code-signing-policy.zh.md)) | Local signing scope, roles, and status |
| [Tano Local privacy policy](policy/local-privacy.md) ([中文](policy/local-privacy.zh.md)) | Local data, requests, and optional connections |
| [SignPath application materials](policy/signpath-application.md) | Historical SignPath submission materials and checklist |
| [Third-party notices](policy/THIRD_PARTY_NOTICES.md) | Third-party licenses and attributions |

## Archive (`archive/`)

Historical migration audits, one-off browser diagnostics, and point-in-time performance traces:

- [Browser cold-start trace (2026-12-16, ZH)](archive/cold-start-trace-2026-12-16.md)
- [P7 Group A sandbox module migration report (2026-12-15, ZH)](archive/p7-a-report-2026-12-15.md)
- [P7 Group B appearance module migration report (2026-12-15, ZH)](archive/p7-b-appearance-2026-12-15.md)
- [Plugin browser failure classification (2026-12-12, ZH)](archive/plugin-browser-failure-classification-2026-12-12.md)
