# ADR 0003：通用工作台底座（Tano 作为平台）

> SPDX-License-Identifier: Apache-2.0

| 项 | 内容 |
| --- | --- |
| 状态 | 已完成（2026-12-16；ADR 0002 M7 与 ADR 0003 W0–W7 全部通过验收） |
| 范围 | 公共 Core（`Tano`）；`Tano-cloud` 与第三方发行版作为消费方 |
| 关系 | 建立在 [ADR 0001](agent-native-kernel.md)（内核）与 [ADR 0002](agent-kernel-full-modularization.md)（内核之外皆模块）之上。ADR 0002 把“外壳 = Workspace Core”定为不可卸载；本文把其中与文件工作区相关的部分再拆成可选模块，并把外壳升格为对外发布的通用底座 |
| 前置 | ADR 0002 的 M7（移除 `agentKernel` 开关与静态启动分支）已于 2026-12-16 完成，W3 抽出 `tano.workspace` 的前置条件已满足 |

## 背景

现状（2026-12-16 核实）：

1. `@tano/kernel` 已是零依赖微内核，有 ABI 1、自举契约 1、DOM 参考适配器、一致性测试和非 Tano 示例发行版 `examples/kernel-distros/hello`。内核层的“可独立使用”已经成立。
2. 内核之上只有一个大包 `@tano/workbench`：外壳、文件工作区、Markdown 编辑与 17 个出厂受信模块、13 个出厂沙箱插件源码都在里面。导出表混有 `./assistant/*`、`./stores/plans` 等业务深层路径。
3. ADR 0002 的外壳隔离只禁止外壳导入 13 个业务目录，`documents/`、`files/`、`workspace/` 不在禁止范围。实测外壳侧（`shell/`、`composables/`、`App.vue`、`stores/workspace*.ts`、`windows/`、`settings/`）非测试文件中，导入 `documents/` 的有 25 个，导入 `files/` 的有 21 个，导入 `workspace/` 的有 24 个。例如 `stores/workspace*.ts` 以 `OpenDocument`、`useDocumentIndex` 为中心，`EditorToolbar` 直接引用 `TextStyleMenu`，`PaneTopbar` 直接引用 `DocumentStatus`。
4. 贡献点里有文档专属项：`fileHandlers`、`documentToolItems`。
5. 原生层 `tano-native` 是单体 crate，同时含窗口、存储、Git、邮件、计划、SSH、导入、助手。`storage/session.rs` 把 `view:graph`、`view:calendar`、`view:mail` 等标签 ID 写死成白名单，新增视图都要改 Rust。
6. `@tano/protocol` 同时承载插件清单这类通用协议，以及规划、助手、文件等领域类型。

所以现在可以说“同页是内核上的一个发行版”，但还不能说“任何人都能在 Tano 上做另一个工作台”：做别的产品，要么连同 Markdown 工作区一起继承，要么只能退回到裸内核、从零写外壳。

## 目标

> **Tano 是一个让人与 Agent 在同一界面工作的通用工作台底座；同页文档工作台是它的出厂发行版。**

1. 底座不假设存在文件夹工作区。只有窗口、布局和模块的工作台（如仪表盘、邮件客户端、Agent 控制台）也能运行在底座上。
2. 文件工作区（File-Native 契约、条件写入、三方合并、`.tano/`）是一个可选模块组，加载后 AGENTS.md 的数据不变量全部继续成立。
3. 自家多个产品（同页、Tano-cloud，以及未来的其他产品）与第三方使用同一套底座、同一种发行版格式、同一个模块生态，不分叉 SDK。
4. 底座对外提供有版本承诺的宿主 API 与贡献点 ABI，第三方仓库只安装已发布的包就能构建自己的发行版。

非目标：不改变内核“只提供机制”的定位，不把底座语义塞进 `@tano/kernel`；不在本文改变 Markdown 编辑器、对象系统、助手等业务模块的产品行为。

## 术语

| 术语 | 含义 |
| --- | --- |
| 内核（L0） | `@tano/kernel`。模块生命周期、能力、挂载点、条件写入、自省、恢复。不知道窗口、标签与文件 |
| 底座（L1） | 通用工作台外壳 `tano.workbench`。窗口、布局、标签、命令、设置、通知、主题、AUTP、贡献注册表、发行版加载、模块管理界面。不知道文件、Markdown 与业务 |
| 领域模块组（L2） | 可选、可复用的领域基础设施模块，如文件工作区 `tano.workspace`、对象与关系 `tano.objects`、Agent 助手 `tano.assistant`。多个发行版可以共用 |
| 发行版（L3） | 一份发行版清单，加上产品身份、默认布局、所选模块与宿主应用。同页文档工作台、Tano-cloud、第三方产品都是发行版 |
| 资源（Resource） | 标签与会话所引用的对象，用 URI 标识（`file:`、`view:`、`mail:` 等）。scheme 由模块登记，底座只负责路由 |
| 缓冲（Buffer） | 打开中的可编辑状态，带 dirty / flush / 保存协议。文件缓冲由 `tano.workspace` 实现，底座只通过协议询问 |

“模块 + `origin` × `domain` + `requires` / `provides`”的描述方式不变。L1–L3 是依赖方向与发布单元的分层，不是“内核 vs 插件”的二分。底座本身也是一个出厂受信模块。

## 决策

### D1 · 四层结构与依赖方向

```text
L3 发行版      同页文档工作台 │ Tano-cloud │ 第三方发行版
                 （发行版清单 + 产品身份 + 宿主应用）
L2 领域模块组  tano.workspace  tano.objects  tano.editor.markdown  tano.assistant …
L1 底座        tano.workbench（@tano/workbench）+ 宿主原生层 tano-host
L0 内核        @tano/kernel
```

1. 依赖只能向下。L1 不得导入 L2/L3，L2 之间只能通过能力 `requires`（跨模块组一律 `optional: true`）协作，不能互相 `import` 内部实现。
2. L1 对 L2 的全部需求，都通过 L1 定义、L2 提供的契约能力表达，例如缓冲协议、资源解析、Agent 工具贡献。
3. 一个发行版只能加载 L0 + L1 和零个或多个 L2 模块。没有 `tano.workspace` 时，底座必须能正常启动到发行版指定的根视图。

### D2 · 底座（L1）的职责清单

> **ADR 0007 S1 拟修订（ADR 0007 提议中，接受后生效）**：底座职责进一步拆分为三类——**信任机制**（归可信宿主，不依赖任何外壳）、**中性协议**（归 `@tano.page/protocol` 及其注册表，不含布局假设）与**外壳范式**（桌面窗口框架、分屏与停靠、标签栏、侧栏/顶栏/状态栏容器、命令面板呈现等，移入可替换出厂外壳 `tano.shell.workbench`）。详见 [ADR 0007](workbench/replaceable-shell.md)。

