# Tano Core 0.23.0

- chore(release): merge dev into main for Core 0.23.0 (c6fe19c)
- fix(smoke): update core-registry-smoke to canonical workbench/workspace imports (3b318db)
- fix(client): use existing i18n key in CompositionCenter loading button (f048f45)
- chore(release): bump Core version to 0.23.0 (9 npm packages + 2 crates) (0e77719)
- fix(workbench): return composableDistro to dev and polish settings, modules, and approval UI (e0f2537)
- test(client): update start.test.ts for graduated composableDistro stable routing (fb67c77)
- feat(assistant): add CLI Engine Mode E0 spec and E1 Codex persistent session runtime (40b4229)
- feat(workbench): graduate composableDistro and settingsRegistry to stable for 0.23.0 (50f5e75)
- docs(adr): accept ADR 0006 and ADR 0007 on clean baseline 465a42f (a21b3c3)
- docs(adr-0005): record architecture, verification harnesses, and acceptance evidence through round 384 (465a42f)
- feat(workbench): implement ADR 0005 suites, profiles, seed bootstrap, and L2 domain decoupling (da800d8)
- feat(native): add module-scoped leases, resource retirement, readonly transport, and local model gateway (7e3b85b)
- refactor(core): align kernel, protocol, workspace, execution, and L2 boundary checks for ADR 0005 (6217252)
- feat(workbench): add tano.shell.workbench module entry (9eff787)
- feat(workbench): place intent-based contributions in the factory shell (276155f)
- refactor(workbench): move shell paradigm directories into shells/workbench (b5ac021)
- feat(workbench): implement ADR 0006 T1 baseline fix and ADR 0007 P2-P4 (cfa894e)
- feat(workbench): add desktop terminal and native browser tab modules (53c902f)
- refactor(core): remove graduated stable feature flags and deprecated compat shims (ae15595)
- docs(archive): move completed migration reports and complete docs index (5babb62)
- chore(release): sync Core 0.22.1 main merge back into dev (2e6fc28)

## 仍为未完成状态的功能（未随本版本开启）

- strongBootstrap: Isolated seed workbench and supervised module generation (ADR 0005).
- composableDistro: Device profiles, suites and first-launch composition (ADR 0005).
- modelGateway: Opt-in local desktop inference gateway (ADR 0005).
- executionService: Independent execution service and agent runtime module (ADR 0004 tano.execution).
- replaceableShell: Intent-based contribution points, shell.host capability, and replaceable shell modules (ADR 0007).
- terminalTabs: Desktop integrated PTY terminal tabs (tano.terminal).
- browserTabs: Desktop native child-webview browser tabs (tano.browser).
