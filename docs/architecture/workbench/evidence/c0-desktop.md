# ADR 0005 C0 桌面冷启动

> SPDX-License-Identifier: Apache-2.0

2026-12-18，Windows 11 x64，Intel Core Ultra 5 245K，Node 24.12.0，Cargo 1.92，源码 ae15595881ee407774c9ceb03a9c978082dbd98a，0.22.1 默认 release features。基线前端和原生源未修改，文档与基准、检查脚本有变动。每轮新 WebView2 数据、独立应用标识及临时 Markdown 目录，预热一轮后计 9 轮。[原始观测](c0-desktop.json)包含逐轮毫秒与独立插桩标记。

1. 运行 `npm run bench:cold-start:desktop -- --build --build-only --identifier app.tano.cold-start-bench.c0 --label ae15595 --out-exe artifacts/adr5-c0/tano.exe`。SHA256 E50780B5C8A3840711D084822E2484D6294F145B6076FCB540DA35C90A7CC340。该程序 `--print-host-capabilities` 实测 16 组、180 命令，无 native.execution，吻合[原生基线](native/c0-native.md)的默认集合。
2. 运行 `node scripts/bench/benchmark-desktop-cold-start.mjs --exe artifacts/adr5-c0/tano.exe --identifier app.tano.cold-start-bench.c0 --runs 9 --label ae15595`。进程到工作区中位数 1035 ms，到编辑器 1212 ms。窗口创建到编辑器逐轮 1175、1174、1197、1200、1151、1151、1185、1256、1188，中位数 1185 ms。A1 写作组合沿用 ADR 0002 同场景中位数回退 ≤10%，本次参考 1303.5 ms。空白首页独立测量。
3. 单独用 `node scripts/bench/benchmark-module-activation.mjs --build-only` 的产物作为 TAURI_CONFIG.build.frontendDist，使用相对 apps/client/src-tauri 的正斜线路径，identifier 为 app.tano.cold-start-bench.c0-marks。首次用 Windows 绝对路径时工作区等待 60 秒超时，无有效样本。相对路径重建 `cargo build --release --locked --features tauri/custom-protocol --manifest-path apps/client/src-tauri/Cargo.toml` 后复制程序为 marks2.exe，SHA256 69643EFEFA68AE3828322CCF0E5C9771773B96AB4C09D3D5DBD56ED6D3FAD810。按步骤 2 更换程序、标识并以 `--runs 5 --module-marks` 重测。每轮编辑器就绪后额外观察 5 秒。下表由 `node scripts/bench/report-module-activation.mjs docs/architecture/workbench/evidence/c0-desktop.json` 生成。口径同[浏览器](c0-browser.md)，时间为毫秒，次数为观测轮数，缺席不计零耗时。装载可并行，不累加。资源归属另见原生清单。

| 模块 | 清单 | 平台解析 | 启动目标 | 装载耗时 | 内核登记时刻 | 激活耗时 | active 时刻 | SDK 激活耗时 | 沙箱存活 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `tano.editor.chinese-input` | 5 | 5 | 0 | 3.7 | 1703.6 | 19.9 | 2725.7 | — | 5 |
| `agent.chat` | 5 | 5 | 0 | 0.5 | — | — | — | — | 0 |
| `tano.workspace` | 5 | 5 | 5 | 14.1 | 344.1 | 0.5 | 344.6 | — | 0 |
| `tano.editor.markdown` | 5 | 5 | 5 | 51.9 | 395.8 | 3.3 | 399.6 | — | 0 |
| `tano.plans` | 5 | 5 | 5 | 26.8 | 355.9 | 4.0 | 360.0 | — | 0 |
| `tano.mail` | 5 | 5 | 5 | 52.5 | 385.6 | 2.3 | 387.7 | — | 0 |
| `tano.graph` | 5 | 5 | 5 | — | — | — | — | — | 0 |
| `tano.assistant` | 5 | 5 | 5 | 63.0 | 393.5 | 2.3 | 395.6 | — | 0 |
| `tano.templates` | 5 | 5 | 5 | 52.0 | 396.7 | 2.9 | 399.6 | — | 0 |
| `tano.plugins` | 5 | 5 | 5 | 58.1 | 388.7 | 2.5 | 391.2 | — | 0 |
| `tano.data-tables` | 5 | 5 | 5 | 50.0 | 397.0 | 2.6 | 399.7 | — | 0 |
| `tano.folder-home` | 5 | 5 | 5 | — | — | — | — | — | 0 |
| `tano.attachments` | 5 | 5 | 5 | — | — | — | — | — | 0 |
| `tano.objects` | 5 | 5 | 5 | 51.7 | 398.0 | 1.8 | 399.7 | — | 0 |
| `tano.ssh` | 5 | 5 | 5 | 51.5 | 383.5 | 1.8 | 385.2 | — | 0 |
| `tano.execution` | 5 | 0 | 0 | — | — | — | — | — | 0 |
| `tano.git` | 5 | 5 | 5 | 61.9 | 398.1 | 1.7 | 399.7 | — | 0 |
| `tano.updates` | 5 | 5 | 5 | 60.3 | 391.6 | 1.0 | 392.7 | — | 0 |
| `tano.suggestions` | 5 | 5 | 5 | 49.0 | 398.8 | 1.2 | 399.8 | — | 0 |
| `tano.import` | 5 | 5 | 5 | 49.5 | 399.1 | 0.6 | 399.8 | — | 0 |
| `tano.ui-tree-inspector` | 5 | 5 | 5 | 48.7 | 381.7 | 0.1 | 381.8 | — | 0 |
| `presentation-preview` | 5 | 5 | 0 | 18.1 | 1110.5 | 59.4 | 1174.0 | 11.0 | 5 |
| `word-preview` | 5 | 5 | 0 | 40.7 | 1143.5 | 36.0 | 1175.2 | 10.7 | 5 |
| `import-source-markdown` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `import-source-evernote` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `import-source-documents` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `import-source-accounts` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `import-source-siyuan` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `excalidraw` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `typeset` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `mind-map` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `periodic-notes` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `charts` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `zotero-citations` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `kanban` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `task-insights` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `github-importer` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `daily-report` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `theme-paper` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `theme-tide` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `theme-contrast` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `theme-layouts` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `material-icon-theme` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `vscode-icons` | 5 | 5 | 0 | — | — | — | — | — | 0 |
| `tano.workbench` | 0 | 0 | 0 | — | 325.9 | 1.7 | 328.0 | — | 0 |
| `tano.plugin-sdk.host` | 0 | 0 | 0 | — | 390.2 | 0.6 | 391.0 | — | 0 |
| `agent.suite` | 0 | 0 | 0 | — | 567.3 | 126.4 | 1701.3 | — | 5 |