| 类别 | 归底座 | 移出底座 |
| --- | --- | --- |
| 窗口与布局 | 桌面窗口框架、辅助窗口调度、分屏与停靠、标签栏、侧栏容器（活动栏 + 视图容器）、顶栏/状态栏插槽、命令面板、通用弹窗/菜单/提示容器、页面内查找、全局通知 | 文件树、编辑器工具栏内容、文档状态与文档菜单、业务弹窗 |
| 会话 | 通用作用域会话存储（按 `sessionScope` 键存标签 URI 与布局，默认发行版/profile 级，每个视图状态上限沿用 4 KiB）、未保存检查与退出状态机（经缓冲协议） | `OpenDocument`、文档索引、文档 favicon 与标题逻辑；文件/数据表草稿持久化（归各自模块，不再混在底座会话信封中） |
| 设置与外观 | 设置容器与设置 schema 注册、主题 tokens、界面字体、表单控件皮肤、滚动条体系、i18n 框架与基础词条 | 各业务设置页内容 |
| 模块与信任 | 发行版加载器与清单格式、本地模块管理界面、内核审批/信任的宿主呈现、受信 ↔ 沙箱能力桥、Plugin V2 基础 SDK 宿主、启动保护与恢复入口文案 | 社区工坊/插件市场目录（改为可选模块，可配私有源或不加载）；工作区级模块信任（`.tano/modules/`，随 `tano.workspace` 提供） |
| Agent 原生 | AUTP 语义树基础绑定、Agent 工具贡献点、`agent.suite` / `agent.chat` 的宿主接线 | 具体助手界面、模型连接、工作区工具实现 |
| 产品身份 | 由发行版清单提供：名称、图标、关于页、更新通道、默认布局、启动文案 | 写死的“同页 / Tano”品牌与链接 |

**判定规则**：一个功能如果在“没有文件夹的工作台”里没有意义，或者需要知道某种具体内容格式，它就不属于底座。

### D3 · 文件工作区成为可选模块组

拆出受信模块 `tano.workspace`（垂直目录 `workspace/`，吸收 `files/` 与 `stores/workspace*.ts` 中的文件事实中枢）：

| 能力（暂定名） | 内容 |
| --- | --- |
| `workspace.session` | 打开、关闭、切换工作区，工作区身份与 `WorkspaceAdapter` |
| `workspace.file-navigation`（受信文件导航，`workspace.files` 保留给宿主受限的 Markdown 列表与读取） | `FileRegistry`、扫描、监听、移动与回收、路径守卫 |
| `workspace.buffers` | 文件缓冲、串行条件写入队列 `serial`、三方合并、`.tano/conflicts/` 冲突保留；实现底座的缓冲协议 |
| `workspace.file-handlers` | 按后缀或类型把文件映射到视图（取代底座的 `fileHandlers` 贡献点） |
| `workspace.trust` | `(workspaceId, moduleId, contentHash)` 工作区模块信任与 `.tano/modules/` 加载 |
| `workspace.search` | 工作区搜索（作为顶栏/命令来源贡献给底座） |

1. 文件树、面包屑、工作区切换器都以侧栏视图或顶栏项的形式贡献给底座。
2. AGENTS.md 的数据不变量是 `tano.workspace` 的契约，由它的测试与 [Workspace Contract](workspace-contract.md) 守护。底座只保证不提供绕开条件写入的通道。
3. 依赖 `workspace.*` 的模块（编辑器、对象、数据表、模板、Git、导入）在 manifest 中声明这些能力。`workspace.*` 是强依赖时，发行版加载器按拓扑在缺少工作区时跳过它们，并在模块管理中说明原因。
4. 卸载降级：停用 `tano.workspace` 前先对全部缓冲执行 `flush()` 并保留冲突，然后撤回文件类贡献，底座回到发行版根视图。
5. Plugin V2 SDK 中的 `tano.documents`、`tano.attachments`、`tano.objects` 等命名空间改由对应 L2 模块提供。对应模块不存在时，插件的相关权限按可选能力缺席处理，审批摘要标出“本发行版不提供”。

### D4 · 资源 URI、缓冲协议与贡献点泛化

1. **资源 URI**：标签、会话、AUTP 节点与 Agent 引用统一用资源 URI。模块通过 `workbench.resources` 登记 scheme 与解析器。底座按 scheme 路由到视图，不再出现 `GRAPH_TAB_ID`、`CALENDAR_TAB_ID` 这类常量判断。
2. **作用域会话与登记驱动白名单**：`session.rs` 不再硬编码 `view:*`，也不再把 `documents` / `data_tables` 草稿与会话信封绑定。底座提供通用的按 `sessionScope` 存储的标签与布局会话（无工作区时默认为发行版/profile 级，加载 `tano.workspace` 后切换为 `workspace:<uuid>`）；文件与数据表草稿拆出到各模块自有持久化。原生层只校验格式与长度上限，合法性由前端登记表决定；未登记的 scheme 在恢复时被跳过并保留原记录，以便模块重新启用时恢复。
3. **多提供方缓冲协议**：底座定义 `workbench.buffers` 多提供方注册表（`list`、`isDirty`、`flush`、`describeConflict`），任意模块（文件工作区、邮件草稿、看板编辑态等）均可登记 buffer provider。关标签、关窗口、退出、模块卸载统一由底座编排状态机并渲染通用确认/冲突提示，provider 通过结构化结果（`saved` / `conflict` / `failed` + `describeConflict`）参与决策，绝不静默丢弃。底座不再导入 `documentDirty`。
4. **贡献点调整**（**ADR 0007 S2 拟修订（ADR 0007 提议中，接受后生效）**：按位置命名的 `tabViews`、`sidebarItems`、`headerItems`、`topbarItems`、`viewToolbarItems` 在 `1.0` 前迁为意图型贡献点 `workbench.views`、`workbench.navigation`、`workbench.view-status`、`workbench.view-actions`、`workbench.status`；`regions` 改为出厂外壳私有 `shell.workbench.regions`，不进入公开 API，详见 [ADR 0007](workbench/replaceable-shell.md)）：

| 现有贡献点 | 目标 |
| --- | --- |
| `tabViews`、`sidebarItems`、`headerItems`、`topbarItems`、`commands`、`commandSources`、`settingsPages`、`settingSections`、`settings`、`regions`、`services`、`uiTreeProviders` | 保留在底座，名称从 `workbench.factory.*` 收敛为公开的 `workbench.*` 贡献点，沙箱模块按同一语义使用 |
| `fileHandlers` | 移交 `tano.workspace`，成为 `workspace.file-handlers` |
| `documentToolItems` | 改为底座通用的视图工具栏插槽 `workbench.view-toolbar`（按资源 scheme / 视图 ID 匹配）；Markdown 格式工具由 `tano.editor.markdown` 贡献 |
| 新增 | `workbench.resources`（scheme 与解析）、`workbench.view-status` / `workbench.view-actions`（面板顶栏状态与菜单）、`workbench.agent-tools`（Agent 工具贡献，取代 `shell/contributions/assistant-tools.ts` 的固定接线） |

### D5 · 包、发布单元与原生层

