# Tano Core 0.23.1

- chore(release): merge dev into main for Core 0.23.1 (1cef398)
- fix(native): guard ProcessTree import under cfg(windows) in cli engine (30916ad)
- chore(release): sync Core 0.23.0 main merge back into dev (cd1aace)

## 仍为未完成状态的功能（未随本版本开启）

- strongBootstrap: Isolated seed workbench and supervised module generation (ADR 0005).
- composableDistro: Device profiles, suites and first-launch composition (ADR 0005).
- modelGateway: Opt-in local desktop inference gateway (ADR 0005).
- executionService: Independent execution service and agent runtime module (ADR 0004 tano.execution).
- replaceableShell: Intent-based contribution points, shell.host capability, and replaceable shell modules (ADR 0007).
- terminalTabs: Desktop integrated PTY terminal tabs (tano.terminal).
- browserTabs: Desktop native child-webview browser tabs (tano.browser).
