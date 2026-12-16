# ADR 0002：全插件化目标形态（内核之外皆模块）

> SPDX-License-Identifier: Apache-2.0

| 项 | 内容 |
| --- | --- |
| 状态 | 已收口（2026-12-16 核实；M1–M7、F0、第一方模块 M1–M3 与 P1–P3/P5–P7、宿主缺口 G1–G5 及浏览器/桌面端冷启动取证均已完成：外壳含 `composables/` 全隔离、客户端单一内核启动路径、`agentKernel` 开关移除、插件与模块单一运行态、17 受信 + 26 沙箱出厂模块统一发行版清单、通用模块 `provides` 及受信 ↔ 沙箱能力桥；仅余 D6 兼容代理待 `Tano-cloud` 迁移并满一个 Core 次版本周期后按计划移除） |
| 范围 | 公共 Core（`Tano`）；`Tano-cloud` 作为消费方与协作适配方遵循本契约 |
| 关系 | 延伸 [ADR 0001：Agent-Native 软件内核](agent-native-kernel.md)，细化并取代其与全插件化目标冲突的过渡表述；后续“通用工作台底座”方向见 [ADR 0003](workbench-platform.md)（已接受） |

## 背景

ADR 0001 已落地零依赖微内核 `packages/kernel`、沙箱域执行器、自举工具链 `agent.suite`、`agent.chat` 沙箱种子以及工作台贡献注册表。但截至 M1 完成时，出厂发行版仍存在结构性耦合：

1. 外壳 `tano.workbench`（`shell/use-workbench.ts`、`App.vue`、`stores/workspace.ts`、`shell/workbench-async-components.ts`）仍直接 `import` 助手、计划、邮箱、数据表、对象、插件、SSH、修订建议与更新等业务的 store 和组件。
2. 出厂模块列表写死在 `shell/contributions/factory.ts`，10 个出厂模块主要只注册了界面入口，业务状态与定时任务仍寄生在外壳生命周期中。
3. Plugin V2 与内核模块仍是两套 manifest、两套审批与两套工作区目录（`.tano/plugins/` vs `.tano/modules/`），且内核 ABI 1 尚未覆盖多视图、大体积二进制资产与团队策略。

本 ADR 定义“内核之外一切都是模块”的目标架构与不可破坏边界，作为 M3–M7 实施的唯一权威依据。

---

## 决策

### D1 · 外壳（Workspace Core）的最小职责

为避免破坏 AGENTS.md 中不可妥协的数据与冲突不变量，外壳 `tano.workbench` 收缩为**不可卸载的 Workspace Core**，且**仅**保留以下与具体业务格式无关的能力：

| 类别 | 归属外壳（Workspace Core） | 明确移出外壳 |
| --- | --- | --- |
| 窗口与布局 | 桌面窗口框架、标签页、分屏、辅助窗口调度、命令面板、设置容器、通用弹窗与右键菜单容器、恢复入口 | 各业务专属标签页、专属弹窗、专属设置页内容 |
| 文件与文档事实中枢 | 文件树（`FileTree`）、`FileRegistry`、打开文档缓冲（`OpenDocument`）、**串行条件写入队列（`serial`）**、三方合并与 `.tano/conflicts/` 冲突保留、标签会话恢复 | Markdown/CodeMirror 渲染器与格式工具、数据表控制器、附件预览器、文件夹主页 |
| 内核桥接与自省 | 贡献注册表（按能力点发放最小注册句柄）、AUTP 语义树基础绑定（`ui-tree` 基础基础设施，与 `i18n`/tooltip 同层） | `UiTreeInspectorWindow` 检查器窗口、具体业务的 AUTP provider |

**关键原则**：工作区文件树、文档缓冲区与条件写入队列留在 Workspace Core，`tano.editor.markdown` 仅封装 Markdown/CodeMirror 编辑器视图、大纲与格式工具。卸载编辑器模块时，未保存草稿由 Workspace Core 负责 `flush()` 与冲突保留，不破坏三方合并与多窗口协作编辑不变量。

### D2 · 全部业务模块清单与归属

除 `tano.workbench`（Workspace Core）外，全部产品功能按垂直业务目录归属独立模块：