| 发布单元（W4 统一为 `@tano.page/*`） | 内容 | 依赖 |
| --- | --- | --- |
| `@tano.page/kernel` | 不变 | 无 |
| `@tano.page/protocol` | 保留插件清单、能力命名、资源 URI、发行版清单等通用协议；领域类型迁到 `@tano.page/protocol/<领域>` 子路径并标注为发行版 API | 无 |
| `@tano.page/workbench` | 仅底座（L1）。包名保留，含义收窄 | kernel、protocol、vue、pinia |
| `@tano.page/workspace` | `tano.workspace` 模块组 | workbench、protocol |
| `@tano.page/markdown`、`@tano.page/editor` | 不变，被 `tano.editor.markdown` 使用 | 现状 |
| `@tano.page/distro-docs`（暂名） | 同页的业务模块、出厂沙箱插件源码与发行版清单 | 以上全部 |
| `tano-host`（Rust，W5 前核验 crates.io 占名） | 窗口、辅助窗口、托盘、看门狗、打印与截图、IPC 框架、应用数据目录、凭据存储、更新器接入 | tauri |
| `tano-native`（Rust，Cargo features 裁剪） | 存储、身份、Git/同步、邮件、计划、SSH、导入等功能合集，按 Cargo features 裁剪；后续出现独立原生发行版或第三方需求时再拆出独立 crate | tano-host |

1. **包名与 import 路径统一**：W4 拆包时将公开包名与代码 import 路径统一收敛为 `@tano.page/*`（去掉对 npm alias 映射 `@tano/*` 的依赖），使 `Tano-cloud` 与外部第三方仓库使用同一套真实包名，并与 `tano.page` 域名及 `tano-page` GitHub 组织对齐。
2. **原生层两步走**：W5 先拆为 `tano-host`（最小桌面底座）+ `tano-native`（功能合集 + Cargo features 按模块裁剪），避免一次性在 crates.io 维护近十个同步发版的 crate；原生命令按模块声明登记，未链接的命令对前端表现为能力缺席，不报错。
3. Core 发布集合扩展为上表所列，仍保持同一版本、同一提交、整套发布（规则见 [Core 分发](../release/core-distribution.md)，拆包时同步修订）。
4. `boundary:check` 的工作区 DAG 按上表更新；新增“L1 不得导入 L2/L3 目录”规则（见 W1）。
5. **`Tano-cloud` 消费与兼容策略**：`Tano-cloud` 先作为 `@tano.page/distro-docs` 的扩展消费方（继续叠加 `CloudExtension v1`），迁移窗口滞后一个 Core 次版本，期间由发行版包提供旧导出的 `@deprecated` 薄兼容代理，后续再按需逐步收敛到显式模块清单。

### D6 · 发行版清单成为公开格式

现有 `DistroManifest`（`kernel-host/factory/distro-manifest-schema.ts`）迁入 `@tano/protocol`，成为底座的公开契约，仍不进入内核 ABI。在现有字段（`id`、`version`、`loader`、`origin`、`domain`、`platforms`、`featureFlag`、`provides`、`enabledByDefault`、`sandboxLoader`）之外新增：

| 字段 | 用途 |
| --- | --- |
| `product` | 名称、图标、关于页链接、更新通道、默认语言 |
| `workbenchApi` | 所需的底座 API 版本范围 |
| `rootView` | 无工作区或工作区关闭时的根视图资源 URI |
| `defaultLayout` | 侧栏、顶栏、面板的初始布局 |
| `features` | 发行版自己的功能开关表（`features.ts` 的机制留在底座，具体开关归发行版） |
| `native` | 需要的原生功能集合，与 D5 的 crate/features 对应 |

### D7 · 版本与兼容承诺

见[发行版与宿主接口变更和签名快照](workbench/distro-api.md)。

在 ADR 0001 的三层契约之外，新增第四层：

| 契约 | 版本 | 范围 | 承诺 |
| --- | --- | --- | --- |
| 模块 ABI | `KERNEL_ABI_VERSION` | 不变 | 不变 |
| 自举契约 | `AGENT_SUITE_CONTRACT` | 不变 | 不变 |
| **底座 API** | `WORKBENCH_API_VERSION` | 公开贡献点、资源 URI、缓冲协议、发行版清单、Plugin V2 基础 SDK 命名空间 | 先内后外：先以 `0.x / experimental` 经自家发行版与示例验证至少一个完整周期，再升 `1.0` 冻结；`1.0` 后同一版本内只做增量，不兼容变更升版本，旧版至少保留到下一 Core 主版本，提前一个次版本在更新日志声明弃用 |
| 发行版 API | 随 Core 版本 | `workspace.*`、`editor.*`、`objects.*` 等领域能力 | 1.0 前可不兼容，但须有签名快照与更新日志 |
| 宿主 API | 随 Core 版本 | `createKernel`、执行器、仓库、审批适配 | 不变 |

能力版本化采用极简增量方案：在 ABI 1 的 `requires` / `provides` 上增加可选主版本号整数（`apiVersion?: number`，缺省为 `1`），保持 `@tano.page/kernel` 零依赖极简；若未来跨厂商生态确需完整 semver 范围匹配，再在 ABI 2 评估。

### D8 · 内核侧的配套收口

1. 完成 [ABI 文档](../../packages/kernel/ABI.md)“ABI 2 candidates”中的中性命名：`tano-plugin-init`、`tano-view-*` 消息类型，以及默认存储键 `tano.kernel.*`。可以在 ABI 2 一并处理，也可以以“双名并存”的增量方式提前提供。
2. 内核不新增任何底座概念。资源 URI、缓冲、布局一律在 L1，内核继续只认 `root` 与命名插槽。
3. 宿主 API 冲刺 1.0：冻结公开签名快照，作为第三方发行版的稳定依赖面。

## 补充决策：组合语义（2026-12-16，D9–D11）

> 状态：已完成（阶段 W3.5 及后续收口补丁，2026-12-17）。来源：对照 DeepSeek Harness 所用的插件框架 Cordis（上下文树、`inject` 等待、服务替换时自动重启依赖方、`waterfall` / `bail` 事件、`cordis.yml` 加 patch 层）做的评审。Cordis 只管同一信任域内的组合，没有执行域隔离；本节只吸收其中与隔离模型不冲突的三点。没有采纳的内容见本节末尾。

这三点放在 W3 之后、W4 之前：W3 结束时第一次真正需要在运行中撤下并重新加载一个 L2 模块组（`tano.workspace`）；而 W4 只做目录移动，W6 要冻结公开格式。组合语义必须在冻结之前定型，又不能混进拆包提交（反模式 6）。

### D9 · 按依赖驱动模块生命周期（宿主 API）

**现状**（核实于 `7f2e602`）：

1. `kernel.load()` 发现必需能力缺席就直接抛错（`checkRequirements` / `assertAvailable`）。发行版加载器按条目 `order` 串行加载，失败只调用 `onError`，模块就此缺席；提供方后来出现时，也不会补加载。
2. 提供方被卸载时，`CapabilityTable` 的撤回回调只把依赖方标为 `failed` 并记一条错误，不释放它的作用域：它的贡献、计时器、绑定还留着，之后的调用会抛 `Missing capability`。撤回还会删掉依赖方对该能力的事件订阅，提供方回来后也不会重新订阅。
3. 提供方被热替换时，沙箱依赖方每次 RPC 都重新解析提供方，不受影响；受信依赖方从 `ctx.capability()` 拿到的却是旧实现对象（或者旧的 `forCaller` 句柄），替换后仍然指向已经释放的实现。

**决策**：

