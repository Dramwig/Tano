# ADR 0005 C0 浏览器冷启动实测

> SPDX-License-Identifier: Apache-2.0

2026-12-18，Windows 11 专业版 10.0.26300，Intel Core Ultra 5 245K，Node 24.12.0，Vite 7.3.6，Playwright Chromium 156.0.8078.4。产品源代码为 `ae15595881ee407774c9ceb03a9c978082dbd98a`（0.22.1），工作树另有文档、检查脚本和基准脚本变更。两个独立生产构建均使用浏览器演示数据，zh-CN，1440 × 940。每组预热一次后保留全部 11 轮，每轮创建新上下文，无缓存或持久状态。未提供模型、邮箱凭据或使用外部模型，未修改用户工作区。

## 未插桩的首页路径

在 `apps/client` 运行 `npx vite build --outDir <临时绝对路径>`，仓库根运行 `npm run bench:cold-start -- --dist <同一路径> --runs 11 --label ae15595`。入口 index.html 的 SHA-256 为 `f6b385640d9fadb0a5fb921da9c4add544de06bed75445a2a82ac0221aad2163`。按[冷启动预算](../../cold-start-budget.md)从导航前开始计时。

| 指标 | 11 轮原始值（ms） | 中位数（ms） |
| --- | --- | ---: |
| 工作区文件、对象和插件加载结束 | 444, 440, 427, 427, 434, 413, 412, 415, 431, 443, 460 | 431 |
| 首个编辑器可见 | 657, 646, 646, 679, 644, 653, 624, 626, 662, 718, 725 | 653 |

A1 的写作组合应在相同机器、场景、负载下与该版本交错复测，沿用 ADR 0002 D5 中位数回退 ≤ 10% 的限制。以此次编辑器中位数计算为 718.3 ms。空白首页单列，本次基线没有新首页。

## 独立插桩构建

仓库根运行以下命令，第一条将构建目录打印到 stderr，`--build-only` 可单独产出插桩构建。入口 index.html 的 SHA-256 为 `46d3a12662ba1e04fe3e47889807a86eeaacfad614689e15290272d0554d1c92`。[原始观测](c0-browser.json)只收集计时标记、浏览器版本和 Worker 数。预实验在编辑器可见后 2 秒截断，11 轮有 2 轮中文输入模块还在观察窗口内。下表使用延至 4 秒的完整复测。期间另有桌面构建，耗时仅用于定位模块，不能与上表相减或用于性能判定。

```powershell
node scripts/bench/benchmark-module-activation.mjs > "$env:TEMP/c0-browser.json"
node scripts/bench/report-module-activation.mjs "$env:TEMP/c0-browser.json"
```

- 清单、平台解析和启动目标记录出现轮数，依次取自发行版清单、平台及开关筛选、出厂贡献控制器启用队列。内核种子及 Plugin V2 另有激活路径。启动目标为 0 时仍应检查内核记录。
- 装载耗时为首次定义加载到 Promise 解析的墙钟时间，沙箱包计入解析和摘要校验。静态打包、共享 chunk 和预加载不能按模块拆分，未通过加载器的代码无此项。内核登记时刻和 active 时刻相对页面的 performance.timeOrigin。激活耗时取受信 activate 调用或沙箱执行器启动至 ready，active 另计入观察与探针。SDK 列单列 Plugin V2 的 activate 派发。各列取逐轮值的中位数，单位 ms，并行时间不可相加。横杠表示未观测到该阶段。
- 沙箱存活为采样窗口末累计 executor.start 减 terminate 的次数。每轮 Playwright 均观察到 4 个 Worker。此处没有对内存、定时器或网络连接做单模块归因。[原生资源清单](native/c0-native.md)另列。44 个清单条目中 13 个进入受信启动队列，关系图谱、文件夹首页、附件预览仅按需提供入口。每轮实际进入 active 的有 10 个受信业务模块、壳、SDK 宿主和 4 个沙箱。agent.chat 已装载但未激活。