| 模块 ID | 垂直目录 | 拥有的状态与后台任务 | 卸载后降级行为 |
| --- | --- | --- | --- |
| `tano.graph` | `objects/graph/` | 关系图谱布局与视图状态 | 隐藏图谱入口与命令，文档与引用不受影响 |
| `tano.mail` | `mail/` | 邮件账号/文件夹/正文状态、轮询定时器、可见性同步监听 | 立即停止轮询定时器与事件监听，隐藏邮箱标签与侧栏 |
| `tano.updates` | `updates/` | 版本更新检测、提示状态与下载进度 | 隐藏更新面板与检查命令 |
| `tano.suggestions` | `documents/suggestions/` | 修订建议队列与审阅态 | 编辑器回退纯编辑模式 |
| `tano.ui-tree-inspector` | `ui-tree/inspector/` | AUTP 开发者检查器窗口（基础语义树留外壳） | 隐藏开发者检查器入口 |
| `tano.ssh` | `ssh/` | SSH 连接池、凭据挑战队列、状态徽章与连接弹窗 | 隐藏 SSH 入口；`ssh://` 工作区不可新开 |
| `tano.data-tables` | `data-tables/` | `.table.json` 控制器、视图筛选/排序/看板状态 | `.table.json` 回退只读 JSON 附件预览 |
| `tano.plans` | `plans/` | `usePlanStore`、`usePlanSyncStore`、日历视图与同步定时器 | 停止外部日历同步，隐藏计划侧栏与日历标签 |
| `tano.objects` | `objects/` | 对象记录与关系索引、对象详情弹窗 | Markdown 正文保持纯文本可读，对象卡片降级只读提示 |
| `tano.plugins` | `plugins/` | 插件宿主状态、运行中插件、插件市场与状态栏 | 停止全部第三方插件运行，隐藏插件状态栏与管理页 |
| `tano.assistant` | `assistant/` | `useAssistantStore`、`useInlineAssistantStore`、`workspace-bridge`、Agent 收件箱、蝴蝶动效 | 停止活跃推理与收件箱监听，隐藏助手面板与内联入口 |
| `tano.editor.markdown` | `documents/editor/` | Milkdown/CodeMirror 视图、大纲与排版工具 | 文档仍可经 Workspace Core 读写，回退纯文本/只读视图 |

### D3 · 业务状态归属与 Pinia 作用域策略

1. **单一 Pinia 实例 + 模块自有生命周期**：受信模块继续共用工作台的单一 Pinia 实例（避免跨模块响应式失效、devtools 割裂与 SSR/测试复杂度），但每个业务模块的 store 必须定义在自己的垂直目录中（不再平铺在 `stores/` 根下）。
2. **激活创建、卸载销毁**：每个持有定时任务、事件监听、网络订阅或重状态的业务模块必须提供幂等的 `dispose()`，并在其模块激活作用域的 `ctx.onDispose(...)` 中登记。模块卸载时同步停止后台任务并重置/清理实例状态；重新加载时从持久化源重建。
3. **能力化访问**：外壳和其他模块不得直接 `import` 业务模块的 store 或内部组件；跨模块访问只能通过内核登记的命名能力（携带 `reads` / `writes` 分类）完成。

### D4 · 受信模块间的依赖与降级

1. **显式声明**：受信模块与沙箱模块共用同一套 `manifest.requires` / `manifest.provides` 声明机制。核心强依赖使用必填 `requires`，跨业务协作（如邮件转日程依赖 `plans.events`、助手调用数据表依赖 `data-tables.query`）一律使用 `optional: true`。
2. **拓扑排序与懒解析**：发行版加载器按 `provides`/`requires` 依赖拓扑启动出厂模块；可选能力缺席时模块必须正常激活并隐藏对应联动入口（例如卸载 `tano.plans` 后，邮件界面的“转为待办/日程”按钮自动隐藏而非报错）。
3. **禁止外壳反向依赖**：在 `scripts/check/check-boundaries.mjs` 中新增外壳隔离校验规则——`shell/`、`App.vue` 与 `stores/workspace*.ts` 不得 `import` 业务模块目录。M3 迁移期间使用**只减不增的白名单棘轮**，迁移结束时白名单清零。

### D5 · 发行版 Manifest 格式与性能预算