1. **新增状态 `waiting`**（`ModuleState` 增量）：模块已登记，尚未激活，因为还缺某个必需能力。`KernelInspection` 为每个 `waiting` 模块列出 `missing: string[]`。
2. **等待只用于已批准的代码**：`kernel.load(module, { whenUnavailable: 'wait' | 'fail' })`，默认 `'fail'`，与现行为相同。发行版加载器加载出厂模块、`restoreAfterBoot` 恢复已批准模块时使用 `'wait'`。用户或 Agent 经 `stage` / `install` 新装的模块仍然立即失败：Agent 需要马上拿到反馈，候选探测也必须真正运行起来。
3. **依赖到齐即激活**：每次有能力发布，内核按拓扑顺序尝试激活依赖已满足的 `waiting` 模块，走原有激活路径（受信模块：`activate` 加 `checkRequirements`；沙箱模块：按已批准的哈希 `applySandbox`，并经过观察窗口）。沙箱模块重新激活时，如果绑定计划的 `describe()` 输出与批准时不同，就停在 `waiting`，标记“需要重新批准”（`needsReapproval: true`），不静默放行；内核提供 `kernel.reapprove(id)` 重新走审批弹窗并在模块管理页中可见可操作。对于升级前尚未记录 `approvedBindings` 的历史已批准记录，按“不重弹、不扩权”原则在首次启动恢复时激活一次并补写 `approvedBindings`，后续若描述再变仍要求重新批准。
4. **先停依赖方，再停提供方**：卸载提供方、沙箱提供方崩溃或撤回能力之前，内核先算出依赖闭包。判定口径与现有撤回回调一致：非 `optional` 的需求，以及带 `config` 的可选绑定。然后按逆拓扑序把闭包内的模块释放回 `waiting`，最后才释放提供方。从此不再有“标为 failed 但仍在运行”的模块；崩溃后的出厂沙箱模块允许重新加载并自动唤醒下游等待方。
5. **可否决的前置检查**：新增 `KernelOptions.beforeDeactivate?(ids, reason): Promise<void>`，在级联里任何模块被释放之前调用一次；主动卸载、停用或热替换时若抛错或返回否决，整次操作就在发生任何释放前中止；沙箱提供方崩溃引起的被动级联（`reason: 'crash'`）不可被否决，但仍以尽力保存方式调用一次钩子。底座用 `workbench.buffers` 的 flush 状态机实现它（取代 `modules.ts` 里只对卸载对象本身调用的 `flushFileHandlers`），保证主动与崩溃级联停用都不会静默丢掉缓冲。内核本身不知道“缓冲”这个概念。
6. **替换后重启受信依赖方**：提供方热替换提交后，依赖它的受信模块按 `snapshotState → dispose → activate → migrate` 重启，以拿到新句柄（复用 `KernelModule` 已有的两个钩子）。沙箱依赖方因为 RPC 晚绑定，不需要重启；替换后订阅不丢失，这一点写进 ABI 文档作为保证。重启失败不会回滚提供方：在 `SwapResult` 中以 `dependents: Array<{ id, ok, error? }>` 报告，并在模块管理里显示。
7. **可选能力不触发重启**：`optionalCapability()` 本来就在调用时解析。受信模块不得在激活期缓存可选能力的句柄，这条写进模块编写规则。
8. **环与安顿点**：`requires` / `provides` 成环时，发行版清单校验报错；运行期新装模块引入环，在 stage 报告中报错。等待不设超时；加载器跑完首轮后发出 `settled`，此时仍在 `waiting` 的模块，在模块管理中显示“等待能力 X（由 Y 提供 / 本发行版不提供）”。D3.3 所说“按拓扑跳过”就由这个状态实现。
9. **防抖动**：同一模块在 60 秒内因依赖变化被重启超过 3 次，就置为 `failed`，停止自动激活，直到手动重试，或者它自身或提供方的内容哈希发生变化。
10. **加载顺序与同层并行**：发行版加载器按 `requires` / `provides` 拓扑分层（`topologicalLevels`，把无环可选依赖也作为软层级约束）决定加载顺序，同一拓扑层内按声明顺序并行激活（`Promise.all`，见 Q7 与 `8aab195`）。条目字段 `order` 弃用：W3.5 期间仍作为同层次序的提示并给出告警，W6 公开格式中删除。界面分组顺序不变，仍按声明顺序（`setGroupOrder`）。
11. **契约影响**：属于宿主 API，随 Core 版本，需要签名快照和更新日志。`KernelInspection` 新增状态值和 `missing` 字段，对自举契约 1 是增量。模块 ABI 不变。

### D10 · 能力事件的分发模式（模块 ABI 1 增量）

**现状**：`CapabilityEffects.events` 只是事件名列表；`emitCapabilityEvent` 同步投递，忽略返回值和异常；订阅方只要在 `requires` 中声明该能力即可订阅。需要“否决 / 接管 / 改写”的场景只能在宿主里各写各的，例如助手工具调用时的策略检查。

**决策**：

1. `events` 的条目可以写成 `{ name, mode, deadlineMs?, onTimeout? }`；只写字符串等价于 `{ name, mode: 'notify' }`，即现行为。目前只提供三种模式：

| 模式 | 提供方 | 订阅方 | 用途 |
| --- | --- | --- | --- |
| `notify` | `emitCapabilityEvent`，不等待 | 受信与沙箱 | 观察（现状） |
| `bail` | `await ctx.dispatchCapabilityEvent(cap, event, payload)` | 受信与沙箱 | 依次调用订阅方，第一个非 `undefined` 的返回值即为结论，后面的不再调用；用于否决或接管某个单一决定 |
| `waterfall` | 同上 | **仅受信** | 环绕式中间件 `(payload, next)`，可以改写入参和结果；不调用 `next()` 即短路 |

2. **顺序固定**：受信订阅方先于沙箱订阅方；同一执行域内按发行版拓扑序，再按订阅时间。v1 不提供 `priority` / `prepend`，避免抢先级竞争。
3. **拦截要经过审批**：`requires` 的条目新增可选字段 `intercepts?: string[]`。要订阅 `bail` / `waterfall` 事件，必须先在这里列出事件名。内核在 stage 阶段校验（事件存在、模式允许该执行域），订阅时再核对一次；内核的审批界面为它显示一行通用说明（“会参与 X 的决定”）。`notify` 维持现规则。
4. **沙箱订阅方的约束**：每次调用受 `deadlineMs` 约束（默认 250 ms，上限 2000 ms），同时受沙箱消息预算约束。超时、抛错或返回非 JSON 值时，按提供方声明的 `onTimeout` 处理：`'pass'`（默认，视为没有意见）或 `{ bail: value }`（按指定结论处理，用于需要“失败即拒绝”的安全事件）。同一订阅连续超时 3 次，内核会自动退订并发出通知，防止一个沙箱模块借“失败即拒绝”卡住整个流程。
5. 返回值是否合法由提供方校验；内核只保证它是 JSON 并且不超过大小上限。
6. **模式属于公开契约**：改变某个事件的模式就是不兼容变更，按 D7 提升该能力的 `apiVersion`。
7. **ABI**：Worker 端 `kernel.events.subscribe` 的处理函数的返回值（可以是 Promise）在 `bail` 事件中被采用，新增 reply 消息类型；`./testing` 新增一致性用例 `capability-event-bail`。旧执行器不回 reply，按超时处理。以上都是 ABI 1 的增量，清单 schema 同步加入 `intercepts`。
8. 内核只提供机制，不定义任何具体事件名。首个接入点是 `workbench.agent-tools` 的 `before-execute`（`bail`，返回 `{ deny: string }`），覆盖全部助手与 `live-bridge` 工具调用入口（内置工作区/对象工具、统一文件/终端、UI 树、记忆、外部 MCP、工作台扩展、设置、受信模块贡献工具以及沙箱 Plugin V2 工具），以便将调用时策略检查按模块订阅外置。