| 模块 | 清单 | 平台解析 | 启动目标 | 装载耗时 | 内核登记时刻 | 激活耗时 | active 时刻 | SDK 激活耗时 | 沙箱存活 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `tano.editor.chinese-input` | 11 | 11 | 0 | 5.3 | 1755.8 | 8.9 | 2773.4 | — | 11 |
| `agent.chat` | 11 | 11 | 0 | 0.4 | — | — | — | — | 0 |
| `tano.workspace` | 11 | 11 | 11 | 35.4 | 214.0 | 0.6 | 214.6 | — | 0 |
| `tano.editor.markdown` | 11 | 11 | 11 | 87.5 | 277.5 | 2.6 | 279.5 | — | 0 |
| `tano.plans` | 11 | 11 | 11 | 80.7 | 265.0 | 1.7 | 266.3 | — | 0 |
| `tano.mail` | 11 | 0 | 0 | — | — | — | — | — | 0 |
| `tano.graph` | 11 | 11 | 11 | — | — | — | — | — | 0 |
| `tano.assistant` | 11 | 11 | 11 | 92.2 | 275.5 | 1.9 | 277.4 | — | 0 |
| `tano.templates` | 11 | 11 | 11 | 89.1 | 278.4 | 1.4 | 279.6 | — | 0 |
| `tano.plugins` | 11 | 11 | 11 | 90.8 | 272.9 | 2.4 | 274.9 | — | 0 |
| `tano.data-tables` | 11 | 11 | 11 | 88.9 | 278.6 | 1.2 | 279.6 | — | 0 |
| `tano.folder-home` | 11 | 11 | 11 | — | — | — | — | — | 0 |
| `tano.attachments` | 11 | 11 | 11 | — | — | — | — | — | 0 |
| `tano.objects` | 11 | 11 | 11 | 88.5 | 278.9 | 0.8 | 279.7 | — | 0 |
| `tano.ssh` | 11 | 0 | 0 | — | — | — | — | — | 0 |
| `tano.execution` | 11 | 0 | 0 | — | — | — | — | — | 0 |
| `tano.git` | 11 | 0 | 0 | — | — | — | — | — | 0 |
| `tano.updates` | 11 | 0 | 0 | — | — | — | — | — | 0 |
| `tano.suggestions` | 11 | 11 | 11 | 88.3 | 279.0 | 0.8 | 279.7 | — | 0 |
| `tano.import` | 11 | 11 | 11 | 88.2 | 279.3 | 0.4 | 279.7 | — | 0 |
| `tano.ui-tree-inspector` | 11 | 0 | 0 | — | — | — | — | — | 0 |
| `presentation-preview` | 11 | 11 | 0 | 26.3 | 832.6 | 46.4 | 878.8 | 9.7 | 11 |
| `word-preview` | 11 | 11 | 0 | 45.8 | 862.6 | 22.9 | 886.0 | 7.2 | 11 |
| `import-source-markdown` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `import-source-evernote` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `import-source-documents` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `import-source-accounts` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `import-source-siyuan` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `excalidraw` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `typeset` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `mind-map` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `periodic-notes` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `charts` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `zotero-citations` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `kanban` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `task-insights` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `github-importer` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `daily-report` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `theme-paper` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `theme-tide` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `theme-contrast` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `theme-layouts` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `material-icon-theme` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `vscode-icons` | 11 | 11 | 0 | — | — | — | — | — | 0 |
| `tano.workbench` | 0 | 0 | 0 | — | 178.7 | 1.7 | 181.4 | — | 0 |
| `tano.plugin-sdk.host` | 0 | 0 | 0 | — | 274.1 | 0.6 | 274.7 | — | 0 |
| `agent.suite` | 0 | 0 | 0 | — | 376.7 | 374.0 | 1754.1 | — | 11 |
