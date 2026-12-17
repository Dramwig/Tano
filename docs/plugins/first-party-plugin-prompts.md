# 第一方模块开发提示词

本文是交给编码 Agent 的任务提示词合集。每个任务对应一段独立提示词，复制代码块整段发出即可。每段都要求 Agent 先读本文的「架构前提」与「公共约定」，所以这两节只写一次。

本文写于 2026-12-11，依据当时的 [ADR 0001](../architecture/agent-native-kernel.md)、[ADR 0002](../architecture/agent-kernel-full-modularization.md)、[插件开发](plugins.md) 与 [插件 API](plugin-api.md)。架构或协议变化后，先更新这两节，再派发任务。

## 架构前提：内核之外皆模块

Tano 是「零依赖微内核 + 出厂发行版」。文档工作台只是运行在内核上的第一个发行版；日历、邮件、助手、数据表、SSH 都是出厂模块，各自可以卸载并降级。**本文里的“插件”“系统功能”“内置功能”都是模块**，区别只在下面两个独立维度和它声明的能力：

| 维度 | 取值 | 含义 |
| --- | --- | --- |
| 来源 `origin` | `factory` / `user` / `workspace` / `community` | 谁提供。“系统自带”就是 `factory`，与执行域无关 |
| 执行域 `domain` | `trusted` / `sandboxed` | 在哪里运行。受信域在主 realm，可用宿主 Vue 组件、编辑器实例和原生命令；沙箱域在 Worker + iframe，只能通过能力句柄访问资源 |
| 能力 | `requires` / `provides` | 模块之间唯一的耦合方式。跨业务依赖一律 `optional: true`，提供者缺席时隐藏联动入口，不报错 |

Plugin V2（`manifest.json` + `tano.*` SDK）是**沙箱域模块的作者格式**，宿主会把它转译成内核沙箱模块包（`convertPluginToKernelSandboxPackage`），清单里的 `services` 会变成内核能力。它不是与“内核功能”并列的另一套体系。

### 选择执行域

默认选沙箱域。只有满足下列任一条件才选受信域，并在报告中写明是哪一条：

1. 必须在按键、渲染等同步路径上执行（例如输入法合成事件中的符号映射）；
2. 必须使用宿主编辑器实例、Vue 组件或主 realm 状态；
3. 必须调用沙箱不提供的原生能力（任意 Git 写操作、OAuth 1.0a、系统凭据等）；
4. 必须读写 `.tano/` 中的工作区契约数据（身份清单、冲突区等）。

选了受信域的模块，凡是能被别人复用的部分（规则、转换器、格式器），仍应设计成声明式数据或能力，让沙箱模块和 Agent 生成的模块也能提供或替换。

### 反模式（以前真实发生过的错误判断）

- **把功能二分为“内核 / 插件”。** 例如“Git 太底层，应留在内核”“中文输入在按键路径上，不能做成插件”。正确的问题是：它是哪个模块、在哪个执行域、提供和依赖哪些能力。内核只有模块、能力、挂载点、条件写入、自省与恢复这些机制，不承载任何业务。
- **认为“系统自带”就必须只用公开 SDK。** 出厂模块可以是受信域。要守住的是另一条线：受信域只给满足上面四条之一的模块，可复用部分仍然开放成能力。
- **把新模块写成只消费 SDK 的孤立小应用。** 每个模块都应该想清楚自己能为别的模块和 Agent 提供什么能力。
- **把第一方模块当成“目录里可安装的内置插件”。** 出厂模块应登记在发行版清单里，市场中的“内置”只是这些模块的启用开关视图。
- **只为人设计界面。** Agent 也是用户：界面要能被 AUTP 语义树读到和操作，模块本身要能被 `agent.suite` 读取、改写、热替换与回滚。

## 现状与缺口（2026-12-15 核实）

- **已完成（M1–M3、P1–P3、P5、P6、G1–G5）**：
  - 出厂发行版清单现登记 17 个出厂受信模块与 26 个出厂沙箱模块（含 2026-12-15 拆出的 `tano.ui-tree-inspector`、P7 B 组 6 个外观模块与 P7 A 组 4 个模块）。本轮新增受信模块 `tano.git`（`git.query`、`sync.backend`）、`tano.import`（`import.pipeline`）、`tano.templates`（`templates.list/render/manage`），`tano.editor.markdown` 提供 `editor.input-rules`，`tano.data-tables` 提供 `data-tables.query/list`，`tano.plans` 提供 `plans.agenda`；新增沙箱模块 `tano.editor.chinese-input`、5 个 `import-source-*`、`typeset`、`mind-map`、`periodic-notes`、`charts`、`zotero-citations`。
  - 宿主缺口 G1–G5 已落地：沙箱视图挂入 AUTP 语义树、代码块与斜杠命令扩展点懒激活、`documents.create` 自动创建父目录、模板模块、数据表只读查询。
  - 外壳隔离白名单为 0，`boundary:check` 禁止外壳引用 `git`、`import`、`templates` 等业务目录。