### D11 · 发行版清单分层覆盖（底座 API，随 D6 公开）

**现状**：同页的 `tanoWorkbenchDistroManifest` 是唯一一份完整清单；`tanoMinimalDistroManifest` 靠 `find()` 手工复制条目，`tanoBaseDistroManifest` 是一份空清单；dev 渠道通过 `?distro=minimal` / `VITE_TANO_DISTRO` 整份切换；没有地方能看到“最终生效的清单”。W7 需要三个发行版，`Tano-cloud` 将来也要收敛到显式清单（D5.5），整份复制迟早会分叉。

**决策**：

1. **覆盖层格式** `DistroOverlay`，与 `DistroManifest` 一起按 D6 迁入 `@tano/protocol`：`{ overlayVersion: 1, id, name?, version?, extends, product?, features?, defaultLayout?, rootView?, modules?: DistroModulePatch[] }`。补丁行有四种：`add`（新条目，模块 id 必须在宿主的 loader 表或 `sandboxLoader` 中已登记）、`remove`（按 id 删除）、`set`（按 id 浅合并白名单字段：`enabledByDefault`、`feature`、`platforms`、`localWorkspaceOnly`、`name`、`description`、`optional`）、`replace`（整条替换）。
2. **分层顺序**（后面的覆盖前面的）：基础发行版 → 产品层（同页、`Tano-cloud`、示例发行版）→ 开发层（dev 渠道的 URL / 环境变量 / 测试夹具）→ 用户层（profile 应用数据）。**没有工作区层**：仓库里的文件不能修改发行版；工作区模块继续走 `.tano/modules/` 加工作区信任。
3. **各层权限**：
   - 任何层都不能：引入宿主没有对应代码的模块（覆盖层只是数据，不带代码）、修改 `sandboxLoader` 或摘要、把 `sandboxed` 改成 `trusted`、把来源改成 `factory`、移除 `shell` 或受保护模块。
   - `replace` 只允许在产品层使用。
   - 用户层只能启停模块，以及切换发行版 `features` 中声明为用户可调的开关。现有的模块启停存储在读取时映射成用户层，存储格式不变。
4. **合成**：纯函数 `composeDistro(base, overlays)` 输出 `{ manifest, provenance }`，`provenance` 记录每个条目、每个字段来自哪一层；结果再过一遍 `validateDistroManifest`。校验错误要带上层 id 和条目 id。
5. **可见性**：底座提供只读能力 `workbench.distro`，`describe()` 返回生效清单、来源记录和 `waiting` 原因，Agent 可经 `kernel_capabilities` 发现它；模块管理页显示每个模块的来源（同页 / Tano-cloud / 你）；`npm run distro:dump` 在命令行打印合成结果。
6. **根清单换位**：`tano.base-workbench`（L0 + L1，零模块）成为根清单；同页文档工作台和 minimal 都改写成在它之上 `add` 条目的覆盖层，与 D1 的 L1 → L3 方向一致。验收要求：合成出的同页清单，除 `order` 字段外，与改写前的 `tanoWorkbenchDistroManifest` 完全相等。
7. `Tano-cloud` 本阶段不迁移，只在文档里给一个覆盖层示例，证明 `CloudExtension v1` 中涉及模块选择的部分可以用覆盖层表达。

### 考虑过但未采纳

| 方案 | 不采纳的原因 |
| --- | --- |
| 直接引入 Cordis 作为组合层 | 它没有信任边界，引进来等于在 `@tano/kernel` 旁边再放一个内核；而且它的 v4 仍在 RC 阶段，2026-11-25 刚把官方服务整体迁进 `std` 命名空间（cordiverse/cordis#383），API 还在变 |
| Proxy 式 `ctx.xxx` 动态属性加 TypeScript 声明合并 | 无法跨 Worker 边界，也无法在安装前向用户描述；清单静态声明是审批链路成立的前提 |
| 上下文树与按分支隔离服务 | 按工作区授权的模块已经覆盖主要用途；等出现“同一能力在不同子树里需要不同实例”的真实需求再议 |
| `parallel` / `serial` 收集型事件 | 暂无消费方，`notify` 已经覆盖观察场景；出现真实需求时再按 ABI 1 增量加入（Q8） |

## 实施阶段