1. **声明式发行版清单**：M4 引入独立的发行版 manifest（如 `distro.manifest.json` / `DistroManifest` 类型），声明发行版 ID、版本与有序模块条目（`id`、`version`、`loader`、`origin`、`domain`、`platforms`、`featureFlag?`、`optional?`）。该格式作为宿主/发行版契约纳入 `@tano/workbench/kernel-host`（不进入零依赖微内核 ABI 1，保持内核只认识单个模块加载原语）。
2. **能力按点句柄化**：`tano.workbench` 不再向所有出厂模块分发整张 `WorkbenchContributionRegistry` 对象，而是按贡献点提供最小注册句柄（例如 `workbench.tabViews` 仅暴露 `registerTabView`，`workbench.commands` 仅暴露 `registerCommand`），并在模块作用域销毁时自动撤回。
3. **冷启动性能门禁**以 `core-v0.19.0` 为同机对照。浏览器端工作区和编辑器就绪中位数分别要求回退 **≤ 10%**。桌面端以窗口创建至编辑器就绪的逐轮差值取中位数，同样要求回退 **≤ 10%**。方法见[冷启动预算](cold-start-budget.md)。
4. 发行版条目的 `activation` 默认为 `critical`，并行预取定义，按序激活。`after-first-paint` 在编辑器就绪后分批调度，`on-demand` 由命令、视图、恢复标签或服务调用唤起。宿主从清单提供发现入口，执行仍需等待原激活路径完成。同步输入和外观须在第一次渲染前可用。调度策略属于发行版，内核 ABI 1 不变。

### D6 · Core 对外导出与 `Tano-cloud` 兼容策略

1. **保留 `CloudExtension v1`**：`CLOUD_EXTENSION_API_VERSION = 1` 与 `configureWorkbenchWithCloudExtension` 继续通过 `extension-adapter.ts` 映射到贡献注册表；`Tano-cloud` 协作（Yjs `editing`）、云端聊天、收件箱与 Malleable Overlay 均不受破坏。
2. **Core Store 导出渐进弃用**：目前 `Tano-cloud` 直接引用了 `@tano/workbench/assistant/store`、`@tano/workbench/stores/plans`、`@tano/workbench/stores/updates` 等路径。M3 迁移对应模块时：
   - 先通过内核能力或工作台运行时桥接暴露受控接口（例如助手连接重载、计划只读查询、更新提示合并）；
   - 保留原有 `@tano/workbench` 导出路径作为薄兼容代理并标注 `@deprecated`，至少维持一个完整 Core 次版本周期，待 `Tano-cloud` 完成消费方迁移后再于后续版本移除。
3. **既有数据与扩展兼容**：已安装的用户模块、已保存的 Plugin V2 插件、以及既有工作区 `.tano/` 数据在升级后必须保持可读可用。

### D7 · Plugin V2 并入模块 ABI 与统一工作区策略

为避免先落 `.tano/modules/` 再合并 `.tano/plugins/` 造成两套目录与两套信任模型，**M6a 必须在 M5 之前完成统一模型设计**：

1. **ABI 扩展（面向 M6a）**：在不破坏 ABI 1 既有用户模块的前提下，通过向后兼容的增量扩展（或 ABI 2 草案）补齐 Plugin V2 的四项能力落差：
   - **单模块多视图**：支持 `views?: Record<string, SandboxViewBundle>`（单视图模块继续兼容 `ui` 字段）。
   - **大体积二进制资产外置**：支持内容寻址的独立二进制资产清单（`assets`），避免 Excalidraw（约 3.7 MB）等富插件受限于文本源码包 `SANDBOX_LIMITS.sourceBytes`。
   - **声明式元信息绑定**：将 `objectTypes`、`relationTypes`、`codeBlockRenderers`、`fileIconThemes` 映射为标准声明式 `requires` 能力绑定，在 staging 期统一校验并向用户展示审批摘要。
   - **原生、云端与路径作用域能力**：将 `nativeCommands`、`connections`、`automations`、`pathScopes` 抽象为内核能力句柄与能力配置（`config`），统一经过审批界面、审计与撤销机制。
2. **单一工作区可执行资产目录与信任模型**：
   - 新标准统一使用 `.tano/modules/` 与 `(workspaceId, moduleId, contentHash)` 绑定信任（本机应用数据目录存储，默认不执行，协作者更新哈希自动失效，强制沙箱域）；
   - 同时复用并吸收现有 `WorkspacePluginPolicy` 的团队治理能力（工作区规则覆盖个人模块、`personalCodePolicy`、`pathScopes` 目录白名单）；
   - 既有工作区中的 `.tano/plugins/` 规则与安装包在 M6b 中通过只读兼容适配器平滑映射加载，不再新造第二套工作区审批流程。