- **P7 B 组已完成**。`theme-paper`、`theme-tide`、`theme-contrast`、`theme-layouts`、`material-icon-theme`、`vscode-icons` 已登记为默认关闭的出厂沙箱模块，可从「插件 → 内置插件」启停。三模式正文对比度、图标映射、AUTP、Agent 热替换和观察窗口回滚结果见[迁移报告](../archive/p7-b-appearance-2026-12-15.md)。
- **P7 A 组已完成**。`kanban`、`task-insights`、`github-importer`、`daily-report` 均为 1.1.0 出厂沙箱模块，默认关闭，在「插件 → 内置插件」启停。看板按计划模型读写并迁移旧 `kanbanLane` 数据，统计可选调用 `charts.render`，GitHub 保留连接预览并提供文件型 `import.source`，日报支持前台草稿与独立授权的在线后台任务。审阅发现的 3 个浏览器回归已返工修复，详见[迁移审计与验收报告](../archive/p7-a-report-2026-12-15.md)。
- **P4 可行性验证已完成**：结论为有条件可行，条件、实测和下一步见 [draw.io 可行性报告](drawio-feasibility.md)。
- **插件浏览器套件的 21 个既有 c 类失败已修复**，归因见[插件浏览器失败分类](../archive/plugin-browser-failure-classification-2026-12-12.md)。
- **剩余缺口**：
  - P4 进入完整实施前，需先完成报告列出的后台导出、素材授权与离线编辑验证。
  - D6 兼容代理按周期移除见 [ADR 0002 剩余差距](../architecture/agent-kernel-full-modularization.md#与目标形态的剩余差距2026-12-16-核实)（桌面端冷启动已于 2026-12-16 完成取证并通过门禁）。


### F0 完成时的记录（2026-12-11）

- **已完成（F0）**：
  - 出厂发行版清单 `packages/workbench/src/kernel-host/factory/distro-manifest.ts` 已统一登记 13 个出厂受信模块与 4 个出厂沙箱模块（`presentation-preview`、`word-preview`、`excalidraw`、`agent.chat`）；`DistroModuleEntry` 支持 `domain`、`provides`、`enabledByDefault` 与懒加载锁定 SHA-256 摘要的 `sandboxLoader`。
  - `plugins/system.ts` 与 `plugins/catalog/plugin-catalog.ts` 不再维护重复登记，均改为从发行版清单派生；旧版启用状态与授权通过一次性幂等迁移保留。
  - 受信模块支持通过 `provides` 与 `moduleCtx.provide` 登记模块级能力（`tano.assistant` 特判已移除）；工作台 `services` 贡献点已开放自定义扩展；`CapabilityBridge` 已打通受信 ↔ 沙箱双向能力调用（含超时、64 KiB 负载上限、错误码、默认对沙箱关闭、显式 `sandbox.enabled` 标注与审批摘要透出），命名规范见 ADR 0002 附录 A。
  - 市场「内置插件」分区从发行版清单读取出厂沙箱模块并展示启停开关；出厂受信模块在「设置 → 功能模块 → 模块管理」中提供启停开关。
- **当时的剩余缺口（已由 M1–M3 与 G1 收口）**：
  - Git：原生实现在 `crates/tano-native/src/workspace/git.rs`，沙箱侧通过 `native.invoke('git.*')` 暴露只读查询；“Git 与同步”界面在本仓库只剩 i18n 词条，实际界面可能在 Tano-cloud。不在出厂清单中。
  - 导入：`workspace/workspace-import.ts`、`workspace/components/ImportAccountStep.vue`、`account-import/`、`documents/io/document-import.ts` 与 `crates/tano-native/src/import/`。不在出厂清单中。
  - 中文输入：在 `tano.editor.markdown` 内部（`packages/editor/src/plugins/chinese-input.ts`）。
  - AUTP：宿主支持插件节点的命名空间隔离，但插件 SDK 尚未暴露语义树接口；沙箱 iframe 内部能否被编译进语义树需要逐个验证。

F0 已完成，M1–M3 与 P1–P7 可基于上述基础设施并行派发。

## 任务总览

| 序号 | 模块 | 执行域 | 主要提供的能力 | 主要依赖（可选） | 前置 |
| --- | --- | --- | --- | --- | --- |
| F0 | 发行版清单统一 | 宿主 | 出厂沙箱模块登记、模块级 `provides`、受信 ↔ 沙箱能力桥 | — | 无 |
| M1 | `tano.editor.input-rules` + 中文输入规则 | 受信 + 声明式数据 | `editor.input-rules` | `tano.editor.markdown` | F0 |
| M2 | `tano.git` | 受信 | `git.query`、`sync.backend` | 工作区契约 | F0 |
| M3 | `tano.import` + 来源模块 | 管线受信，来源多为沙箱 | `import.pipeline`、`import.source` | `typeset.format` | F0 |
| P1 | `typeset` 排版整理 | 沙箱 | `typeset.format` | `editor.input-rules`（只读规则，可选） | F0 |
| P2 | `mind-map` 思维导图 | 沙箱 | `mindmap.render` | — | F0 |
| P3 | `zotero-citations` 文献引用 | 沙箱 | `citations.lookup`、`citations.format` | 研究工作台对象类型 | F0 |
| P4 | `drawio` Draw.io 图表 | 沙箱 | `drawio.export` | — | F0，先做可行性验证 |
| P5 | `charts` 图表代码块 | 沙箱 | `charts.render` | 对象查询 | F0 |
| P6 | `periodic-notes` 周期笔记 | 沙箱 | `periodic.resolve`、`periodic.capture` | `tano.plans`（双向可选） | F0 |
| P7 | 现有示例迁入发行版 | 沙箱 | 视插件而定 | — | F0 |

F0 完成后，M1–M3 与 P1–P7 可以并行派发。能力名是建议值，F0 定下命名规范后以规范为准。

```mermaid
flowchart LR
  editor["tano.editor.markdown"] -->|provides editor.input-rules| rules["中文输入规则（声明式）"]
  rules -.->|可选读取| typeset["typeset"]
  importPipe["tano.import"] -->|requires optional| typeset
  sources["导入来源模块"] -->|provides import.source| importPipe
  git["tano.git"] -->|provides sync.backend| shell["tano.workbench"]
  citations["zotero-citations"] -.->|可选| research["研究工作台对象"]
  charts["charts"] -.->|可选| objects["tano.objects"]
  periodic["periodic-notes"] <-.->|双向可选| plans["tano.plans"]
  assistant["tano.assistant / agent.suite"] -.->|调用全部 provides| typeset
  assistant -.-> citations
  assistant -.-> charts
  assistant -.-> periodic
  assistant -.-> mind["mind-map"]
```

---

## 公共约定

所有提示词都要求 Agent 先读「架构前提」和这一节。

### 必读材料

1. 仓库根目录 `AGENTS.md`。
2. `docs/architecture/agent-native-kernel.md`（ADR 0001）与 `docs/architecture/agent-kernel-full-modularization.md`（ADR 0002）：模块、执行域、能力、热替换、可信基。
3. `docs/architecture/agent-ui-tree-protocol.md`：AUTP 的 Level 0/1/2 接入方式。
4. 沙箱模块：`docs/plugins/plugins.md`、`docs/plugins/plugin-api.md`、`docs/plugins/theme-plugins.md` 中「隔离页面与设置窗口」一节、`packages/protocol/manifest.schema.json`。
5. 受信模块：`packages/workbench/src/kernel-host/factory/`（发行版清单与加载器）、任一现有出厂模块的 `contribution.ts`（如 `plans/distro/contribution.ts`），以及 `scripts/check/check-boundaries.mjs` 中的外壳隔离规则。
6. 与自己最接近的现有沙箱示例：
   - React 大依赖、离线打包、专用构建脚本：`examples/plugins/excalidraw/` 与 `scripts/build/build-excalidraw.mjs`
   - React + charts.render、分页统计、事件刷新：`examples/plugins/task-insights/`
   - Vue、对象读写：`examples/plugins/kanban/`
   - 服务连接与凭据：`examples/plugins/github-importer/`
   - 附件预览与页眉操作：`examples/plugins/word-preview/`、`examples/plugins/presentation-preview/`

### 模块化要求（每个任务都必须满足）

1. **登记到发行版。** 第一方模块是出厂模块：在发行版清单中登记（`origin: factory`，写明执行域、平台、特性开关、`optional`），不要只放进插件目录。F0 完成前无法登记的，在报告中说明并留好登记所需的信息。
2. **声明能力。** 在报告和 README 中列出模块的 `requires` 与 `provides`。至少提供一项可被其他模块或 Agent 调用的能力（纯函数优先，输入输出是 JSON，有 JSON Schema）。跨业务依赖一律可选，提供者缺席时隐藏相关入口。
3. **可卸载、可降级。** 写明卸载后的降级行为（参照 ADR 0002 D2 的表格），并测试：卸载后工作区文件不变，其他模块不报错，重新加载后状态从持久化源重建。
4. **对 Agent 可见。** 界面遵循 AUTP Level 0：使用语义化 HTML 与 ARIA，关键控件加 `data-autp-id`，危险操作加 `data-autp-risk`。高阶动作用命令暴露，让按钮、命令中心、快捷键与 AUTP 共用同一个命令。沙箱模块验证自己的界面在 `ui.inspect` 中是否可见，看不到就记为缺口，不要自己绕过宿主。
5. **对 Agent 可用。** 面向用户的主要操作同时提供 `assistantTools`（标注 `read` / `write` / `external`）；有领域上下文的提供 `assistantContextProviders`。
6. **可被 Agent 改写。** 沙箱模块的源码要能被 `agent.suite` 读取和改写：不内联混淆产物，构建步骤可复现。验收时用脚本或真实模型做一次：让 Agent 改一处可见行为，走 stage → swap 成功；再故意提交一个会抛错的版本，确认观察窗口回滚到旧版本。
7. **受信域的额外约束。** 受信模块只能通过按点发放的贡献句柄登记界面，不得被外壳 `import`（`boundary:check` 会检查）；所有定时器、监听和订阅都要在 `ctx.onDispose` 中回收。

### 工程约定

- 沙箱模块源码放 `examples/plugins/<ID>/`：`manifest.json`、`main.ts`、`ui/<视图ID>.tsx|ts`、`README.md`、`plugin-<ID>.test.ts`，有第三方依赖时附 `THIRD_PARTY_NOTICES.txt`。纯逻辑放 `model.ts` 等独立模块，便于单测和复用为能力。
- 受信模块按垂直业务目录放在 `packages/workbench/src/<业务>/`，入口为 `contribution.ts`，在 `tanoFactoryModuleLoaders` 中登记动态导入。
- 只使用公开导出；禁止跨包深层导入（`@tano/<pkg>/src/...`）。
- 出厂沙箱模块的包必须有固定摘要：构建产物 `packages/workbench/src/plugins/<id>/bundle.tano-plugin.json` 生成后运行 `npm run distro:digests`（或在构建脚本末尾调用 `updateDistroDigests()`），并在发行版条目的 `sandboxLoader` 中传入 `expectedDigest`；`npm run distro:digests:check` 与 `capability-bridge.test.ts` 会拦截缺失或过期的摘要。
- 同一能力名只能由一个模块提供（同一模块热替换时重复登记除外），命名前先在发行版清单中检索是否已被占用。
- 大体积沙箱模块仿照 `scripts/build/build-excalidraw.mjs` 新增 `npm run plugin:<id>` 构建脚本；带 `tsconfig.json` 的加入根 `package.json` 的 `typecheck:plugins`。
- 清单填写 `engines.tano`、`platforms`、`activationEvents`（能按需激活就不要 `onStartup`）；权限最小化，并在 README 中逐项说明理由。
- 新的宿主能力或协议字段先登记为 `dev` 特性（`packages/workbench/src/features.ts`，见 `docs/development/feature-gating.md`）。

### 数据与安全不变量

- Markdown 是内容的唯一事实源。模块产出的内容必须落在普通工作区文件里；卸载模块不能让用户丢失内容。`storage` 只放设备偏好和缓存。
- 不在工作区根目录创建平台数据文件；沙箱模块不访问 `.tano/`。
- 写入必须先读取基线 hash，再用条件写入；冲突交给宿主，不重试可能已生效的写入。
- 用 `error.code` 处理错误，不解析中文消息。
- 密钥只走 `connections` 或系统凭据库，不放设置项。
- 许可证：只能复制或打包 MIT、Apache-2.0、BSD、0BSD、ISC 等宽松许可的代码，并在 `THIRD_PARTY_NOTICES.txt` 中附许可文本。GPL、AGPL、CPAL 项目只能参考行为与交互。2026-12-11 核实属于后者的有：SilentVoid13/Templater、phibr0/obsidian-charts、community-archive/obsidian-zotero-integration、community-archive/obsidian-kanban、hediet/vscode-drawio、zotero/citeproc-js。动手前再核实一次。

### 界面与交互

- 界面文字默认简体中文。
- 风格：现代简约、视觉克制。层次靠字号、字重和留白，少用边框、分割线和色块。颜色、圆角、字体使用宿主主题变量；在浅色、深色以及至少一个第三方主题（如 `examples/plugins/theme-paper`）下自查。
- 所有操作键盘可达；图标按钮有悬停提示；当前状态可见；按钮放在其作用范围对应的那一行；避免多层下拉。
- 简单交互用宿主的 `ui.pick / prompt / confirm / toast`；标签页标题与操作用 `views.setHeader`，低频操作放进 `group`。
- 状态用图标表达，不在按钮或折叠项后附加浅灰色说明文字。

### 不要做的事

- 不越出任务范围修改宿主、协议或 SDK（F0、M1–M3 本身就是宿主任务，范围以提示词为准）。发现缺口时，先用可行的降级方案完成，再把缺口写进 README 的「已知限制」和报告。
- 不伪造宿主没有的能力，例如用轮询 `documents.changed` 模拟“保存时触发”，这会造成写入循环。
- 不运行全量 `npm run check`，除非改动涉及共享包；按改动选择针对性检查。

### 验证与交付

- 单测：`npx vitest run <模块目录>`，覆盖纯逻辑、边界输入、UTF-16 偏移、卸载与重载。
- 沙箱包：`npm run plugin -- pack ...`（或专用构建脚本）后执行 `npm run plugin -- verify <包路径>`；`npm run typecheck:plugins`。
- 受信模块：`npm run boundary:check`、相关 `kernel-host/factory/*.test.ts`（尤其 `unload-regression.test.ts`）。
- 有界面时在浏览器演示（`npm run dev`）中实际操作一遍，可行时补 `tests/e2e` 用例；截图保存到 `artifacts/plugins/<id>/`。
- 按 Conventional Commit 提交，纯目录移动与行为改动分开提交。
- 最终报告：改动文件、执行域及理由、`requires` / `provides`、权限及理由、卸载降级行为、AUTP 可见性、swap 与回滚验收结果、包体积、已知限制与缺口。

---

## F0 发行版清单统一与模块能力

其余所有任务的前置。目标是让“出厂模块”只有一个登记处，并且任何模块都能声明和使用能力。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「现状与缺口」「公共约定」。本任务是宿主任务，可以修改 kernel-host、协议与 SDK。

## 背景
ADR 0002 的目标是“内核之外皆模块”，D5 规定发行版清单条目包含 loader、origin、domain 等字段。现状：
- DistroModuleEntry 没有 domain、provides、沙箱包加载器，清单里的 13 个模块全是受信域。
- 出厂沙箱模块分散在三处：kernel-host/agent-chat（agent.chat 种子）、plugins/system.ts（Word、演示文稿系统插件）、plugins/catalog/plugin-catalog.ts（Excalidraw、对象插件）。
- 出厂受信模块只有 tano.assistant 通过特判声明 provides；shell/contributions/types.ts 的 services 贡献点是写死的类型联合。
- 沙箱模块的 Plugin V2 services 会转译为内核能力（见 plugins/runtime/kernel-plugin-bridge.ts），但受信模块无法调用，反之亦然。

## 任务
1. 扩展 DistroModuleEntry：增加 domain（trusted | sandboxed）、provides、enabledByDefault，以及沙箱模块的包加载器（懒加载 bundle，计算并锁定内容摘要）。更新 validateDistroManifest 与测试，保持现有条目行为不变。
2. 把 agent.chat、word-preview、presentation-preview、excalidraw 迁入 tanoWorkbenchDistroManifest，作为 origin: factory、domain: sandboxed 的条目。保留它们现有的用户可见行为：系统插件仍默认启用、可停用不可卸载；Excalidraw 仍按需启用；agent.chat 仍默认关闭。已有用户的启用状态和授权做一次幂等迁移，不重复弹出审批。迁移完成后删除 plugins/system.ts 中的重复登记，plugin-catalog.ts 只保留社区与对象插件的展示数据，或改为从发行版清单派生。
3. 模块级能力：
   - 受信模块可以在 contribution 定义中声明 provides，并在激活作用域内登记实现；移除 tano.assistant 的特判，改用通用机制。
   - 制定能力命名规范并写进 ADR 0002 的附录：例如 <领域>.<名词>，沙箱模块的 Plugin V2 services 映射为 tano.service.<模块ID>.<服务名>，说明二者如何对应。
   - 受信 ↔ 沙箱桥：受信模块可以通过可选 requires 调用沙箱模块的 services（经宿主总线、带超时和大小上限、提供者缺席时返回明确错误码）；沙箱模块可以通过 usesServices 调用受信模块声明为对沙箱开放的能力。默认不对沙箱开放，需要提供者显式标注，并进入审批摘要。
4. 市场界面：「内置插件」分区改为从发行版清单读取出厂沙箱模块，显示启用开关；出厂受信模块在「设置 → 功能模块」中显示开关（若该页已存在则复用）。
5. 文档：更新 ADR 0002（状态与附录）、docs/plugins/plugins.md 中系统插件一节、本提示词文档的「现状与缺口」。

## 验收
- distro-manifest*.test.ts、modules.test.ts、unload-regression.test.ts 通过，并新增：沙箱出厂条目加载与卸载、能力桥调用成功、提供者缺席、超时、未开放能力被拒绝。
- 升级迁移测试：旧版启用了 Word 预览、Excalidraw 的用户，升级后状态与授权不变。
- 浏览器演示：逐个停用再启用出厂模块，工作区文件不变，其他模块不报错。
- 冷启动中位数回退不超过 10%（ADR 0002 D5 的门禁）。
```

## M1 编辑器输入规则与中文输入

把编辑器里写死的中文输入映射拆成“编辑器提供输入规则能力 + 规则模块提供数据”。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 背景
- packages/editor/src/core/clipboard/chinese-input.ts：chineseSyntaxOptions（行首 》→引用、1。→有序列表、···→代码块、【【→[[、空行 、→/ 块菜单）与 chineseInputOptions（中文标点映射为半角等）。两张表本身就是“输入 → 输出 + 生效条件”的数据。
- packages/editor/src/plugins/chinese-input.ts：在 ProseMirror handleTextInput、输入法合成与 beforeinput 中同步执行，处理撤销合并和代码、公式、链接上下文。
- packages/workbench/src/settings/registry/builtin/editor.ts：设置项 editor.chineseInput.*。
- 中英文自动间距（auto-spacing.ts、text-spacing.ts）不在本任务范围，保持在 tano.editor.markdown 内。

## 设计
1. 能力：tano.editor.markdown 提供 editor.input-rules。规则是纯数据，编辑器同步执行，所以提供规则的模块不需要在按键路径上运行代码，受信和沙箱模块都可以提供。
2. 规则格式（同时作为 Plugin V2 清单字段 inputRules，可按实现调整，在报告中说明理由）：
   { id, label, input, output, scope: 'anywhere' | 'lineStart' | 'emptyBlock', editors?: ('rich' | 'source')[], pairWith?: string, defaultEnabled?: boolean, group?: string }
   限制：每模块最多 64 条；input、output 为 1–8 个字符；不支持正则；output 不含换行。在 packages/protocol/src/plugins/extensions.ts 与 manifest.schema.json 中加校验和单测。
3. 新建出厂模块 tano.editor.chinese-input（沙箱域即可，内容只是规则数据），把两张表原样迁移成规则，默认开关与现在一致，按 F0 的方式登记到发行版清单，默认启用。
4. 编辑器：重构 chinese-input.ts，从“当前已启用模块提供的规则”读取，不再直接引用常量数组。合成事件、撤销合并（映射与输入为同一步撤销）、代码/公式/行内代码/链接内不触发、只读不触发等行为必须完全保留。
5. 冲突：多个模块声明相同 input 且范围重叠时全部不触发，在模块详情中显示冲突原因（参照插件快捷键冲突的处理）。
6. 设置：每条规则由宿主根据声明自动生成开关（按 group 分组）。对 editor.chineseInput.* 做一次幂等迁移，旧键只读保留一个版本周期；设置搜索仍能用“中文输入 标点 输入法”找到。
7. Agent：规则模块是声明式数据，验证 agent.suite 能读取、增加一条规则并 swap 生效，提交非法规则时被预检拒绝。
8. 特性开关 dev；关闭时行为与现在完全一致。文档：plugin-api.md 增加 inputRules 一节。

## 参考
Yaozhuwa/easy-typing-obsidian（MIT）：参考其自定义转换规则的配置形式。

## 验收
- 现有测试原样通过：chinese-input.test.ts、views/editor-chinese-input.test.ts、plugins/source/markdown-autocomplete.test.ts。
- 新增：清单校验、两模块冲突、停用规则模块后规则全部失效且自动间距不受影响、设置迁移幂等、卸载重载。
- 浏览器演示中用中文输入法验证行首 》、【【、、 打开块菜单、中文逗号映射，每次映射只占一步撤销。
```

## M2 `tano.git`：Git 与同步模块

Git 曾经是插件，后来收回为“系统功能”，但没有成为出厂模块。本任务把它变成一个可卸载的受信模块。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 背景
- docs/architecture/git.md、docs/architecture/git-sync.md：Git 状态、差异、历史与同步的行为契约（身份清单协调、与云端同步互斥、提交前保存草稿、系统 SSH 与 Credential Manager 认证、不写冲突标记等）。这些行为必须完全保留。
- 原生实现：crates/tano-native/src/workspace/git.rs、crates/tano-native/src/ssh/remote/remote_git.rs、crates/tano-native/src/plugins/native.rs（沙箱侧 native.invoke('git.status' | 'git.diff' | 'git.log')）。
- “Git 与同步”界面在本仓库只剩 i18n 词条（搜索“Git 与同步”“启用 Git 并同步”）。先确认界面实际所在（可能在 Tano-cloud 的私有覆盖层）。若在私有仓库，本任务只做公共 Core 侧的模块与能力，界面迁移列为 Tano-cloud 的后续事项并写清接口。

## 为什么是受信域
需要原生 Git 写操作、系统认证，并读写 .tano/identities.json 等工作区契约数据（满足执行域规则第 3、4 条）。

## 任务
1. 新建出厂受信模块 tano.git（目录 packages/workbench/src/git/，入口 contribution.ts），平台 desktop，登记到发行版清单。
2. 提供能力：
   - git.query：status、diff、log，只读。对沙箱开放（替代现在直接挂在 native 命令表上的 git.* 只读查询；沙箱侧 native.invoke('git.*') 保持兼容，内部改为调用此能力）。
   - sync.backend：同步后端接口（启用、停用、立即同步、状态、冲突列表）。外壳的“工作区同步”入口通过可选 requires 使用它；同一工作区只允许一个同步后端的互斥规则由外壳仲裁。不对沙箱开放。
3. 界面与命令：“Git 与同步”面板、状态栏或顶栏状态、命令中心命令全部作为该模块的贡献登记；高阶动作（立即同步、查看某文件差异）注册为命令，并接入 AUTP，“启用同步”“停用同步”标注 confirm 风险。
4. Agent：assistantTools 提供只读 git_status、git_diff、git_log；“立即同步”提供为 write 工具，走提案确认。
5. 卸载降级：停止 30 秒轮询与所有监听，隐藏面板和入口；已有本地提交和远端配置不变；工作区可正常编辑。重新加载后从仓库状态重建。
6. 移动端、浏览器、在线工作区不加载此模块（platforms 与特性开关），保持现有提示文案。
7. 文档：更新 git.md 与 git-sync.md，说明 Git 由 tano.git 模块提供、可停用、停用后的行为。

## 验收
- 现有 Rust 测试与相关前端测试通过；新增模块加载、卸载、重载测试和能力桥测试（沙箱模块经 git.query 读取状态）。
- Windows 本地验收：启用同步、立即同步、制造冲突后暂停、停用模块再启用，工作区文件与 .git 状态不受模块启停影响。
```

## M3 `tano.import`：导入管线与来源模块

导入是典型的长尾需求：用户总会要一个没做过的平台（语雀、飞书、思源、Logseq、Bear……）。本任务把导入拆成“管线 + 来源”，让新来源可以由社区或 Agent 以沙箱模块提供。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 背景
- 现有实现：packages/workbench/src/workspace/workspace-import.ts、workspace/components/ImportAccountStep.vue、account-import/（service.ts、native.ts、thrift.ts）、documents/io/document-import.ts、crates/tano-native/src/import/。
- 行为契约：docs/features/account-import.zh.md（“连接账号 → 选择内容 → 预览 → 保存为 Markdown”，确认前不写工作区，同名文件按既有规则处理）。
- 沙箱限制：attachments.write 单次 400 KiB；connections 只支持 Bearer/API Key 与 PKCE 公共客户端，不支持 OAuth 1.0a（Evernote、Trello）与 Thrift。

## 设计
1. 出厂受信模块 tano.import（管线）：拥有导入向导界面、预览、确认、落盘、同名处理、大附件写入，以及原生连接与 OAuth。它提供：
   - import.pipeline：其他模块和 Agent 发起一次导入（来源 ID + 输入），返回预览；确认后由管线落盘。对沙箱开放调用预览，落盘仍需用户确认。
   - 来源注册点：来源模块 provides import.source，声明 { id, label, icon, inputs: 文件扩展名 | 文件夹 | 连接, connection?: 管线内置连接 ID }，实现 convert(input) → { documents: [{ path, markdown }], attachments: [{ path, bytes 或 管线句柄 }], warnings }。转换是纯函数，不直接写工作区，所以沙箱来源也能处理大附件。
2. 把现有平台拆成来源模块：
   - 文件类（Obsidian 库或 ZIP、Notion 导出 ZIP、印象笔记 ENEX、Markdown 文件夹、Word/HTML 文档）：沙箱域出厂模块，每个一个或按格式族分组，登记到发行版清单，默认启用。
   - 账号类（Notion、Confluence、Evernote、Trello、Roam、Asana、Workflowy、Jira、Monday、Quip、Google Docs）：认证与网络留在管线的原生连接中（OAuth 1.0a、Thrift 只能在受信域）；数据到达后的“平台 JSON → Markdown”转换拆成来源模块或管线内的纯函数，能拆到沙箱的尽量拆。
3. 可选依赖：管线 requires optional typeset.format（P1 提供），预览页提供“导入后整理排版”选项；提供者缺席时隐藏该选项。
4. 示范新来源：新增一个现在没有的文件类来源（建议语雀导出或思源 .sy.zip，先核实导出格式与许可），只用公开能力实现，作为社区来源模块的样板，README 写成教程。
5. Agent：assistantTools 提供 preview_import（read）与 run_import（write，走提案确认）；Agent 可以基于样板生成新的来源模块并 stage 试跑。
6. 卸载降级：卸载 tano.import 后隐藏导入入口，来源模块因缺少依赖进入未激活状态且不报错；卸载某个来源只影响该来源。
7. 迁移顺序：先纯移动（目录重组）单独提交，再提交行为改动。现有导入行为、文案与测试保持不变。

## 参考
obsidianmd/obsidian-importer（MIT）：单插件多格式的转换器组织方式、各平台导出格式的解析细节（ENEX、Notion 导出、Bear 等）。

## 验收
- 现有导入测试（account-import/service.test.ts、workspace-import.test.ts、document-import.test.ts 及 Rust import 测试）通过。
- 新增：来源注册与注销、沙箱来源处理超过 400 KiB 附件、同名冲突、预览后取消不写任何文件、可选 typeset 缺席与存在两种情况。
- 浏览器与 Windows 桌面各走一遍文件导入；账号导入至少用一个平台的模拟服务验收。
```

## P1 `typeset` 排版整理

对应 Obsidian 的 Linter。它不在按键路径上，所以是沙箱模块；它的格式化能力会被导入管线和助手复用。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 模块定位
- 执行域：沙箱。登记为出厂模块，默认不启用（用户在市场中开启）。
- provides：typeset.format（Plugin V2 services 中的 format）：输入 { text, rules?, range? }，输出 { text, changes: [{ from, to, rule }] }，纯函数。tano.import（M3）与助手会通过可选依赖调用它。
- requires（可选）：editor.input-rules 的只读规则列表，用于避免与输入时映射的规则冲突；缺席时忽略。
- 卸载降级：命令、菜单和装饰全部移除，文档不受影响。

## 目标
按可配置规则整理 Markdown 中文排版，支持当前文档、选区和整个文件夹，每次整理都可预览和撤销。

## 参考实现（动手前核实许可证）
- platers/obsidian-linter（MIT）：规则拆分、规则开关设置页、忽略区域处理。
- zhlint-project/zhlint（MIT）：中文标点、全半角、中英混排规则最完整的参考，可评估直接作为依赖（关注体积与浏览器兼容）。
- vinta/pangu.js（MIT）：中英文间距。
- sparanoid/chinese-copywriting-guidelines（MIT）：规则依据，用来写测试用例。
- 编辑器的中英文间距规则在 packages/editor/src/core/clipboard/text-spacing.ts。typeset 的间距判定必须与它一致：优先通过 @tano/editor 已声明的导出复用；没有合适导出就移植，并把它的测试用例搬过来做一致性测试。不要深层导入 src。

## 规则（MVP，每条可单独开关）
1. 中文与英文、数字之间加空格（与编辑器一致）。
2. 中文语境用全角标点，英文语境保留半角；小数点、时间冒号等不改。
3. 去除重复标点（可配置保留）、全角字符间多余空格。
4. 去除行尾空格、压缩连续空行、文件末尾保留一个换行。
5. 标题前后各一个空行；无序列表标记统一（可选）。
6. 可选：frontmatter 键名排序（默认关闭），不改值。
全部规则跳过：frontmatter（第 6 条除外）、围栏代码块、行内代码、公式、链接 URL、HTML 块、wiki 链接目标。

## 入口
- 命令「整理当前文档」：ui.confirm 展示按规则分类的修改数，确认后一次写入，成为一个撤销步骤；超过 100 处修改时用 documents.write 整篇写入（仍携带基线）。进入文档菜单与文件右键菜单（menus: ["document", "file"]），给一个不冲突的默认快捷键。
- 命令「整理选区」：editor.active() 取选区，editor.replaceSelection 回写。
- 命令「整理文件夹」：ui.pick 选文件夹前缀，扫描后在标签页中列出预览（文件、修改数、可展开对比），确认后逐篇 read → edit；冲突、只读、跳过的文档单独列出，不重试。只从命令中心进入。
- 第二里程碑（可选）：检查模式，用 editor.setDecorations 标出问题，点击绑定“修复此处”命令。
- assistantTools：format_text（read，返回整理结果不写入）、format_document（write，走提案确认）。

## 设置
settingsSchema：每条规则开关（scope: user）、忽略的文件夹前缀（string-list，scope: workspace）、专有名词白名单（string-list，例如 iPhone、GitHub）。

## 明确不做
- 保存时自动整理：宿主没有保存钩子，不要用 documents.changed 模拟。写进已知限制。
- 输入时实时修正：这是 M1 输入规则与编辑器自动间距的职责。

## 验收
- 单测：每条规则、忽略区域、emoji 代理对、CRLF、幂等（整理两次结果相同）、与 text-spacing 的一致性。
- 能力测试：另一个模块通过 services 调用 typeset.format。
- 浏览器演示：整理后 Ctrl+Z 一步撤销；外部同时修改时不丢内容；卸载后重载。
- 公共约定中的 AUTP 与 swap 验收。
```

## P2 `mind-map` 思维导图

中文用户里热度很高。先做只读渲染，再做可编辑的导图文件；导图内容始终是普通 Markdown 大纲。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 模块定位
- 执行域：沙箱。登记为出厂模块，默认不启用。
- provides：mindmap.render：输入 Markdown 大纲，输出 SVG 字符串，供助手、导出和其他模块使用（例如助手把会议纪要生成导图图片）。
- 卸载降级：markmap / mindmap 代码块回退为普通代码块显示；.mindmap.md 文件用 Markdown 打开仍是可读的列表。

## 参考实现（动手前核实许可证）
- markmap/markmap（MIT）：Markdown → 导图的解析与渲染，里程碑 1 的主依赖。
- wanglin2/mind-map（simple-mind-map，MIT，中文社区最流行的 Web 导图库）：里程碑 2 的编辑器候选，参考其节点编辑、快捷键（Tab 子节点、Enter 同级）、主题与导出。
- lynchjames/obsidian-mind-map（MIT，较久未维护）：“当前笔记以导图预览”的交互。
- mermaid 是宿主保留的代码块语言，不能接管 mermaid 的 mindmap 语法。

## 里程碑 1：只读渲染
1. codeBlockRenderers 接管 markmap 与 mindmap：围栏内是 Markdown 大纲，渲染为可折叠导图，高度有上限，超出可在块内平移缩放。
2. 命令「以导图查看当前文档」：打开 location: "tab"、layout: "fill" 视图，把当前文档的标题层级（及标题下的列表）渲染成导图；订阅 documents.changed 刷新并合并抖动。setHeader 提供适应窗口、展开全部、折叠全部，导出 SVG/PNG 放进 group。
3. 节点文字与连线颜色取自主题变量，浅色深色都清晰。

## 里程碑 2：可编辑导图文件
1. fileHandlers 声明 .mindmap.md（mode: "editor"），命令「新建导图」创建“未命名导图.mindmap.md”。
2. 文件格式：可选 frontmatter（布局、主题）+ 正文为一个根节点的嵌套无序列表。源码模式改列表，导图同步变化；导图中编辑则回写为列表。往返稳定：读入再写出不改变没动过的部分。
3. 编辑器用 simple-mind-map 或同等宽松许可库；评估体积（JSON 包 4 MiB，ZIP 包 16 MiB），超标就裁剪或改用 ZIP。
4. 保存：防抖后 read → write 携带基线；外部修改到达时合并（参考 examples/plugins/excalidraw/model.ts）。
5. 斜杠命令「/思维导图」插入 markmap 代码块模板。
6. 节点操作（新增子节点、同级节点、删除、折叠）注册为命令并接入 AUTP，让 Agent 可以在界面上编辑导图。

## 验收
- 单测：大纲 ↔ 节点树往返（空节点、行内格式、链接、emoji、深层嵌套）、外部修改合并、mindmap.render 输出。
- 浏览器演示：代码块渲染、整篇导图视图、.mindmap.md 编辑与撤销、明暗主题、卸载后降级。
- 报告包体积与 500 节点时的流畅度；公共约定中的 AUTP 与 swap 验收。
```

## P3 `zotero-citations` 文献引用

与「研究工作台」配套，把科研写作这条线补完整。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 模块定位
- 执行域：沙箱。登记为出厂模块，默认不启用。
- provides：
  - citations.lookup：按 citekey、DOI 或关键词查询文献元数据（CSL-JSON）。
  - citations.format：把 CSL-JSON 列表按指定样式格式化为参考文献文本。
  助手、研究工作台和其他写作类模块可以通过可选依赖使用。
- requires（可选）：研究工作台的对象类型 research.paper；缺席时隐藏“创建论文对象”。
- 卸载降级：[@citekey] 保持为普通文本，已生成的参考文献区保留。

## 参考实现（动手前核实许可证）
- hans/obsidian-citation-plugin（MIT）：从 BibTeX/CSL-JSON 读文献库、模糊搜索、插入引用、文献笔记模板。主要交互参考。
- retorquere/zotero-better-bibtex（MIT）：citekey 规则与导出格式。
- citation-js/citation-js（MIT）：BibTeX、CSL-JSON、RIS 解析。它的 CSL 输出插件依赖 citeproc-js，不能用。
- zotero/citeproc-js 为 CPAL-1.0 / AGPL-3.0 双许可，不得打包；参考文献格式化自己实现精简格式器。
- community-archive/obsidian-zotero-integration 为 GPL-3.0，只参考交互。
- Zotero Web API v3：https://www.zotero.org/support/dev/web_api/v3/start

## 文献来源
1. Zotero 在线库：权限 connections，networkOrigins 为 https://api.zotero.org；用户在「服务连接与凭据」中填 API Key（Bearer）；用户 ID 或群组 ID 放 settingsSchema（不是密钥）。分页拉取并转换为 CSL-JSON。
2. 工作区文件：设置项指定工作区内的 .bib 或 .json 路径，attachments.read 分块读取解析。视图页眉 accept: ".bib,.json" 可从本机导入，用 attachments.write 存为工作区文件（单次 400 KiB 上限，超限提示用户自己放入工作区）。
3. 本机 Zotero（Better BibTeX 的 127.0.0.1:23119）：沙箱只允许公共 HTTPS，不可用。写进已知限制，并在报告中评估：是否值得由受信模块提供一个只读的本机 Zotero 能力（满足执行域规则第 3 条）。
4. 检索索引缓存在 storage（256 KiB 上限），超限只缓存检索字段或按需重新解析；不写 .tano/ 或工作区根目录。

## 功能
1. 斜杠命令「/引用」与命令「插入引用」（带快捷键）：ui.pick 模糊搜索（标题、作者、年份、citekey），插入 Pandoc 语法 [@citekey]，多选插入 [@a; @b]。
2. documentSidebar 视图「引用」：按出现顺序列出当前文档的引用及元数据，找不到的 citekey 单独标出。
3. 命令「生成参考文献」：在 <!-- tano:bibliography --> 与 <!-- /tano:bibliography --> 之间写入格式化列表，重复执行只替换标记之间的内容。至少支持 GB/T 7714-2015（顺序编码制）与 APA 7，覆盖期刊论文、会议论文、专著、学位论文、网页。
4. editor.setDecorations 给无法解析的 [@citekey] 加警示下划线。
5. 研究工作台联动：命令「为此文献创建论文对象」，用 objects.create 创建 research.paper（填 year、doi），按 doi 查询避免重复。先确认能否创建其他模块声明的对象类型，不能就写进缺口。
6. Agent：assistantContextProviders 提供 @文献（当前文档引用的元数据摘要）；assistantTools 提供 search_citations（read）、insert_citation（write）。

## 验收
- 单测：BibTeX 与 CSL-JSON 解析（中文作者、多作者、缺字段）、citekey 提取（不误伤邮箱和代码块）、两种样式输出快照、参考文献区幂等。
- 用模拟的 connections.request 测 Zotero 分页与错误码；能力测试：另一个模块调用 citations.format。
- 浏览器演示：本地 .bib 导入、插入引用、侧栏、生成参考文献、卸载降级；公共约定中的 AUTP 与 swap 验收。
```

## P4 `drawio` Draw.io 图表

与 Excalidraw 互补：一个手绘，一个画正式的流程图和架构图。风险在于编辑器体积大、默认依赖在线资源，所以先做可行性验证。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 模块定位
- 执行域：沙箱。登记为出厂模块，默认不启用（参照 Excalidraw 的登记方式）。
- provides：drawio.export：输入 mxfile XML，输出 SVG 或 PNG（base64），供助手和导出使用。
- 卸载降级：.drawio.md 用 Markdown 打开，图表 XML 保留在代码块中，可读可恢复。

## 参考实现（动手前核实许可证）
- jgraph/drawio（Apache-2.0）：官方编辑器，可打包。研究离线模式、embed 协议（postMessage 的 load / save / export）以及如何去掉在线依赖。
- zapthedingbat/drawio-obsidian（MIT）：在 Obsidian 中离线打包 draw.io 的做法，最直接的参考。
- maxGraph/maxGraph（Apache-2.0）：编辑器过大时的轻量渲染备选。
- hediet/vscode-drawio 为 GPL-3.0，只参考交互。
- examples/plugins/excalidraw 与 scripts/build/build-excalidraw.mjs：同类模块的完整实现，包括离线资源内联、第三方许可汇总、保存基线处理。

## 第一步：可行性验证（完成后先在报告中给出结论，再继续）
沙箱界面的 CSP 禁止网络请求与嵌套网络页面，不能用 embed.diagrams.net，必须把编辑器打包进模块。请验证：
1. 去掉云存储、插件市场、在线字体与统计后，编辑器 JS、CSS、图标与常用图形库（通用、流程图、UML、网络、云架构挑一部分）的总体积，能否放进 ZIP 包 16 MiB 上限。
2. 能否在 CSP 下运行（无 eval、无动态 script 注入，或能否改造）。
3. 能否只保留简体中文资源。
不满足时的备选：maxGraph 只读渲染 + 基础编辑（形状、连线、文字），或先只发布只读预览。写清方案与取舍再动手。

## 文件格式
- 可编辑：.drawio.md（fileHandlers mode: "editor"）。可选 frontmatter + 一个语言标记为 drawio 的围栏代码块，内容为未压缩的 mxfile XML；可选在其后附一张导出的 SVG 附件引用，便于其他 Markdown 工具查看。
- 只读预览：.drawio 附件（mode: "preview"，需 attachments.read），页眉提供「转换为可编辑图表」，用 documents.create 生成同名 .drawio.md，不改原文件。协议只接受单段预览后缀，.drawio.svg 无法单独注册（注册 .svg 会接管所有 SVG，不允许），改为提供命令「从 SVG 导入图表」：对 .svg 执行时检测是否嵌有 draw.io 数据，有则转换，否则提示。
- 命令「新建图表」，进入文件菜单与文档菜单。

## 编辑体验
- location: "tab"、layout: "fill"；setHeader 显示文件名与保存状态，导出 PNG/SVG 放进 group。
- 保存：编辑器 change 防抖后 read → write 携带基线；外部修改到达时，无未保存修改则重新加载，否则让用户选择（参照 excalidraw 的 model.ts）。
- 跟随宿主明暗主题，界面语言简体中文。
- draw.io 画布无法被 AUTP 的 DOM 编译覆盖：至少把“新建、保存、导出、转换”做成命令并接入 AUTP；在报告中评估是否需要 Level 2 领域 Provider 暴露图形结构。

## 验收
- 单测：.drawio.md 解析与生成往返、压缩 XML（deflate + base64）读取兼容、外部修改合并、drawio.export。
- 新增 npm run plugin:drawio 构建脚本并生成第三方许可汇总。
- 浏览器演示：新建、编辑、撤销、导出、重开恢复、附件预览与转换、卸载降级；报告包体积与首次打开耗时；公共约定中的 swap 验收。
```

## P5 `charts` 图表代码块

用代码块在文档里画图表，数据可以写在块内，也可以来自本文档的表格或工作区对象。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 模块定位
- 执行域：沙箱。登记为出厂模块，默认不启用。
- provides：charts.render：输入图表 spec（与代码块同一 schema 的 JSON）和数据，输出 SVG 或 PNG（base64）。examples/plugins/task-insights、助手生成的周报等都可以复用，而不是各自打包一份图表库。
- requires（可选）：对象查询（objects.read 能力）；缺席或无权限时 source.objects 给出明确提示。
- 卸载降级：chart 代码块回退为普通代码块，YAML 保留。

## 参考实现（动手前核实许可证）
- chartjs/Chart.js（MIT）：由 charts 打包，task-insights 通过可选服务复用。
- apache/echarts（Apache-2.0）：图表类型更多但体积大，只有 Chart.js 无法满足时才换，并在报告中给出体积对比。
- phibr0/obsidian-charts 为 AGPL-3.0，只参考代码块语法与“从表格生成图表”的交互。

## 代码块语法
围栏语言 chart，内容为 YAML（选宽松许可、体积小、能保留注释与顺序的库；先看仓库里是否已有可复用依赖）。设计一个对中文用户友好的 schema 写进 README，例如：
  type: bar | line | pie | doughnut | scatter | radar
  title: 标题
  labels: [一月, 二月, 三月]
  series:
    - name: 收入
      data: [12, 19, 3]
  source:            # 可选，替代 labels/series
    table: 第一个表格 | 标题文字
    objects: { type: event, groupBy: status, aggregate: count }
  options: { stacked: false, legend: bottom }
语法错误时在块内显示中文错误与行号，不白屏。

## 实现要点
1. codeBlockRenderers 声明 languages: ["chart"]（需 ui 权限），界面从 onState 拿到 { fileId, source, readonly }。
2. 块内数据直接渲染。source.table 与 source.objects 由 Worker 读取：界面 postMessage 请求，Worker 用 documents.read 或分页读完 objects.query 计算后推回；订阅 documents.changed / objects.changed 刷新并合并抖动。
3. 可视化编辑：块右上角编辑按钮打开小表单（类型、标题、系列、颜色），发 { type: 'codeBlock.updateSource', source } 回写，保留原有注释与字段顺序；只读时隐藏。编辑表单接入 AUTP。
4. 斜杠命令「/图表」插入示例块；命令「从光标处表格生成图表」读取 editor.active() 所在表格。
5. 配色取主题变量；中文字体跟随宿主；块内菜单导出 PNG。
6. 数据表（.table.json）不在文档 API 中，不能作为数据源，写进缺口；在报告中建议 tano.data-tables 是否应提供只读查询能力。
7. Agent：assistantTools 提供 render_chart（read，返回图片）与 insert_chart（write）。

## 验收
- 单测：schema 校验与错误定位、Markdown 表格解析（对齐、空单元格、千分位、百分号）、对象聚合、回写保留注释、charts.render。
- 能力测试：task-insights 或测试模块通过 services 调用 charts.render。
- 浏览器演示：三种数据源、编辑回写后 Ctrl+Z、明暗主题、只读文档、卸载降级；报告包体积；公共约定中的 swap 验收。
```

## P6 `periodic-notes` 周期笔记与快速捕获

模板引擎已内置；这个模块补 Periodic Notes 与 QuickAdd 的工作流，并作为“沙箱模块与出厂受信模块双向协作”的示范。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

## 模块定位
- 执行域：沙箱。登记为出厂模块，默认不启用。
- provides：
  - periodic.resolve：输入 { period: day | week | month | year, date, create?: boolean }，返回笔记 fileId（必要时按模板创建）。
  - periodic.capture：输入 { text, target? }，追加到今日笔记或指定目标。
- 与 tano.plans 双向可选：
  - plans 通过可选 requires 使用 periodic.resolve，在日历的某一天提供“打开当天笔记”（这需要 F0 的受信 ↔ 沙箱桥；本任务负责 plans 侧的小改动，入口在 periodic-notes 缺席时隐藏）。
  - periodic-notes 可选读取当天日程，在今日笔记模板中提供 {{agenda}} 变量；只能通过 plans 开放给沙箱的只读能力实现，没有就写进缺口。
- 卸载降级：命令、导航条消失；已有笔记不变；日历上的入口隐藏。

## 参考实现（动手前核实许可证）
- liamcain/obsidian-periodic-notes（MIT，较久未维护）：周期类型、文件夹与文件名格式、模板、前后导航。
- chhoumann/quickadd（MIT）：Capture 的配置项与交互。
- SilentVoid13/Templater 为 AGPL-3.0，只参考变量设计。

## 已有能力与限制
- 内置模板在 .tano/templates/，语法为 {{变量名}}（见 packages/workbench/src/workspace/demo/workspace-templates.ts 的 renderTemplate）。沙箱模块不能访问 .tano/。
- 处理方式：每种周期在设置中指定一个工作区内的普通 Markdown 文件作为模板（留空时用模块自带默认模板），变量语法与内置模板一致。在报告中建议：模板引擎是否应从工作台中拆为提供 templates.list / templates.render 的出厂模块（这正是“内核之外皆模块”下应该出现的能力），本任务不实现。

## 功能
1. 周期：日、周、月、年，可分别启用；设置文件夹、文件名格式（YYYY、MM、DD、ww、Q；周起始日可选周一或周日）、模板文件路径。
2. 命令「打开今日/本周/本月/本年笔记」（今日笔记给默认快捷键）：存在就打开，不存在就按模板创建后打开；同名文件已存在但不是周期笔记时不覆盖。
3. 模板变量：{{date}}、{{time}}、{{title}}、{{weekday}}、{{week}}、{{yesterday}}、{{tomorrow}}、{{date:YYYY年M月D日}}；未知变量原样保留。
4. 导航条：location: "documentHeader" 视图，只在周期笔记中显示（← 上一篇 · 今天 · 下一篇 →，以及跳到所在周、月），其他文档中不显示。导航按钮接入 AUTP。
5. 快速记录：命令「快速记录」（全局快捷键）用 ui.prompt 输入一行，追加到今日笔记指定标题下（默认“## 记录”，不存在则在末尾创建），可选时间戳“- 14:32 内容”。多个捕获目标（string-list：路径 + 标题）时先 ui.pick 选择。追加用 read → edit 携带基线。
6. Agent：assistantTools 提供 append_to_daily_note（write，参数 text、heading?）与 open_periodic_note（read，参数 period、offset）；assistantContextProviders 提供 @今日笔记（遵守 maxBytes 截断）。
7. 不改内置日历的其他行为，不重复实现任务管理。

## 验收
- 单测：文件名格式与周数（跨年周、两种周起始日）、模板变量、捕获插入位置（标题存在、不存在、末尾无换行）、同名非周期文件不覆盖。
- 能力测试：plans 侧通过桥调用 periodic.resolve；periodic-notes 停用时日历入口隐藏且不报错。
- 浏览器演示：四种周期创建与导航、快速记录、助手工具调用并确认；公共约定中的 AUTP 与 swap 验收。
```

## P7 现有示例迁入发行版

`examples/plugins/` 里已有一批能用的模块，但大多只是“可导入的示例”。本任务把它们打磨到出厂质量并登记进发行版清单。工作量较大，建议拆成两次派发：A 组代码模块，B 组外观模块。

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 已合并。

本次范围：<A 组：kanban、task-insights、github-importer、daily-report> 或 <B 组：theme-paper、theme-tide、theme-contrast、theme-layouts、material-icon-theme、vscode-icons>（派发时只保留一组）

## 目标
把上述模块打磨到出厂质量，并作为 origin: factory、domain: sandboxed 的条目登记到发行版清单（默认不启用），在市场「内置」分区中显示启用开关。

## 对每个模块逐项完成
1. 现状审计：先列出问题（清单字段、权限、能力、界面、测试、文档、许可），写进报告，再动手修改。
2. 模块定位：写明 requires / provides 与卸载降级行为。A 组至少考虑：
   - kanban：只支持 event 对象且自带 kanbanLane 属性。与 tano.plans 的任务模型核对，不一致时以内置模型为准；评估是否应改为通过 plans 开放的能力读写任务，而不是直接改对象属性。
   - task-insights：P5 完成后改为调用 charts.render，不再自带一份 Chart.js；P5 未完成则保持现状并在报告中注明。
   - github-importer：评估改造成 M3 的导入来源模块（provides import.source），保留现有的连接与预览行为。
   - daily-report：后台自动化只在在线工作区可用，platforms 如实声明，本地版不可用时有清楚提示；生成日报的逻辑作为能力提供给助手。
3. 清单：中文名称与描述面向普通用户；补 engines.tano、platforms、activationEvents；复核权限最小化。
4. 界面（A 组）：按「公共约定」逐项检查主题变量与明暗模式、第三方主题可读性、键盘操作、空状态、加载与错误状态、setHeader 的使用，以及 AUTP 可见性。
5. 外观（B 组）：浅色、深色、系统模式下检查对比度（正文至少 WCAG AA）；图标主题核对当前文件类型映射的覆盖率；material-icon-theme 的上游已迁移到 material-extensions/vscode-material-icon-theme，更新 upstream.json 与构建脚本中的地址并复核许可文件。外观模块是纯声明数据，验证 agent.suite 能读取并改一个颜色后 swap 生效。
6. 测试：补齐缺失的单测（kanban 目前没有）；能在浏览器演示中验收的都实际走一遍，截图保存到 artifacts/plugins/<id>/。
7. README 分为“给用户”（是什么、怎么用、权限、已知限制）和“给开发者”（构建、测试、能力接口）。
8. 有行为变化的模块升一个次版本号；不改模块 ID。

## 不做
不新增大功能；值得做的功能列进报告的“后续建议”。

## 验收
- 市场「内置」中可启用、停用；启用、授权、使用、停用、重新启用全流程通过，停用不影响工作区文件。
- npm run typecheck:plugins、各模块单测、npm run docs:check 通过。
```

---

# 第二阶段：宿主缺口补齐（2026-12-11）

M1–M3 与 P1–P7 完成后，各模块报告的缺口汇总如下。

## 无需处理（按设计或属于部署）

- 浏览器演示的附件服务只提供内置演示附件，不持久化新导入的二进制附件；导入大附件在浏览器中给出“请使用桌面版”的提示，这是既有契约。桌面端已实测完整落盘。
- 第三方平台的真实 OAuth 验收依赖部署方在 `import-oauth.json` 中配置自己的 Client ID / Secret，仓库不含密钥。端到端流程已用模拟服务验收；上线前由部署方逐平台实测。
- 助手工具单次返回 32 KiB 上限：大结果改走跨模块能力（64 KiB）或分页参数，这是宿主的安全限额，不扩大。

## 任务总览

| 序号 | 任务 | 改动范围 | 解除的模块缺口 |
| --- | --- | --- | --- |
| G1 | 沙箱视图接入 AUTP 语义树 | `ui-tree/providers/plugin-provider.ts`、代码块与文档槽位宿主 | mind-map、charts、periodic-notes 的界面对 Agent 不可见 |
| G2 | 编辑器扩展点的懒激活与卸载重绘 | 协议 `activationEvents`、`MarkdownEditor.vue` | mind-map、charts 只能 `onStartup`；停用后代码块不重绘 |
| G3 | 文档写入支持创建父目录 | 协议与 SDK `documents.create`、文档能力实现 | periodic-notes 自定义目录不存在时失败 |
| G4 | `tano.templates` 模板模块 | `workspace/demo/workspace-templates.ts` 等 | 沙箱模块无法使用 `.tano/templates/` |
| G5 | `tano.data-tables` 提供只读查询能力 | `data-tables/` | charts 等无法使用数据表作数据源 |

G1–G5 互相独立，可以并行。共享文件：G2 与 G3 都会改 `packages/protocol/src/plugins/extensions.ts` 与 `manifest.schema.json`，后合并的一方需要手动合并；G3 与 G4 都会小改 periodic-notes，G2 与 G5 都会小改 charts。

## G1 沙箱视图接入 AUTP 语义树

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」与 docs/architecture/agent-ui-tree-protocol.md。本任务是宿主任务。

## 背景
沙箱视图运行在双层 opaque-origin iframe 中，宿主的 Level 0 DOM 编译器无法穿透。插件已经可以通过 tano.views.registerUiTreeProvider（Level 2）上报节点树与动作，但宿主只在部分位置挂载这些子树：
- charts 实测（charts-browser.spec.mjs）：ui.inspect 只看到外层 .tano-plugin-code-block 容器与「源码」按钮，iframe 内控件不可见（hostCanSeeInnerControl === false）。
- periodic-notes 的 documentHeader 导航条已注册 provider 并带 data-autp-id，但宿主未把 documentHeader / documentFooter 槽位纳入 ui.inspect 聚合。
- mind-map 已通过 registerUiTreeProvider 上报节点与编辑动作，需要确认代码块与标签页两种位置都能被查询和操作。

## 任务
1. 在 packages/workbench/src/ui-tree/providers/plugin-provider.ts 中，把插件 Level 2 子树挂载到它实际所在的宿主位置：tab、sidebar、documentSidebar、documentHeader、documentFooter，以及文档流中的每个代码块实例（按 fileId + 代码块位置区分，多个同语言代码块不能串）。
2. 动作调用（ui.act）路由回对应插件实例；插件节点保持命名空间隔离与 untrustedSource 标记，confirm / destructive 风险由宿主执行，插件不能降级风险。
3. 插件停用、热替换、切换文档、代码块被删除时，对应子树同步撤回，不留悬空节点。
4. 不尝试让宿主编译器穿透 iframe DOM；Level 2 是唯一通道。在 plugin-api.md 中写明：沙箱界面要让 Agent 可见，必须注册 UI 树提供者。

## 验收
- 扩展 providers.test.ts：各槽位与代码块实例的挂载、撤回、动作路由、风险不可降级。
- 把 charts-browser.spec.mjs 的 hostCanSeeInnerControl 断言改为期望可见；periodic-notes 导航按钮、mind-map 节点能被 ui.query 找到并经 ui.act 操作。
```

## G2 编辑器扩展点的懒激活与卸载重绘

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务是宿主任务。

## 背景
- 协议 activationEvents（packages/protocol/src/plugins/extensions.ts）支持 onStartup / onCommand / onView / onFile / onAssistantTool 等，但没有代码块与斜杠命令触发的事件。codeBlockRenderers 与 slashCommands 只在插件运行时生效，所以 mind-map、charts 只能声明 onStartup。
- packages/editor/src/views/MarkdownEditor.vue 中 watch(() => props.codeBlockRenderers) 只派发一个 docChanged === false 的空事务；停用 charts 后，已打开文档里的代码块 NodeView 要切换文档或编辑后才重绘为普通代码块。

## 任务
1. 新增 activationEvents：onCodeBlock:<语言> 与 onSlashCommand:<id>。宿主根据清单静态声明登记渲染器占位与斜杠菜单项；文档中首次出现该语言代码块、或用户选中该斜杠命令时唤醒插件，唤醒期间代码块显示加载占位，不白屏、不改动源码。更新协议校验、manifest.schema.json、plugin-api.md。
2. MarkdownEditor：渲染器集合变化（注册、注销、热替换）时，强制重建受影响语言的代码块 NodeView。只重建受影响语言，不重建整篇文档，不产生撤销步骤，不改变文档内容和选区。
3. 把 mind-map、charts 的清单改为 onCodeBlock + onSlashCommand + 已有命令事件，去掉 onStartup，并重新生成固定摘要（npm run distro:digests）。

## 验收
- 协议校验单测；编辑器单测覆盖注销后立即回退为普通代码块、重新注册后立即恢复渲染、撤销栈不变。
- 浏览器演示：启用 charts 但不打开含 chart 块的文档时插件不激活；打开后自动激活并渲染；停用后已打开文档立即回退。
```

## G3 文档写入支持创建父目录

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务是宿主任务。

## 背景
tano.documents.create(path, content) 在父目录不存在时抛错（DemoAdapter、LocalAdapter 均如此），SDK 也没有 documents.createFolder。periodic-notes 因此只能默认写到工作区根目录，自定义子目录缺失时只能提示用户手动创建。

## 任务
1. 给 documents.create 增加可选参数 { createParents?: boolean }（默认 false，保持现有行为）。为 true 时宿主在同一次操作中创建缺失的父目录。
2. 约束：父目录同样受 pathScopes 限制；不能创建 .tano/ 下或工作区外的目录；不跟随符号链接；路径校验与现有 create 一致；目录深度设合理上限。
3. 服务器自动化 API（TanoAutomationApi）同步支持；所有宿主适配器（浏览器演示、本地桌面、在线、SSH 远程）都要实现或明确拒绝并返回结构化错误码。
4. 更新 plugin-api.md、SDK 类型；periodic-notes 改为 createParents: true，移除“请手动创建目录”的提示路径，版本号升一个次版本并重新生成固定摘要。

## 验收
- 适配器单测：多级父目录创建、已存在目录、pathScopes 越界、.tano/ 拒绝、符号链接拒绝。
- periodic-notes 测试：自定义多级目录首次创建成功。
```

## G4 `tano.templates` 模板模块

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 的能力桥。

## 背景
模板加载与渲染在工作台内部（packages/workbench/src/workspace/demo/workspace-templates.ts、template-catalog.ts、builtin-templates.ts，工作区模板存放在 .tano/templates/，语法 {{变量}}）。沙箱模块不能访问 .tano/，所以 periodic-notes 只能让用户另外指定普通 Markdown 文件作模板。

## 设计
1. 新建出厂受信模块 tano.templates（读写 .tano/ 契约数据，属于执行域规则第 4 条），登记到发行版清单。把模板加载、渲染与模板库界面的归属移入该模块的垂直目录（先单独提交纯移动，再提交行为改动）；新建文档菜单、模板库等现有入口改为该模块的贡献。
2. 提供两项对沙箱开放的只读能力：
   - templates.list：返回 { id, name, shape, source: builtin | workspace, variables } 列表，不暴露 .tano/ 路径或原始文件。
   - templates.render：输入 { templateId?, content?, variables }，返回渲染结果。内置日期类变量（date、time、weekday、week、yesterday、tomorrow、date:格式），并提供变量提供者注册点，让其他模块扩展变量。
   approvalSummary 写明“只读列出与渲染工作区模板”。
3. periodic-notes 以 optional requires 使用这两项能力：存在时设置中可直接选用工作区模板；不存在时退回普通 Markdown 文件与自带默认模板。变量语法保持一致，把 periodic-notes 自带的变量渲染改为优先调用 templates.render。
4. 卸载降级：模板库与“从模板新建”入口隐藏，.tano/templates/ 文件不变；periodic-notes 自动降级。
5. 注意：模板库界面（TemplateLibrary.vue、TemplateThumbnail.vue）近期有改动，迁移时保留其现有行为与测试。

## 验收
- 现有模板测试（workspace-templates.test.ts、template-catalog.test.ts、TemplateLibrary.test.ts）原样通过。
- 新增：能力桥调用 list / render、未开放能力被拒绝、卸载降级、periodic-notes 两种路径。
```

## G5 `tano.data-tables` 提供只读查询能力

```text
你在 Tano 仓库工作。先完整阅读 docs/plugins/first-party-plugin-prompts.md 的「架构前提」「公共约定」。本任务依赖 F0 的能力桥。

## 背景
.table.json 数据表不在插件文档 API 中，charts 无法以数据表作为数据源，助手与分析类模块也只能绕路。

## 任务
1. 出厂受信模块 tano.data-tables 提供能力 data-tables.query，对沙箱开放（approvalSummary：“只读查询工作区数据表的列结构与行记录”）：
   - 输入 { fileId 或 path, viewId?, columns?, filters?, sort?, limit?, cursor? }，输出 { columns: [{ id, name, type }], rows, nextCursor? }。
   - 遵守调用方的 pathScopes；公式列返回计算结果；单次返回不超过能力桥 64 KiB 上限，超出时分页。
   - 另提供 data-tables.list（列出可见数据表的 id、路径、名称）。
2. charts 的 source 增加 table: { dataTable: 路径或 ID, view?, groupBy, aggregate }，以 optional requires 使用该能力；提供者缺席时给出明确提示。更新 charts README、版本号与固定摘要。
3. 同页助手若已有数据表查询工具，评估改为复用该能力，避免两套实现。

## 验收
- 单测：分页、筛选、排序、公式列、pathScopes 越界拒绝、负载上限。
- charts 浏览器演示：以数据表为数据源渲染，修改数据表后图表刷新；停用 tano.data-tables 后图表显示提示而不报错。
```