| 阶段 | 内容 | 退出条件 |
| --- | --- | --- |
| W0 | 本 ADR 定案；术语表；把 D2/D3 的归属落到目录清单（每个 `src/` 顶层目录标注 L1/L2/L3）；统计初始耦合基线 | **已完成（2026-12-16，`355d0ba`）**：目录归属表（附录 A）、命名规范（附录 B）与耦合基线（附录 C）已合入本文；ADR 状态改为“已接受” |
| W1 | **包内逻辑分层**：`boundary:check` 新增 L1 → L2/L3 隔离规则，覆盖附录 C 全部 L1 范围并加入 `documents`、`files`、`workspace`、`stores/workspace*`、`kernel/assistant-tools` 等禁止目标；用只减不增的棘轮白名单（`scripts/check/l1-layer-ratchet.json`）记录基线 77 个违规文件（183 条去重边） | **已完成（2026-12-16）**：规则已在 `scripts/check/check-boundaries.mjs` 上线，`boundary:check` 与 `structure:check` 通过，新增违规与过期条目均被拦截 |
| W2 | **资源与缓冲抽象**：资源 URI 与 `workbench.resources`；缓冲协议 `workbench.buffers`；`session.rs` 白名单改为登记驱动；`documentToolItems` → `workbench.view-toolbar`；文档状态、文档菜单与 Agent 工具改为贡献 | **已完成（2026-12-16）**：`workbench.resources` / `workbench.buffers` / `viewToolbarItems` / `viewStatusItems` / `viewActionItems` / `agentTools` 契约、注册表与 `assistant-tools` 桥接均已落地并补齐单测；`session.rs` 解除硬编码 `view:*` 白名单（17 个 Rust 测试通过）；`PaneTopbar`、`WorkbenchPanes`、`ui-tree/workbench-binding` 已解耦 `DocumentStatus`/`DocumentActionMenu`/`DocumentLoading`/`EmptyEditor`/`documentDirty`/`MAIL_TAB_ID`/`ASSISTANT_TAB_ID`（棘轮 183 → 176 边）；`EditorToolbar` 与剩余 `stores/workspace*` 耦合按计划在 W3 随 `tano.workspace` 抽出 |
| W3 | **抽出 `tano.workspace`**：工作区 store 下沉为模块自有状态；文件树、面包屑、搜索、文件处理器、工作区模块信任改为贡献/能力；无工作区启动路径 | **已完成（2026-12-16）**：受信模块 `tano.workspace`（[workspace/distro/contribution.ts](../../packages/workspace/src/workspace/distro/contribution.ts)）提供全部 6 项 `workspace.*` 能力并接管 `file` 资源方案 / `workspace.buffers` / `workspace-attachments` / `search` / `breadcrumb` / `sidebar-files` / 工作区设置与文件树等 UI 区域；新增无工作区最小清单 `tanoBaseDistroManifest`；新增 L1 契约端口（`shell/contracts/*`、`platform/application-storage`、`appearance/frontmatter-text` 等），将 `App.vue`、`windows/`、`tabs/`、`composables/tabs/`、`shell/navigation/`、`shell/workbench/`、`shell/components/sidebar/`、`ui-tree/`、`settings/registry/`、`stores/ports/`、`appearance/`、`help/`、`runtime.ts`、`kernel-host/boot.ts` 等全部通用壳层清零；W1 棘轮从 **77 文件 / 183 边** 压降至 **17 文件 / 43 边**（清零 60 文件、移除 140 边 / **76.5%**），剩余 17 个文档/文件工作区专属控制器、设置示例与 Plugin V2 桥接文件留待 W4 物理拆包整体归位 |
| W3.5 | **组合语义（D9–D11）**：内核 `waiting` 状态、级联停用加可否决的前置检查、替换后重启受信依赖方、防抖动；加载器改用拓扑顺序；能力事件 `bail` / `waterfall` 加 `intercepts` 审批，`agent-tools` 试点；`DistroOverlay` 与 `composeDistro`，根清单换位，`workbench.distro` 与 `distro:dump` | **已完成（2026-12-16，`a7d3506`）**：W35-01～16 全部验收通过，冷启动相对 `f3f9548` 为 **−1.92%**（≤ +3% 门禁），详见 [W3.5 执行计划](../development/workbench-module-composition.md) |
| W4 | **物理拆包与包名统一**：拆出 `@tano.page/workbench`（L1）、`@tano.page/workspace`、`@tano.page/distro-docs`，并将全套 Core 公开包名与 import 路径统一为 `@tano.page/*`（去掉 npm alias）；`apps/client` 只做宿主；纯目录移动与行为修改分开提交；旧导出保留兼容代理 | **已完成（2026-12-16，`e4ea0d3` / `93c5efb` / `3552691`）**：全套 8 个 Core npm 包统一为 `@tano.page/*`（无 npm alias）；物理拆分为 `@tano.page/workbench`（L1）、`@tano.page/workspace`（L2）、`@tano.page/distro-docs`（L3），`l1-layer-ratchet.json` 清零，9 包 DAG `boundary:check`、`structure:check`（299 目录）、560/560 Vitest、8/8 Playwright Chromium、8 包 `core:registry:smoke` 隔离消费方构建与 `Tano-cloud` 全部 62 处兼容导出校验通过；浏览器冷启动相对 W3.5 为 **−0.12%**（桌面端另测，见 [冷启动预算](cold-start-budget.md)） |
| W5 | **原生层两步拆分**：先核验 crates.io 占名，将 `tano-native` 拆分为 `tano-host`（最小底座）+ `tano-native`（Cargo features 裁剪）；原生命令按模块登记；同步评估移动端最小形态与 App Store 2.5.2 | **已完成（2026-12-16）**：已核验 `tano-host` 在 crates.io 可用（404）；拆出 `crates/tano-host`（窗口、辅助窗口、托盘、看门狗、打印与截图、模块化 IPC 注册表 + `host_capabilities`、应用数据目录、系统凭据存储、更新器接入与生命周期钩子）；`crates/tano-native` 改为基于 `tano-host` 的 9 项 Cargo features（`storage` / `git` / `mail` / `plans` / `ssh` / `import` / `assistant` / `plugins` / `live-bridge`）模块化命令登记，未链接命令返回 `[tano-host:capability-absent]` 并由前端 `native-bridge.ts` 优雅降级；新增只链接 `tano-host` 的最小桌面宿主示例 `examples/workbench-host-minimal` 与集成测试；完成 Q6 移动端最小形态与 App Store 2.5.2 评估；`npm run test:native` 全通过 |
| W6 | **公开 API（先内后外）**：`WORKBENCH_API_VERSION`（先 `0.x` 验证，跑通完整周期后再冻结 `1.0`）、贡献点与发行版清单文档、签名快照、`create-tano-app` 模板与“在 Tano 上构建”文档 | **已完成（2026-12-16）**：在 `@tano.page/protocol/distro` 与 `@tano.page/workbench/distro` 导出实验期 `WORKBENCH_API_VERSION = "0.1.0"`、`isCompatibleWorkbenchApi` 与 D6 `DistroManifestMetadata`（`product` / `workbenchApi` / `rootView` / `defaultLayout` / `features` / `native`）；更新签名快照 `packages/workbench/api/distro.api.txt`（`npm run distro:api:check`）；新增 [在 Tano 上构建](../development/building-on-tano.md) 文档与 `examples/create-tano-app` 模板；通过 `npm run template:smoke` 在仓库外隔离目录仅安装已导出的 `@tano.page/*` tarball 完成 `tsc --noEmit` 与 `vite build` |
| W7 | **验收**（见下节） | **已完成（2026-12-16）**：① 无工作区发行版 `examples/workbench-distros/board`（L0+L1，沙箱看板+仪表盘、模块作用域条件写入、命令/设置/标签与会话恢复、审批安装、Agent 改写热替换与回滚、AUTP 可见，4/4 验收通过）；② 无 Markdown 工作区发行版 `examples/workbench-distros/csv-viewer`（加载 `tano.workspace`，无 `tano.editor.markdown`/`tano.objects`，外部编辑保护、双版本冲突保留与工作区模块信任，3/3 验收通过）；③ 仓库外独立 tarball 构建 `npm run distros:smoke -- artifacts/core` 对 `board` 与 `csv-viewer` 均通过（含包边界断言、`vue-tsc`、Vitest 与 `vite build`）；④ 同页文档工作台全量构建与全部静态门禁通过，`npm run mcp:smoke` 与 `npm run test:native`（`tano-host` 15/15、`tano-native` 239/239、`tano` 3/3）全通过；冷启动实测浏览器中位数 399 ms（工作区）/ 605 ms（编辑器），Windows/WebView2 桌面端窗口至编辑器 1257 ms（+4.23%，低于 +10% 预算上限，见 [冷启动预算](cold-start-budget.md)）；⑤ `npm run cloud:compat:smoke -- artifacts/core` 验证 `Tano-cloud` 全部 57 处兼容导出并完成兼容代理与 `@tano.page/*` 新导出双路径构建 |

W1 与 W2 可以在 ADR 0002 M7 之前开始，因为它们只增加规则与抽象；W3 起需要 M7 完成，避免同时维护两条启动路径。

## 验收

参照 ADR 0001 D8“仓库内存在不含 Tano 产品语义的示例发行版”，底座的验收是三个发行版同时成立：