3. **M6b 落地状态与既有授权迁移策略（已落地）**：
   - **单一执行与能力路径**：全部 Plugin V2 插件（内置系统插件、个人插件、工作区 `.tano/plugins/` 插件、社区工坊插件）统一经 `convertPluginToKernelSandboxPackage` 转译为标准内核沙箱模块包，交由 `@tano/kernel` 沙箱执行器、`tano-sdk-capabilities` 能力句柄与内核能力推送事件（ABI 1 向后兼容扩展 `emitCapabilityEvent` / `kernel.events.subscribe`）运行，声明式与动态外壳贡献通过 `TANO_DECLARATIVE_CAPABILITIES` 的 `onBind` 销毁器随停止/热更新/回滚自动回收；自定义界面统一复用内核 overlay 视图宿主（`kernel-host/kernel/view-host.ts`），`plugins/` 目录下不再存在自建 Worker/iframe 代码（由 `boundary:check` 0 白名单守卫）。插件作者视角的 `tano.*` SDK 形状零改动，既有已发布插件包无需重新打包。
   - **单一审批与无感迁移**：插件安装、启用、能力扩大升级与协作者更新统一走 `requestKernelPluginApproval` → `kernel-host/kernel/approval.ts`，并复用 `.tano/modules/` 的 `WorkspaceModuleTrustStore`（工作区信任）及统一启动保护 `tano.kernel.boot.v1`。升级时执行一次性、幂等迁移（`migrateLegacyPluginAuthorizations`），将旧版已接受安装记录、清单 `permissions` 与工作区 `WorkspacePluginPolicy` 映射为 `(scope, moduleId, contentHash)` 对应的已批准内核能力集合：迁移结果严格满足 `migrated ⊆ legacyPermissions`（绝不静默扩权），无法确定或摘要缺失的记录按未批准处理；能力未扩大的补丁/重载沿用既有批准不重复弹窗，能力扩大或协作者变更摘要时触发内核审批。迁移标记写入与 boot guard 同一存储层，旧存储键保留只读至少一个完整版本周期。
   - **内核绑定期策略强制**：`personalCodePolicy: 'read-only'` 在内核能力绑定期直接剥离个人作用域模块的写类能力（`documents.write/move/trash`、`attachments.write`、`objects.write`、`relations.write`），`pathScopes` 作为 `documents.*` / `attachments.*` 能力的 `config` 由能力实现强制执行，不再在宿主查表鉴权。

---

## 阶段落地顺序（与实施清单对齐）

```text
M1（已完成：去除内核硬编码与文档一致）
  │
M0（0.20.0 跨平台与 iOS 2.5.2 发布门禁，可与 M2 并行）
  │
M2（本 ADR 0002 定案）
  ▼
M3（外壳隔离边界棘轮 + 业务状态下沉，含 Tano-cloud 消费方同步收敛）
  ▼
M4（发行版 manifest + 能力按点句柄化 + 冷启动 ≤10% 门禁）
  ▼
M6a（模块 ABI 四项扩展 + 统一工作区策略模型）
  ▼
M5（基于统一模型落地 .tano/modules/ 运行时与工作区信任）
  ▼
M6b（已完成：Plugin V2 运行态、RPC、审批、推送事件与外壳贡献完全合流至 @tano/kernel，插件与模块单一运行态已落地）
  ▼
M7（已完成：已移除 `agentKernel` 开关与旧启动分支，内核路径成为唯一启动与运行态）
```

## 与目标形态的剩余差距（2026-12-16 核实）

出厂发行版清单 `tanoWorkbenchDistroManifest` 现登记 17 个出厂受信模块（`tano.editor.markdown`、`tano.plans`、`tano.mail`、`tano.graph`、`tano.assistant`、`tano.templates`、`tano.plugins`、`tano.data-tables`、`tano.folder-home`、`tano.attachments`、`tano.objects`、`tano.ssh`、`tano.git`、`tano.updates`、`tano.suggestions`、`tano.import`、`tano.ui-tree-inspector`）与 26 个出厂沙箱模块（`tano.editor.chinese-input`、`presentation-preview`、`word-preview`、5 个 `import-source-*`、`excalidraw`、`typeset`、`mind-map`、`periodic-notes`、`charts`、`zotero-citations`、`agent.chat`、P7 A 组 4 个默认关闭模块 `kanban`、`task-insights`、`github-importer`、`daily-report`，以及 P7 B 组 6 个默认关闭外观模块 `theme-paper`、`theme-tide`、`theme-contrast`、`theme-layouts`、`material-icon-theme`、`vscode-icons`）。`boundary:check` 的外壳隔离白名单为 0，禁止目录已包含 `git`、`import`、`templates`、`ui-tree/inspector`。

ADR 0002 自身实施范围已收口，仅保留一项按周期执行的弃用清理：

