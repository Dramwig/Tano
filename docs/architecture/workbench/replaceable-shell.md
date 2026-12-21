# ADR 0007：意图型贡献点与可替换外壳——底座再拆分

> SPDX-License-Identifier: Apache-2.0

| 项 | 内容 |
| --- | --- |
| 状态 | 已接受（2026-12-21，清洁基线 `465a42f`）。P0–P1 已完成，P2–P4 已在 `replaceableShell` `dev` 开关下实施，见[附录 B](#附录-b阶段执行记录) |
| 范围 | 公共 Core（`Tano`）：`@tano.page/protocol` 的贡献点与外壳能力、`@tano.page/workbench` 底座职责拆分、出厂外壳模块、可信宿主的审批与恢复界面；[发行版宿主 API](distro-api.md) 签名快照 |
| 关系 | 落实 [ADR 0006](../vision/regenerable-substrate.md) E6（底座不带界面范式），并服务 E4 的 T3（外壳可替换）与 E8.3（验收用例不依赖外壳）。修订 [ADR 0003](../workbench-platform.md) D2、D4 与 [ADR 0005](composable-product.md) D1.3、D3、附录 A |
| 前置 | 不阻塞 ADR 0005 C2。**阶段 P1（落实决策 S2）必须在 `WORKBENCH_API_VERSION` 从当前 `0.1.0` 升到 `1.0` 之前完成**；P3 依赖 ADR 0005 C3 的看板模块 |

## 背景

ADR 0003 写明“底座本身也是一个出厂受信模块”，形式上符合“内核之外皆模块”。ADR 0006 E6 指出，“一切皆模块”允许契约强定义，但要求实现可替换。按这个标准检查 `ae15595`，有三个问题：

1. **契约固化了一种界面范式。** `sidebarItems`、`topbarItems`、`headerItems`、`regions` 描述的是 IDE 式布局中的**位置**（活动栏、侧栏、顶栏、区域），不是模块的**意图**。模块声明“放进侧栏”，就默认世界上只有一种外壳。
2. **只有一个实现，事实上不可替换。** 所有业务模块都直接面向这套布局编写，受信模块还直接交付 Vue 组件。理论上可以换底座，实际一换就全部失效。
3. **范式进入了种子和可生成边界。** ADR 0005 D1.3 把“L1 渲染面”列为种子的运行依赖，D3 把“UI 渲染面”原语定义为“底座贡献点”。结果是 Agent 能生成的软件都只能长成工作台里的一个标签页，对话优先、画布优先、移动卡片式等形态都在可生成边界之外。

`WORKBENCH_API_VERSION` 一旦冻结为 `1.0`，按位置命名的贡献点就会进入兼容承诺，旧入口至少要保留到下一个 Core 主版本，迁移成本和双轨维护时间都会成倍增加。

## 目标

1. 底座职责按信任机制、中性协议、外壳三类重新归属。
2. 公开贡献点只表达意图，`1.0` 签名快照中没有按位置命名的贡献点。
3. 外壳成为可停用、可替换、可由 Agent 生成的模块；外壳缺席时，模块、审批与恢复照常工作。
4. 同一个生成的模块，不改代码，可以在不同外壳下运行并通过验收。

非目标：

- 不改内核 ABI，不新增内核概念。
- 不在本文定案 AUTP 是否兼作渲染协议（Q1）。
- 不要求出厂外壳在本文范围内下沉为沙箱模块（Q3）。
- 不重做现有工作台的视觉与交互；出厂外壳在用户看来应与现状一致。

## 术语

| 术语 | 含义 |
| --- | --- |
| 外壳（Shell） | 把模块贡献的视图、导航、状态、动作与命令摆放成具体界面的模块，提供 `shell.host` 能力 |
| 出厂外壳 | `tano.shell.workbench`，承载现有工作台布局，`origin: factory` |
| 意图型贡献点 | 描述“提供了什么”（视图、导航入口、状态、动作）而不描述“放在哪里”的贡献点 |
| 提示（Hint） | 意图型贡献可以附带的建议，例如“建议常驻可见”“高频”。外壳可以忽略 |
| 可信最小界面 | 可信宿主自己渲染的审批、授权与恢复界面，不经过任何外壳 |

## 决策

### S1 · 底座拆为信任机制、中性协议与外壳

ADR 0003 D2 的底座职责重新归类如下：

| 类别 | 现属底座的内容 | 归属 |
| --- | --- | --- |
| **信任机制** | 内核审批与信任的宿主呈现、受信 ↔ 沙箱能力桥、启动保护与恢复入口、“不提供绕开条件写入的通道”、`agent.suite` / `agent.chat` 的宿主接线 | 可信宿主。**不得依赖任何外壳** |
| **中性协议** | 资源 URI、缓冲协议、命令、设置 schema、通知、Agent 工具贡献点、AUTP 基础绑定、作用域会话存储、发行版加载与清单格式、主题 tokens、i18n 框架 | `@tano.page/protocol` 中的公开协议及其注册表，不含布局假设 |
| **外壳范式** | 桌面窗口框架、分屏与停靠、标签栏、活动栏与侧栏容器、顶栏与状态栏、命令面板的呈现、弹窗与菜单容器、表单控件皮肤、滚动条体系、模块管理界面的呈现 | 出厂外壳 `tano.shell.workbench`（可再生模块） |

判定规则延续 ADR 0003 D2 并再往下推一层：**只在某种布局下才有意义的东西，不属于底座。**

### S2 · 贡献点表达意图，不表达位置

1. 公开贡献点只描述模块提供了什么。摆放由外壳决定，用户可以在外壳内调整。
2. 现有贡献点的目标映射：

   | 现有贡献点 | 目标 | 说明 |
   | --- | --- | --- |
   | `tabViews` | 并入 `workbench.views` | `workbench.views` 已存在；视图本身是意图，去掉“标签页”的假设 |
   | `sidebarItems` | `workbench.navigation`（新增） | 导航入口。工作台外壳放进侧栏，对话外壳可以放进菜单 |
   | `topbarItems`、`headerItems` | `workbench.view-status`、`workbench.view-actions`、`workbench.status`（新增） | 按含义分为视图状态、视图动作与全局状态 |
   | `workbench.view-toolbar` | 并入 `workbench.view-actions` | 是否以工具栏形式呈现由外壳决定 |
   | `regions` | `shell.workbench.*`（外壳私有） | 布局区域只对出厂外壳有意义，不进入公开 API |
   | `commands`、`commandSources`、`settingsPages`、`settingSections`、`settings`、`services`、`uiTreeProviders` | 保留 | 已经是意图型 |
   | `workbench.resources`、`workbench.agent-tools`、`workbench.buffers` | 保留 | 中性协议 |

3. 迁移期间旧贡献点保留为 `@deprecated` 别名，由出厂外壳翻译为意图型贡献；签名快照与 [发行版宿主 API](distro-api.md) 同步更新。别名的删除窗口按发行版宿主 API 现有的弃用规则执行。
4. 意图型贡献可以携带提示。外壳可以忽略提示，模块不能依赖提示生效。
5. 新增贡献点必须先通过 S1 的判定规则；按位置命名的贡献点不再接受。

### S3 · 外壳是可替换的模块

1. 外壳模块提供 `shell.host` 能力：把已注册的视图、导航、状态、动作和命令摆放成界面，并呈现中性协议中需要呈现的部分（未保存确认、冲突提示、通知）。每个窗口作用域只有一个生效的外壳。
2. 出厂外壳 `tano.shell.workbench` 承载现有工作台布局，登记在 [发行版清单](../../../packages/distro-docs/src/kernel-host/factory/distro-manifest.ts) 中。它位于同步渲染路径并使用 Vue 组件，暂时属于受信域；S5 的渲染面就绪后再评估下沉。
3. **无外壳降级**：外壳缺席、崩溃或被停用时，其他模块继续运行；审批与恢复通过可信最小界面呈现（S4）；AUTP 仍能读取语义树，Agent 可以经 Gateway 继续工作，并提议恢复外壳。
4. 外壳与其他模块一样经 ADR 0005 D7 替换：候选外壳在 stage 中加载，切换失败时回到上一个外壳，再失败则回到出厂外壳。
5. ADR 0005 的套件、档案与首页解析不按外壳 id 分支；档案可以记录所选外壳。
6. `agent.suite` 可以生成、改写外壳并热替换；外壳的 AUTP 树只描述摆放结构，模块自己的语义子树不因外壳不同而改变。

### S4 · 信任界面独立于外壳

1. 审批卡片、能力授权、恢复入口与出厂恢复由可信最小界面渲染，不经过任何外壳贡献点，不使用外壳的组件、主题或布局。
2. 外壳可以提供“打开审批”的入口，但不能渲染、裁剪或预填审批内容；替换外壳不能获得任何新授权（延续 ADR 0005 D2）。
3. 验收时分别在出厂外壳、替代外壳与无外壳三种状态下验证审批与恢复。

### S5 · 渲染面与界面框架解耦

1. 沙箱模块通过框架无关的渲染面贡献界面（现有的 opaque iframe 视图就属于这一类）。外壳只负责承载，不要求模块使用 Vue。
2. 受信模块直接交付 Vue 组件属于过渡状态。ADR 0005 附录 A 的“缺失原语”栏增加“依赖外壳框架”一项，作为下沉候选的阻塞原因之一。
3. ADR 0005 D3 原语表中“UI 渲染面”的限定，从“底座贡献点”改为“意图型贡献点与框架无关渲染面”。

### S6 · 验收用例与外壳无关

落实 ADR 0006 E8.3：

1. 模块验收用例只通过模块自己的 AUTP 子树与能力接口定位和断言，不使用外壳的布局路径、区域 id 或屏幕坐标。
2. AUTP 绑定需要为每个模块提供稳定的子树根，使用例可以在不同外壳下找到同一个模块。
3. ADR 0005 C2 / C3 生成的用例按本条编写；不满足本条的现有用例在 P3 阶段迁移。

### 考虑过但未采纳

| 方案 | 不采纳的原因 |
| --- | --- |
| 保持单一底座实现，只承诺“理论上可替换” | 唯一实现加按位置命名的贡献点，冻结 `1.0` 后事实上不可替换，形成 VS Code 式的固定 workbench，Agent 生成的软件也被限定为标签页 |
| `1.0` 冻结后再迁移贡献点 | 兼容承诺要求旧入口保留到下一个 Core 主版本，迁移与双轨维护成本成倍增加 |
| 把外壳并入可信宿主 | 会把界面范式带进不可生成区，与 ADR 0005 D0 冲突；可信宿主只保留审批与恢复所需的最小界面 |
| 允许一个窗口内同时运行多个外壳 | 摆放冲突与焦点归属难以定义；嵌入需求可以用视图解决（Q2） |
| 现在就定 AUTP 为渲染协议 | 涉及性能、表现力与上游标准演进，风险过高；先在极简外壳中做实验（Q1） |

## 对既有 ADR 的修订

已于 2026-12-21 接受生效：

| 文档 | 位置 | 修订 |
| --- | --- | --- |
| ADR 0003 | D2 职责清单 | 按 S1 把底座职责分为信任机制、中性协议与外壳范式；外壳范式移入 `tano.shell.workbench` |
| ADR 0003 | D4 贡献点调整 | 按 S2 映射为意图型贡献点；`regions` 改为外壳私有 |
| ADR 0005 | D1.3 种子发行版 | “L1 渲染面”改为“一个外壳提供方（出厂为 `tano.shell.workbench`）”；审批与恢复按 S4 不依赖外壳 |
| ADR 0005 | D3 原语表 | “UI 渲染面”的限定改为“意图型贡献点与框架无关渲染面”（S5） |
| ADR 0005 | 附录 A | 每个受信模块增加“依赖外壳框架”一栏 |
| 发行版宿主 API | 贡献点与签名快照 | 按 S2 更新，标注弃用别名与删除窗口 |

## 实施阶段

决策编号用 S1–S6，阶段编号用 P0–P4，二者不对应。

| 阶段 | 内容 | 退出条件 |
| --- | --- | --- |
| P0 | 本文定案；把底座现有文件与职责按决策 S1 归类；列出全部贡献点的“位置 / 意图”分类及每个出厂模块的使用情况 | 归类表写入附录 A，记录 SHA 与方法 |
| P1 | **意图型贡献点**：新增 `workbench.navigation`、`workbench.status`，`tabViews` 并入 `workbench.views`，`view-toolbar` 并入 `view-actions`；旧贡献点改为 `@deprecated` 别名，由出厂外壳翻译 | **在 `WORKBENCH_API_VERSION` 1.0 之前完成**；出厂模块不再使用按位置命名的贡献点；签名快照更新；`boundary:check` 通过 |
| P2 | **信任界面迁出**：审批、授权与恢复改由可信最小界面渲染 | 停用出厂外壳后，审批与恢复仍可用；替换外壳不带来新授权 |
| P3 | **外壳模块化**：外壳范式抽为 `tano.shell.workbench`，提供 `shell.host`；示例中提供一个极简替代外壳；现有验收用例按决策 S6 迁移 | ADR 0005 C3 生成的看板不改代码，在出厂外壳与极简外壳下都通过验收；三种外壳状态下审批与恢复可用；出厂外壳在用户看来与现状一致 |
| P4 | **外壳可生成**：`agent.suite` 从种子生成一个外壳并经 ADR 0005 D7 热替换 | 生成外壳失败时自动回退；记录 ADR 0006 T3 的外壳部分结果 |

新增的未完成功能在 [features.ts](../../../packages/workbench/src/features.ts) 中登记为 `dev`，外壳替换使用 `replaceableShell`，按 [功能开关规则](../../development/feature-gating.md) 推进。

依赖关系：P1 不依赖其他阶段，但受 `1.0` 冻结时间约束，优先级最高；P2 可与 P1 并行；P3 依赖 P1、P2 与 ADR 0005 C3；P4 依赖 P3 与 ADR 0005 C2。

## 验收

1. **贡献点无位置假设**：`1.0` 签名快照中没有按位置命名的公开贡献点。
2. **外壳可替换**：同一组模块在出厂外壳、极简外壳与无外壳状态下运行；无外壳时模块不崩溃，AUTP 可读，审批与恢复可用；替换外壳不带来任何新授权。
3. **生成模块与外壳无关**：同一个生成的看板模块不改代码，在两种外壳下通过同一组验收用例。
4. **外观不回退**：出厂外壳下的界面与交互和迁移前一致，冷启动与输入延迟不超出 [冷启动预算](../cold-start-budget.md)。
5. **不变量不回退**：AGENTS.md 的数据不变量、ADR 0005 D2 的安全不变量与 ADR 0001 D2 弱自举继续成立；实施后运行 `npm run check`、`docs:check`、`boundary:check` 与相应原生验证。

## 反模式

1. 新增按位置命名的公开贡献点（“放进侧栏”“放进顶栏”），而不是描述模块提供了什么。
2. 审批、授权或恢复界面依赖外壳的组件、主题或布局。
3. 模块依赖提示生效，或读取外壳私有的 `shell.workbench.*` 区域。
4. 验收用例按外壳布局路径、区域 id 或坐标定位元素。
5. 套件、档案或首页解析按外壳 id 写分支。
6. 为了让新外壳可用而修改业务模块代码。

## 开放问题

| 编号 | 问题 | 倾向 |
| --- | --- | --- |
| Q1 | AUTP 是否兼作渲染协议：模块输出语义 UI 树，外壳负责渲染，Agent 读取同一棵树 | 方向有吸引力，“人与 Agent 同页”在结构上就是同一份东西；但涉及性能、表现力与上游标准演进。先在 S3 的极简外壳中做实验，不定案 |
| Q2 | 一个窗口内是否允许多个外壳并存（例如工作台中嵌入对话外壳） | 本文范围内每个窗口作用域只有一个外壳；嵌入需求用视图解决 |
| Q3 | 出厂外壳何时可以下沉为沙箱模块 | 取决于 Q1 与 S5 渲染面的性能；以冷启动与输入延迟预算为准 |
| Q4 | 提示的词表如何治理 | 先只定义少量通用提示，外壳之间不一致时以“可忽略”为准；不让提示变相成为位置 |

## 附录 A：底座职责与贡献点归类（P0 填写）

测量于 2026-12-18，基于 `ae15595` 加未提交工作区。A.1 中标“新增”的条目已有代码，但完成程度见附录 B；A.2 的“当前使用模块”一栏仍然成立，P1 尚未把出厂模块迁出位置型贡献点。

### A.1 `@tano.page/workbench/src/` 目录归类（按 S1）

| 目录 / 入口 | 当前归属 | S1 目标归属 | 说明与迁移阶段 |
| --- | --- | --- | --- |
| `kernel-host/kernel/`（`approval.ts`、`client-kernel.ts`、`preflight.ts`、`repository.ts`、`restore-agent.ts`、`sandbox-executor.ts`、`window-bar.ts`、`tano-sdk-capabilities.ts`、`workspace-capabilities.ts`） | 底座 | **信任机制（可信宿主）** | 零外壳依赖；P2 去除 `window-bar.ts` 对 `.desktop-window-actions` 的外壳类名耦合 |
| `kernel-host/trust-surface/`（P2 新增） | — | **信任机制（可信宿主）** | 独立可信最小界面（审批、授权、恢复出厂外壳/Agent） |
| `kernel-host/shell-manager.ts`（P3 新增） | — | **信任机制（可信宿主）** | 单窗口唯一 `shell.host` 生命周期管理、失败回退与无外壳降级 |
| `kernel-host/agent-suite/`、`kernel-host/workspace-modules/`、`seed/`、`composition/approval.ts`、`composition/install-lock.ts` | 底座 | **信任机制（可信宿主）** | 出厂种子副本、工作区信任、组合审批与安装锁 |
| `kernel-host/factory/`、`kernel-host/boot.ts`、`kernel-host/tano-workbench-module.ts`、`kernel-host/sandbox-workbench/` | 底座 | **信任机制 + 中性协议接线** | P3 将桌面外壳 Vue 根视图挂载从 `tano-workbench-module.ts` 拆入 `tano.shell.workbench` |
| `shell/contracts/`、`shell/contributions/`、`composition/`（除审批外）、`settings/registry/`、`ui-tree/`（`registry.ts`、`dom/`、`visual/`、`vue/`）、`i18n/`、`platform/`、`features.ts`、`distro-api/` | 底座 | **中性协议（公开协议 + 注册表）** | P1 将贡献点迁为意图型；P3 将 `ui-tree` 拆为外壳无关的模块子树根 |
| `shell/components/`、`shell/layout/`、`shell/navigation/`、`tabs/`、`composables/tabs/`、`windows/`、`appearance/`、`styles/`、`fonts/`、`assets/`、`file-icons/`、`help/`、`settings/components/`、`plugins/`（管理界面部分）、`stores/`（外壳布局状态） | 底座 | **外壳范式（`tano.shell.workbench`）** | 桌面窗口框架、分屏/停靠、标签栏、侧栏/顶栏/状态栏、命令面板与皮肤；P3 归入出厂外壳模块 |

### A.2 现有贡献点归类与使用矩阵（按 S2）

| 现有键 / 能力名 | 分类 | S2 目标 | 当前使用模块（`distro-docs` / `workbench` / `Tano-cloud`） | 阶段 |
| --- | --- | --- | --- | --- |
| `tabViews`（`workbench.factory.tab-views`） | 位置型 | 并入 `views`（`workbench.views`） | `tano.plans`、`tano.mail`、`tano.graph`、`tano.assistant`、`tano.plugins`、`sandbox-workbench`、`Tano-cloud/cloud-kernel-boot.ts` | P1 |
| `sidebarItems`（`workbench.factory.sidebar-items`） | 位置型 | `navigation`（`workbench.navigation`） | `tano.plans`、`tano.mail`、`tano.assistant`、`tano.plugins`、`sandbox-workbench`、`Tano-cloud/cloud-kernel-boot.ts` | P1 |
| `headerItems`（`workbench.factory.header-items`） | 位置型 | 拆入 `navigation` / `viewActions` / `status` | `tano.workspace`、`tano.graph`、`Tano-cloud/cloud-kernel-boot.ts` | P1 |
| `topbarItems`（`workbench.factory.topbar-items`） | 位置型 | 拆入 `status`（`workbench.status`）/ `viewStatusItems` / `viewActionItems` | `tano.workspace`、`tano.plans`、`tano.graph`、`tano.data-tables`、`tano.ssh`、`tano.git`、`tano.suggestions`、`Tano-cloud/cloud-kernel-boot.ts` | P1 |
| `viewToolbarItems`（`workbench.view-toolbar`） | 位置型 | 并入 `viewActionItems`（`workbench.view-actions`） | `tano.editor.markdown` | P1 |
| `documentToolItems`（`workbench.factory.document-tools`） | 位置型（已弃用） | 并入 `viewActionItems`（`workbench.view-actions`） | `Tano-cloud/cloud-kernel-boot.ts` | P1 |
| `regions`（`workbench.factory.regions`） | 外壳私有 | 改为 `shell.workbench.regions`（不进公开 1.0） | `tano.workspace`、`tano.editor.markdown`、`tano.plans`、`tano.assistant`、`tano.plugins`、`tano.data-tables`、`tano.objects`、`tano.ssh`、`tano.git`、`tano.updates`、`tano.import`、`tano.ui-tree-inspector`、`Tano-cloud/cloud-kernel-boot.ts` | P1 / P3 |
| `viewStatusItems`（`workbench.view-status`） | 意图型 | 保留 | `tano.editor.markdown` | 保留 |
| `viewActionItems`（`workbench.view-actions`） | 意图型 | 保留（吸收工具栏） | `tano.editor.markdown` | P1 |
| `commands`（`workbench.factory.commands` → `workbench.commands`） | 意图型 | 保留（提供中性别名） | `tano.plans`、`tano.graph`、`tano.models`、`tano.agent-harness`、`tano.assistant`、`tano.model-gateway`、`tano.templates`、`tano.plugins`、`tano.data-tables`、`tano.ssh`、`tano.git`、`tano.updates`、`tano.import`、`tano.ui-tree-inspector` | P1 |
| `commandSources`（`workbench.factory.command-sources`） | 意图型 | 保留 | `tano.editor.markdown` | 保留 |
| `settingsPages` / `settingSections` / `settings` | 意图型 | 保留 | `tano.editor.markdown`、`tano.plans`、沙箱声明式设置 | 保留 |
| `services`（`workbench.factory.services`） | 意图型 | 保留 | `tano.workspace`、`tano.editor.markdown`、`tano.plans`、`tano.assistant`、`tano.templates`、`tano.plugins`、`tano.updates`、`tano.suggestions`、`tano.import` | 保留 |
| `uiTreeProviders`（`workbench.factory.ui-tree`） | 意图型 | 保留（S6 补稳定模块子树根） | `tano.workspace`、`tano.editor.markdown`、`tano.plugins`、`tano.data-tables`、`tano.git` | P3 |
| `fileHandlers`（`workbench.factory.file-handlers`） | 领域契约 | 保留过渡（由 `workspace.file-handlers` 承接） | `tano.workspace`、`tano.editor.markdown`、`tano.data-tables`、`tano.attachments` | 保留 |
| `resources`（`workbench.resources`）、`buffers`（`workbench.buffers`）、`agentTools`（`workbench.agent-tools`） | 中性协议 | 保留 | `tano.workspace`、`tano.agent-harness`、`tano.agent-gateway`、`tano.execution` | 保留 |

## 附录 B：阶段执行记录

2026-12-18 复核，基于 `ae15595` 加未提交工作区，Windows x64。验证命令：`npm run check` 在测试阶段停止（605 个测试文件中 604 通过；失败用例 `scripts/dev/dev-desktop.test.mjs` 与本次改动无关，相关文件与 HEAD 一致）；`build`、`mcp:build`、`docs:check`、`distro:digests:check`、`distro:api:check`、`boundary:check`、`structure:check`、`appearance:check` 单独运行均通过。

| 阶段 | 状态 | 已完成 | 未达到的退出条件 |
| --- | --- | --- | --- |
| P0 | **完成** | 附录 A 的目录归类与贡献点使用矩阵 | — |
| P1 | **完成（待提交后复测）** | 第一轮：`@tano.page/protocol` 新增 `contributions.ts`（意图型能力名、弃用别名映射）与 `shell-host.ts`；注册表新增 `views`、`navigation`、`status`；出厂清单与 Tano-cloud 改用新能力名。第二轮（2026-12-18）：出厂模块（workspace、markdown、plans、mail、graph、assistant、plugins、data-tables、git、ssh、suggestions）与示例全部改用 `views`、`navigation`、`status`、`viewStatusItems`、`viewActionItems`；0.x 顶栏条目按含义拆分——全局状态（git、ssh）→ `status`，视图状态（面包屑、日历日期）→ `viewStatusItems`，视图控件（数据表、图谱、修订模式、日历视图、文档菜单）→ `viewActionItems`，旧侧栏顶部入口（查找、图谱）→ `navigation` 加 `priority: 'secondary'`；`ContributionHints` 删除 `placement` 与 `role`，只保留重要性与分组；出厂外壳的摆放规则集中在 `shell/navigation/placement.ts`，外壳组件、`ui-tree-host.ts` 与延迟加载的恢复逻辑都改读意图型键；`ViewSlotContribution` 增加可选 `label`，`component` 改为可选；签名快照已更新。验证：相关包 3156 个测试中，本阶段涉及的全部通过（另有 3 个失败来自同时进行的 terminal 模块与 `NewTabPicker.vue` 改动）；`distro:api:check`、`distro:digests:check`、`boundary:check`、`structure:check` 通过；浏览器演示中文档页、日历页顶栏与侧栏导航、侧栏顶部入口与改动前一致 | 0.x 旧键（`tabViews` 等）仍作为 `@deprecated` 别名供第三方使用，删除窗口按发行版宿主 API 的弃用规则；外壳会把旧键 `section` 继续按原位置摆放 |
| P2 | **完成（`dev` 开关下，待提交后复测）** | `kernel-host/trust-surface/decision-dialog.ts` 提供统一的 `presentTrustedDecision` 原语（`event.isTrusted` 批准校验、默认聚焦拒绝、系统配色、零外壳组件/主题变量/Pinia 依赖）；外壳切换与生成外壳激活、组合变更与 Agent 提议调整组合（`composition/approval.ts`）、沙箱模块运行批准（`kernel-host/kernel/approval.ts`）、插件权限授权（`plugins/runtime/kernel-plugin-bridge.ts`）、恢复出厂 Agent（`kernel-host/kernel/restore-agent.ts`）与恢复出厂对话界面（`client-kernel.ts`，移除 `window.confirm`）已全部统一经由 `presentTrustedDecision` 呈现并删除重复 `<dialog>` 实现；`window-bar.ts` 去除 `.desktop-window-actions` 与 `var(--*)` 主题变量耦合；外壳仅获冻结的只读 `TrustedSurfaceTrigger`；单元测试已验证出厂外壳与无外壳（停用 `tano.shell.workbench`）下全部审批/恢复入口可用且替换外壳不带来新授权 | 仍在 `replaceableShell`（`dev`）开关下未默认启用；真实替代外壳与无外壳的浏览器/桌面 E2E 验收待 P3 外壳模块化完成后补齐；`seed/transport/view.ts` 的只读会话隔离展示窗为独立内容视图，不在 `presentDecision` 决策范围内 |
| P3 | **基本完成（`dev` 开关下，待 C3 原包导入与提交后复测）** | `examples/workbench-distros/minimal-shell` 已具备 `manifest.json`、`package.json` 与 `shell.host` 声明，仅消费 5 个意图型贡献点（`views`、`navigation`、`status`、`viewStatusItems`、`viewActionItems`），并由 `replaceable-shell.test.ts` 直接导入（已删除内联副本）；`ui-tree/module-roots.ts` 已接入运行中的 `WorkbenchUiTreeHost` 与 `workbench-binding.ts`，为所有已注册模块提供稳定的 `module:<id>` 子树根（含 `/` 子路径展开）；`replaceable-shell.test.ts` 通过真实 `@tano.page/kernel` 沙箱加载 `examples/workbench-distros/board` 的 `board.kanban` 沙箱模块，在出厂外壳、极简外壳与无外壳三种状态下通过同一组基于 `module:board.kanban` AUTP 与能力接口的验收用例；核心外壳范式目录（`shell/components`、`shell/layout`、`shell/navigation`、`tabs`、`windows`）已迁入 `packages/workbench/src/shells/workbench/`（`tano.shell.workbench` 模块边界），包导出路径保持兼容 | 仓库中的 ADR 0005 C3 证据（`evidence/seed/board-attempt-4.json`）仅存谱系回执、未入库 `local.persistent-kanban`（`e1437ae5...`）的原包源码，跨外壳验收当前使用内核沙箱运行的 `board.kanban` 真实沙箱包代替；其余辅助外壳资产（`appearance`、`styles`、`fonts`、`assets`、`help`、`stores` 布局状态）暂留在 `@tano.page/workbench` 根下；`replaceableShell` 仍在 `dev` 开关下 |
| P4 | **完成（`dev` 开关下，待真实模型生成复验）** | `preflight.ts` 新增 `shell.host` 预检规则（禁止申请 `kernel.modules`、允许携带 UI）；`tool-definitions.ts`（打包进 `agent.suite`）补充可替换外壳生成提示；`shell-manager.ts` 新增 `reportRuntimeFault` 与委托宿主异常保护，支持激活后运行时崩溃自动回退（上一个外壳 → 出厂外壳 → 无外壳降级）；`shell-bootstrap.ts` 新增 `createKernelShellDefinition`、`activateInstalledGeneratedShell`、`reportGeneratedShellFault` 并接入生产代码 `tano-workbench-module.ts`（`shell.host` 能力）与 `kernel-host/index.ts`；`shell-bootstrap.test.ts` 端到端验证了 `agent.suite` 经 ADR 0005 D7 单一路径（`kernel_create_module` → `kernel_stage` → `trust-surface` 可信审批 → `kernel_install` 写入用户层）生成外壳、热替换、注入运行时故障后自动回退至上一个外壳及出厂外壳 | 仍在 `replaceableShell`（`dev`）开关下未默认启用；端到端测试采用进程内确定性沙箱执行器验证 `agent.suite` D7 路径与故障回退，真实外部模型在线生成外壳的实测留待正式评估阶段补录 |