1. **无工作区发行版**（`examples/workbench-distros/board` 暂名）：只加载 L0 + L1 和若干沙箱模块，例如一个看板加一个仪表盘。用模块作用域的应用数据存储（仍是条件写入）保存数据，能执行命令、设置、标签与会话恢复、审批安装、热替换与回滚，AUTP 可见，Agent 能改写其中一个模块。
2. **文件工作区但没有 Markdown 的发行版**（如只读代码/CSV 浏览器）：加载 `tano.workspace`，不加载 `tano.editor.markdown` 与 `tano.objects`。外部编辑保护、冲突保留与工作区模块信任全部有效。
3. **同页文档工作台**：完整回归，用户可见行为与拆分前一致；`Tano-cloud` 通过兼容代理与新导出各构建一次。

另需满足：仓库外只安装已发布的 tarball 即可构建 1 和 2；移动端仅沙箱域的约束不变；冷启动预算不回退。

## 反模式

1. 为了方便在底座里加一句 `if (resource.scheme === 'mail')`。底座只按登记表路由，业务判断属于模块。
2. 把“工作区一定存在”的假设带回底座，例如在全局命令里直接读 `workspace.session`。确实需要时，通过可选能力读取，并处理缺席。
3. 在 Rust 宿主里写死视图 ID、业务命令或产品名。
4. 为另一个发行版复制一份 Plugin SDK 或另起一套 manifest。生态只有一个，差别只在发行版提供了哪些能力。
5. 把底座概念（布局、资源、缓冲）下沉进 `@tano/kernel`。
6. 拆包时把目录移动和行为修改放在同一个提交里。

## 设计新功能时的检查清单（在 ADR 0002 清单前按 ADR 0006 E3 与本文两问判定；ADR 0006 提议中，接受后生效）