1. **D6 兼容代理待移除**：`stores/plans.ts`、`stores/updates.ts`、`plugins/native.ts`、`kernel-host/kernel/plugin-trial-compat.ts`、`kernel-host/kernel/view-host.ts` 中的 `@deprecated` 代理，以及 `@tano/workbench/assistant/*` 等深层导出，需等 `Tano-cloud` 完成消费方迁移后，至少保留一个完整 Core 次版本周期再移除。

以下曾列出的业务拆分、性能门禁与过渡缺口已全部收口（2026-12-16 核实）：
- ~~D5 桌面端冷启动未取证~~。2026-12-16 以 `core-v0.19.0` 为同机基线，`0a6ae20` 浏览器端交替 11 轮的工作区、编辑器就绪中位数分别为 409 ms（-30.8%）、615 ms（-3.8%）。Windows 本机复建 NSIS 包各 9 轮，窗口创建至编辑器就绪中位数为 1264 ms（+8.7%），仍在 10% 以内。见[冷启动预算](cold-start-budget.md)的逐轮数据及 0.20.1 对照。
- ~~M7 过渡态清理~~：`agentKernel` 功能开关已从 `packages/workbench/src/features.ts` 与全部消费方（`assistant/agents/plugin-bridge-builder.ts`、`assistant/store.ts`、`settings/registry/kernel-module-binding.ts`）移除，内核路径成为唯一运行态。
- ~~`tano.ui-tree-inspector` 尚未拆出~~：AUTP 检查器已成为出厂受信模块 `tano.ui-tree-inspector`（`ui-tree/inspector/`，仅桌面端，受 `workbenchUiTree` 开关控制），贡献检查器命令与 `ui-tree-inspector-window` 区域；外壳、标签栏与辅助窗口只读取该区域，停用模块会撤回命令、隐藏标签栏开发者入口并关闭已打开的检查器窗口，语义树本身仍对 Agent 可见。`boundary:check` 禁止模块外直接引用检查器。
- ~~D5 冷启动门禁缺少取证~~：浏览器端与桌面端均已取证，并修复了启动期等待沙箱 worker 约 1 秒的回归与受信模块 chunk 串行瀑布，见 [冷启动预算](cold-start-budget.md)。
- ~~D2 清单之外的功能~~：Git 与同步已成为 `tano.git`（`git.query`、`sync.backend`），导入已成为 `tano.import`（`import.pipeline`）加 5 个沙箱来源模块，中文输入映射已成为声明式 `editor.input-rules` 规则模块 `tano.editor.chinese-input`，模板已成为 `tano.templates`。

以下曾列出的基础设施缺口已由 F0 收口（2026-12-11）：
- ~~D5 字段未落地~~：`DistroModuleEntry` 已支持 `domain`、`provides`、`enabledByDefault` 与懒加载校验内容摘要的 `sandboxLoader`。
- ~~出厂沙箱模块分散登记~~：`word-preview`、`presentation-preview`、`excalidraw`、`agent.chat` 均已迁入 `tanoWorkbenchDistroManifest`（`origin: 'factory'`、`domain: 'sandboxed'`），市场「内置插件」与设置「功能模块 → 模块管理」均直接由清单驱动。
- ~~受信模块能力特判与跨执行域缺口~~：`tano.assistant` 特判已移除，受信模块可通过通用 `provides` 声明与 `moduleCtx.provide` 登记能力，并通过 `CapabilityBridge` 与沙箱模块双向调用。

第一方模块的完成情况与剩余任务（P4、P7）见 [第一方模块开发提示词](../plugins/first-party-plugin-prompts.md) 的「现状与缺口」。任一差距收口后更新本节。

---

## 附录 A：模块能力命名规范与跨执行域映射

### A.1 能力命名格式

所有内核能力名均须满足 `^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$`（小写 ASCII、点号分段、段内允许连字符或下划线，至少两段），按前缀划分命名空间：

| 命名空间 / 格式 | 归属 | 示例 | 说明 |
| --- | --- | --- | --- |
| `kernel.<名词>` | 内核保留 | `kernel.storage`、`kernel.modules` | 仅微内核自身提供，模块不得声明提供 |
| `workbench.factory.<点>` | 工作台外壳 | `workbench.factory.tab-views`、`workbench.factory.commands` | 外壳按贡献点发放的最小注册句柄 |
| `workbench.<能力>` | 工作台外壳 | `workbench.views`、`workbench.commands`、`workbench.workspace` | 面向沙箱模块的工作台宿主能力 |
| `tano.<资源>.<动作>` / `tano.declarative.<点>` | 插件 SDK 宿主 | `tano.documents.read`、`tano.declarative.views`、`tano.runtime` | Plugin V2 权限与声明式扩展转译产物 |
| `<领域>.<名词>` | 业务受信模块 | `assistant.session`、`editor.input-rules`、`git.query`、`sync.backend`、`import.pipeline`、`plans.events` | 受信业务模块通过 `provides` 与 `moduleCtx.provide` 提供的领域能力 |
| `tano.service.<模块ID>.<服务名>` | 沙箱模块（Plugin V2） | `tano.service.typeset.format`、`tano.service.periodic-notes.resolve` | Plugin V2 清单 `services` 条目自动映射的内核能力名 |

### A.2 `<领域>.<名词>` 与 `tano.service.<模块ID>.<服务名>` 的对应关系

1. **沙箱模块提供服务（Plugin V2 `services` → 内核 `provides`）**：
   - 沙箱模块 `<模块ID>` 在 `manifest.json` 中声明 `services: [{ name: "<服务名>", description, parameters?, returns? }]`；
   - 宿主通过 `tanoServiceCapabilityName(<模块ID>, <服务名>)` 自动将其映射为内核能力名 `tano.service.<模块ID>.<服务名>`，避免与 `kernel.*`、`workbench.*` 及受信域 `<领域>.<名词>` 冲突。
2. **受信模块调用沙箱服务（Trusted → Sandboxed）**：
   - 受信模块在发行版条目或贡献定义的 `requires` 中声明可选依赖 `{ name: "tano.service.<模块ID>.<服务名>", optional: true }`；
   - 在激活作用域内通过 `moduleCtx.callSandboxService("<模块ID>", "<服务名>", payload, { timeoutMs? })` 经宿主 `CapabilityBridge` 调用；
   - 宿主强制校验：已在 `requires` 中声明（否则返回 `NOT_DECLARED`）、提供者在线或可按需唤醒（缺席返回 `PROVIDER_UNAVAILABLE`）、请求与返回均为合法 JSON 且不超过 64 KiB（超限返回 `PAYLOAD_TOO_LARGE` / `INVALID_PAYLOAD`）、默认 15 s 超时（上限 30 s，超时返回 `TIMEOUT`）。
3. **沙箱模块调用受信能力（Sandboxed → Trusted）**：
   - **默认封闭**：受信模块提供的 `<领域>.<名词>` 能力默认仅限受信域使用，沙箱调用一律返回 `NOT_EXPOSED_TO_SANDBOX`；
   - **显式开放与审批摘要**：仅当受信提供者在 `moduleCtx.provide(name, impl, { sandbox: { enabled: true, approvalSummary, parameters?, returns?, invoke } })` 中显式标注 `sandbox.enabled = true` 并给出 `approvalSummary` 时，该能力才对沙箱开放；
   - **沙箱侧声明与寻址**：沙箱模块在 `manifest.json` 的 `usesServices` 中声明依赖，支持两种寻址方式：
     - **按领域能力名（推荐，不耦合具体模块 ID）**：`{ "pluginId": "<领域>", "service": "<名词>", "optional": true }`，例如 `{ "pluginId": "editor", "service": "input-rules", "optional": true }` 对应受信能力 `editor.input-rules`；
     - **按模块与能力全名**：`{ "pluginId": "<提供者模块ID>", "service": "<领域>.<名词>", "optional": true }`，例如 `{ "pluginId": "tano.editor.markdown", "service": "editor.input-rules", "optional": true }`；
   - **进入审批摘要**：宿主构建内核审批请求（`buildKernelApprovalRequestForPlugin`）与信任弹窗（`PluginTrustDialog`）时，会将提供者声明的 `approvalSummary` 写入审批条目，让用户在授权前明确看到沙箱模块请求的受信能力；若请求了未对沙箱开放的能力，审批摘要也会标出并给出警告。

### 设计新功能时的检查清单

1. 它是哪个模块？新功能默认是新模块，而不是给外壳或已有模块“加一块”。
2. 来源与执行域分别是什么？默认沙箱域；选择受信域时写明依据（同步路径、宿主实例、原生能力、`.tano/` 契约数据之一）。
3. `requires` 和 `provides` 各是什么？跨业务依赖是否都是可选的？
4. 卸载后如何降级？工作区文件是否保持不变？
5. 界面能否被 AUTP 看到和操作？Agent 能否读取、改写并热替换它？