先按 [ADR 0006 E3](vision/regenerable-substrate.md#e3--设计评审的判定顺序) 依次判定（前一问不通过时不讨论后一问）：

1. **属于 E2 的哪一类？**（可信宿主 / 公开协议 / 用户资产 / 可再生模块；若答可信宿主须通过 ADR 0005 D3.6 原语准入）
2. **能否从种子生成？**（ADR 0005 D0）
3. **依赖方向是什么？**（本文 D1）
4. **人的入口和 Agent 的入口是否对等？**（ADR 0006 E10）
5. **它写入的持久数据是否有数据契约？**（ADR 0006 E7）
6. **没有模型时是否仍能使用？**（ADR 0006 E5）

再核对本文两问：

- **层级**：它属于底座（L1）、领域模块组（L2）还是某个发行版（L3）？在一个没有文件夹、没有 Markdown 的工作台里它还有意义吗？
- **领域泄漏**：如果属于 L1，它是否用到了任何领域概念？如果用到了，应改成由 L2 提供的契约能力。

之后照 ADR 0002 的五问继续：哪个模块、来源与执行域、`requires` / `provides`、卸载降级、AUTP 与 `agent.suite` 可改写性。

## 开放问题与审阅结论

| 编号 | 问题 | 结论 / 状态 |
| --- | --- | --- |
| Q1 | 品牌：平台叫 Tano、文档产品叫“同页”，还是两者沿用同一名称？ | **已定案**：主品牌不退让，平台与旗舰产品统一主品牌 **同页 / Tano**（见附录 B 命名规范表）；底座与旗舰通过层级后缀区分，包名与分发渠道沿用 `@tano.page/*`、`tano.page`、`tanopage.com`、`github.com/tano-page` |
| Q2 | 能力是否引入版本字段，以 ABI 1 增量扩展还是留到 ABI 2 | **已定案**：ABI 1 增量引入可选主版本号整数（`apiVersion?: number`，缺省 `1`），保持内核零依赖极简；完整 semver 范围留待 ABI 2 评估 |
| Q3 | `tano.objects`（对象与关系）是否必须依赖 `tano.workspace`，还是允许在应用数据中独立存储 | **已落地（`37785d4`）**：保留工作区模式的同时，支持在无工作区发行版中基于应用数据提供独立对象存储 |
| Q4 | Plugin V2 的 `tano.*` SDK 命名在第三方发行版中是否保留 | **已定案**：保留，作为生态的统一作者格式；中性别名在 ABI 2 讨论 |
| Q5 | `Tano-cloud` 的迁移窗口：与 W4 同一个 Core 次版本，还是滞后一个次版本 | **已定案**：先作为 `@tano.page/distro-docs` 的扩展消费方（保留 `CloudExtension v1` 与兼容代理），迁移窗口滞后一个 Core 次版本，再按需收敛到显式模块清单 |
| Q6 | 移动端（Android / iOS）上底座的最小形态与 App Store 2.5.2 评估是否需要重做 | **已评估（W5，2026-12-16）**：无需重做架构。① 最小形态：`tano-host` 在 `#[cfg(mobile)]` 下仅保留 `tauri` 基础窗口、dialog/opener/fs 插件与 `host_capabilities` IPC 注册表，自动剔除桌面托盘、看门狗、更新器、OS keyring 及全部桌面域（SSH/Mail/Git/PTY），未链接命令由前端 `nativeInvokeOptional` 视为能力缺席；② App Store 2.5.2：iOS 端保持仅运行随包出厂的固定摘要模块与声明式数据配置，禁用远程动态代码下载/热替换，符合 2.5.2 条款要求 |
| Q7 | D9 有了拓扑顺序之后，启动时是否按拓扑分层并行激活，以回收 0.20.0 的冷启动回退 | **已完成（`8aab195`）**：`buildDependencyGraph` 计算 `topologicalLevels`（含无环可选依赖软层级约束），发行版加载器按层串行、同层并行激活 |
| Q8 | 是否加入 `parallel` / `serial` 收集型事件 | 暂不加入；出现真实消费方时按 ABI 1 增量补上 |
| Q9 | D10 的 `waterfall` 将来是否向沙箱开放（例如只允许改写入参、不允许包裹结果） | 暂不开放；至少等 `bail` 在沙箱中稳定运行一个 Core 次版本后再评估 |

## 附录 A：目录归属（W0 已核对定稿）

覆盖 `packages/workbench/src/` 全部 34 个顶层目录及根入口文件（基于 2026-12-16 提交 `355d0ba` 核实）：

| 层 | `packages/workbench/src/` 顶层目录与入口 |
| --- | --- |
| L1 底座 | 根入口 `App.vue`、`runtime.ts`、`styles.css`、`features.ts`（机制）；目录 `appearance/`、`composables/`（与业务无关者）、`fonts/`、`help/`（框架）、`i18n/`、`kernel-host/`（不含发行版清单 `factory/distro-manifest*`）、`kernel/`（仅宿主桥接 `bridge.ts` 与 `AgentSuiteNotices.vue`）、`platform/`、`plugins/`（仅本地模块管理 + 审批 UI + Plugin V2 基础宿主）、`settings/`（容器与注册表）、`shell/`（去掉文档专属组件）、`stores/ports/` 与通用状态、`styles/`、`tabs/`（去掉文档与数据表专属部分）、`ui-tree/`（基础绑定，不含 `inspector/`）、`windows/`、`assets/`（仅通用 UI 图标，如 `tabler/`） |
| L2 `tano.workspace` | `workspace/`、`files/`、`stores/workspace*.ts` 中的文件事实中枢、`documents/` 中的缓冲与会话（`document-session`、`document-index`） |
| L2 其他 | `documents/editor/` 等编辑部分（`tano.editor.markdown`）、`objects/`、`assistant/`、`file-icons/`、`plugins/catalog/` 等社区工坊/市场目录（可选模块，支持配置目录源或不加载） |
| L3 同页发行版 | `data-tables/`、`git/`、`import/`、`mail/`、`office-preview/`、`plan-sync/`、`plans/`、`ssh/`、`suggestions/`、`templates/`、`updates/`、`ui-tree/inspector/`（`tano.ui-tree-inspector`）、`stores/plans.ts`、`stores/updates.ts`、`kernel/assistant-tools.ts` 与 `tool-definitions.ts`（迁为 `workbench.agent-tools` 贡献）、`kernel-host/factory/distro-manifest*`、`plugins/` 中的出厂插件源码、`assets/` 中的品牌与业务图标素材、发行版清单与 `features.ts` 中的具体开关 |

L2/L3 的划分标准：被两个以上发行版需要的放 L2；只服务同页产品体验的放 L3。归属可以随新发行版出现而上移，但不能下移进 L1。

## 附录 B：品牌、产品与代码命名规范

主品牌统一为 **同页 / Tano**（已注册“同页”“Tano”与 Logo），平台底座与旗舰产品共享主品牌势能，不向外部同名项目退让；仅在需要区分架构层级或衍生产品线时加后缀，在域名与包分发渠道使用已持有的 `tano.page` / `tanopage.com` / `tano-page` 标识。

| 层次 | 中文名 | 英文对外名 | 包名 / 仓库 / 标识符 | 说明 |
| --- | --- | --- | --- | --- |
| **主品牌 / 生态** | **同页** | **Tano** | 域名 `tano.page` / `tanopage.com`；GitHub `tano-page` | Slogan：*Tano — Humans and agents, on the same page.* / *同页 — 人与 Agent，在同一页工作。* |
| **L0 微内核** | **同页内核** | **Tano Kernel** | `@tano.page/kernel` | 零依赖微内核 |
| **L1 通用底座** | **同页底座**（统称 **同页**） | **Tano**（具体指代外壳时称 **Tano Workbench**） | `@tano.page/workbench`、`tano-host`（Rust） | 通用工作台底座，不含文件与具体业务 |
| **L2 领域模块组** | **同页工作区** / **同页对象** / **同页助手** | **Tano Workspace** / **Tano Objects** / **Tano Assistant** | `@tano.page/workspace`；模块 ID `tano.workspace`、`tano.objects`、`tano.assistant` | 可选复用的领域基础设施 |
| **L3 旗舰产品** | **同页**（区分层级时称 **同页文档工作台**） | **Tano**（区分层级时称 **Tano Document Workbench**） | 发行版包 `@tano.page/distro-docs`；云端版 **同页云 / Tano Cloud** | 面向终端用户直接使用主品牌，由发行版清单 `product` 声明 |
| **L3 未来自家产品** | **同页·\<场景\>**（如 同页·智控台 / 同页·数据台） | **Tano \<Scene\>**（如 `Tano Studio` / `Tano Desk`） | `@tano.page/distro-<scene>` | 延续主品牌，通过 `DistroManifest.product` 声明独立身份与图标 |
| **代码 / SDK / 数据** | — | — | SDK `tano.*`；模块 ID `tano.<name>`；存储键 `tano.kernel.*`；工作区目录 `.tano/`；Rust crate 优先 `tano-host` / `tano-native` | 代码与协议层保持纯粹简短的 `tano` 命名空间 |

## 附录 C：W0 初始耦合基线（2026-12-16，提交 `355d0ba`）

统计口径与 `scripts/check/check-boundaries.mjs` 一致（TypeScript AST 解析 `.ts` / `.vue` / `.mjs` 非测试文件的静态 `import` / `export ... from` 与动态 `import()`）：

- **L1 统计范围**：根入口 `App.vue`、`runtime.ts`、`features.ts`；目录 `appearance/`、`composables/`、`fonts/`、`help/`、`i18n/`、`kernel-host/`（排除发行版装配 `factory/distro-manifest*`）、`platform/`、`settings/`、`shell/`、`styles/`、`tabs/`、`ui-tree/`（排除 `inspector/`）、`windows/`；以及 `stores/ports/`、`kernel/bridge.ts`、`kernel/AgentSuiteNotices.vue`。
- **总基线**：**77 个** L1 非测试文件，共 **183 条**去重跨层 import 边（已固化至 `scripts/check/l1-layer-ratchet.json`；相较初查 76 文件，额外纳入了 `kernel/assistant-tools` 与 `kernel/tool-definitions` 目标）。

### 按目标分层统计

| 目标分组 | 涉及 L1 文件数（去重） | Import 边数 | 目标目录明细（去重文件数） |
| --- | --- | --- | --- |
| L2 `tano.workspace` 目录 | 45 | 106 | `documents/` (24)、`workspace/` (23)、`files/` (20) |
| L2 `stores/workspace*.ts` | 44 | 47 | `stores/workspace*` (44) |
| L2 其他领域目录 | 8 | 9 | `assistant/` (5)、`file-icons/` (2)、`objects/` (2) |
| L3 业务目录 | 17 | 23 | `plugins/` (11)、`updates/` (2)、`plans/` (2)、`import/` (1)、`ssh/` (1)、`data-tables/` (1)、`mail/` (1)、`kernel/assistant-tools` & `tool-definitions` (1) |
| **合计（去重文件 / 去重边数）** | **77** | **183** | 已在 W1 固化至 `scripts/check/l1-layer-ratchet.json`，只减不增，W3 结束时清零 |

### 按 L1 来源目录分布

| L1 来源目录 | 违规文件数 | 主要耦合来源说明 |
| --- | --- | --- |
| `shell/` | 26 | `stores/workspace*`、文档/文件组件与工具栏 |
| `composables/` | 16 | `stores/workspace*`、`documents/`、`files/`、`workspace/`、`file-icons/` |
| `settings/` | 14 | 尚未纳入 ADR 0002 外壳隔离；直接引用 `plugins/`、`updates/`、`plans/`、`assistant/`、`ssh/` 与工作区设置 |
| `kernel-host/` | 8 | `plugins/` 桥接与目录、`assistant/conversation`、工作区模块信任与文档能力 |
| `tabs/` | 3 | 文档标签逻辑、`plugins/components/PluginIcon`、`data-tables/` |
| 根入口（`App.vue` / `runtime.ts`） | 2 | 工作区装配及 `runtime.ts` 对 `objects/`、`plugins/`、`import/`、`assistant/` 的聚合导出 |
| `stores/ports/` | 2 | 工作区类型与文档/文件桥接 |
| `windows/` | 2 | 辅助窗口对工作区/文档状态的引用 |
| `appearance/`、`help/`、`ui-tree/` | 各 1（共 3） | `file-icons/`、`plugins/`、`objects/`、`assistant/`、`mail/types` |
