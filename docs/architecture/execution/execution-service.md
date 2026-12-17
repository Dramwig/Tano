# ADR 0004：独立执行服务与 Agent 运行时（Execution Service & Agent Runtime）

> SPDX-License-Identifier: Apache-2.0

| 项 | 内容 |
| --- | --- |
| 状态 | 已接受（开发预览收口中，2026-12-17；X0–X1 已完成；X2–X4 代码与单测已完成，处于 `executionService` `dev` 开关后且原生侧确认已随 Core `0.22.1` 落地；X5 已完成 Cloud 服务端路由与本地 runner，生产沙箱池未接；X6 已完成单元测试级红队与桌面开发频道原生确认实机核验，真实 SSH 远端联调未验） |
| 范围 | 公共 Core（`Tano`：`@tano.page/protocol/execution`、L2 模块 `tano.execution`、`tano-native` 显式可选 Cargo feature `execution`，正式版默认不编入）；`Tano-cloud` 与第三方发行版作为云端/自定义执行后端提供方 |
| 关系 | 建立在 [ADR 0001](../agent-native-kernel.md)（微内核）、[ADR 0002](../agent-kernel-full-modularization.md)（内核之外皆模块）与 [ADR 0003](../workbench-platform.md)（通用工作台底座，W0–W7 已完成）之上，正式落盘[产品方向](../product-strategy.md)中的 **P3：执行服务** |
| 前置 | Core `0.21.0` 已发布（10 包分发与 `tano-host` 拆分完成）；`tano.ssh` 已提供 SSH 主机与远端工作区基础能力；统一 Agent Gateway 与提案审阅机制已就绪 |

## 背景与问题

当前 Tano 已经打通了「文件事实源（File）→ 对象关系（Object）→ 视图（View）→ 受控 Agent 提案」的知识与协作闭环，但仍缺少**可控的计算与代码执行层**：

1. **Agent 只能“改文档”，不能“跑验证”**：在科研实验、数据分析、代码审阅和自动化报告场景中，人类与 Agent 需要运行脚本、复现实验、执行测试或构建产物，再把结果沉淀回工作区文档与对象。
2. **现有 `tano.ssh` 只覆盖远程文件与外部终端**：`tano.ssh` 支持远程工作区浏览和唤起外部终端，但缺少结构化任务提交、流式日志、超时/取消、产物回流与 Agent 可调用的统一执行契约。
3. **执行特权不能进入工作区主进程**：[产品方向](../product-strategy.md)明确规定“执行环境、终端和网络权限不默认进入工作区主进程”。如果为了省事在桌面宿主或插件里直接拼 `child_process` / `std::process::Command`，会破坏外部编辑保护（`baseHash`）、工作区信任边界、移动端仅沙箱域约束以及多发行版复用。

本 ADR 定义一套**与工作区解耦、与底座分层对齐、面向人与 Agent 共享的独立执行服务架构**。

## 目标与非目标

### 目标
- **统一执行抽象**：用同一套协议和任务状态机接入本地受限进程、本地容器、远程 SSH 算力节点与云端托管沙箱/GPU。
- **严格隔离与可审阅回流**：默认不让执行进程直接覆写用户工作区文件；所有回流产物经过审阅提案与 `baseHash` 条件写入，并保留完整来源引用（File → Job → Artifact → Object）。
- **底座与产品解耦**：执行服务作为 L2 可选领域模块与可选原生 feature，无执行需求的发行版（如纯看板、移动端最小版）零开销、零特权。
- **人与 Agent 同页协作**：人类在任务面板中看到的进度、日志、审批与产物，与 Agent 通过统一工具集和 AUTP 操作的是同一份执行事实。

### 非目标
- 不把 Tano 变成完整的云 IDE 或容器编排平台（不做 Kubernetes 调度器、不做通用 Web 终端模拟器替代品）。
- 不把原始执行日志、大体积中间产物或二进制模型权重放进工作区根目录或 `.tano/`。
- 不改变 Markdown 作为内容事实源的铁律，不绕过外部编辑保护与工作区信任机制。

---

## 核心设计决策

### E1：分层归属与包边界（遵守 ADR 0003）

| 层次 | 落点 | 职责与约束 |
| --- | --- | --- |
| **L0 内核** | `@tano.page/kernel` | **不改动**。继续只提供能力注册、审批、`bail` 拦截与生命周期机制 |
| **L1 通用底座** | `@tano.page/workbench`、`crates/tano-host` | **零执行业务逻辑**。仅提供通用标签/面板挂载槽、命令注册、设置页与 AUTP 宿主 |
| **L2 协议与执行模块** | `@tano.page/protocol/execution`（纯类型与校验，与负责文档编辑工具循环的 `@tano.page/protocol/assistant-execution` 严格区分）+ 独立可选 Core 包 `@tano.page/execution`（模块 `tano.execution`；`dev` 期先作为内部 workspace 包，待 X2/X4 稳定后纳入公开 Core 分发集合） | 定义 `ExecutionBackend`、`ExecutionJob`、`ExecutionReceipt`、任务控制器、审批协调器、产物提案桥接与 `workbench.agent-tools` 贡献 |
| **原生可选能力** | `crates/tano-native` 显式可选 Cargo feature `execution`（移出 `default` features：仅桌面开发频道构建通过 `dev-execution` 开启，正式版与移动端均不编入） | 承载原生侧 OS 确认门禁、本地受限进程管理（进程组/Job Object 清理）与容器 CLI 桥接；未链接时返回 `[tano-host:capability-absent]` 并由前端优雅降级 |
| **L3 发行版与云端后端** | `@tano.page/distro-docs`（装配开关与科研/代码场景 UI）、`Tano-cloud`（云端托管沙箱/GPU 后端实现与计费配额） | `Tano-cloud` 以 `execution.backend` 能力提供方注册云端托管后端，开源 Core 不含专有云调度协议 |

### E2：四类执行后端抽象（`ExecutionBackend`）

执行模块本身不写死运行环境，所有后端实现统一的 `ExecutionBackend` 契约并向 `tano.execution` 注册：

| 后端类型 | 标识 | 适用平台 | 隔离级别 | 说明 |
| --- | --- | --- | --- | --- |
| **本地受限进程** | `local-process` | 桌面端（需显式开启） | 进程组 + 环境变量白名单 + 工作目录限制 | 面向本机 Python/Node/Rust 工具链与本地 GPU；严格禁止在移动端注册 |
| **本地容器 / 微虚拟机** | `local-container` | 桌面端（检测 Docker/Podman/OrbStack） | 容器文件系统 + 网络策略 + CPU/内存限额 | 默认推荐的本地隔离执行后端；工作区以只读卷挂载，输出写入独立 staging 卷 |
| **远程 SSH 节点** | `remote-ssh` | 桌面端 + 移动端（经由网关或 SSH 能力） | 远端主机隔离 | 复用 `tano.ssh` 已认证主机配置与凭据，支持远端 GPU/集群跑实验，替代“只开外部终端” |
| **云端托管沙箱 / GPU** | `cloud-sandbox` | 桌面端 + Web + 移动端 | 云端微虚拟机 / 隔离容器（`Tano-cloud` 提供） | 开箱即用、跨端一致，支持按量配额与离线断线重连 |

**移动端铁律不变**：Android / iOS 端仅允许注册 `cloud-sandbox`（及经网关中转的受控远端后端），彻底禁止本地进程/Shell 执行，保持与 ADR 0003 Q6（App Store 2.5.2）兼容。

### E3：任务生命周期与流式会话（`ExecutionJob`）

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> pending_approval : 提交执行请求
    pending_approval --> queued : 审批通过 / 命中低风险策略
    pending_approval --> cancelled : 审批拒绝
    queued --> running : 后端分配执行槽
    running --> succeeded : exitCode == 0 且产出 Receipt
    running --> failed : 非零退出或后端错误
    running --> cancelled : 用户/Agent 主动取消
    running --> timed_out : 超出超时配额
    succeeded --> [*]
    failed --> [*]
    cancelled --> [*]
    timed_out --> [*]
```

- **断线重连与增量续传**：每个任务具备全局唯一 `jobId`，日志按单调递增的 `cursor` 分块流式推送；页面刷新、桌面重启或移动网络抖动后，可按 `(jobId, lastCursor)` 恢复观察而不中断远端/后台任务。
- **有界日志与缓存分离**：运行期 `stdout`/`stderr` 在内存中做环形截断并在应用数据目录（`appDataDir/execution/jobs/<jobId>/`）落盘，**绝不写入工作区目录或 `.tano/`**。
- **确定性取消与进程清理**：取消或超时必须级联清理整棵子进程树（Windows Job Object / Unix process group / 容器 `kill` / SSH signal），防止孤儿进程泄漏。

### E4：工作区隔离与三级风险审批门禁

所有执行请求在进入 `queued` 前必须经过**风险分级 + 策略评估**：

| 风险级别 | 定义 | 默认审批策略 | 工作区访问方式 |
| --- | --- | --- | --- |
| **L1 只读探测** (`read_only`) | 无网络、无写权限、白名单只读命令或沙箱内纯计算 | 允许用户按工作区配置“会话内自动放行” | 工作区只读快照或只读挂载 |
| **L2 隔离计算** (`sandboxed_compute`) | 容器/云沙箱内可写临时 staging 目录、受限出网或断网 | 首次执行或命令模板变更时弹窗审批，展示命令、挂载范围与资源限额 | 工作区只读 + 输出写入独立 `staging` 目录，结束后走提案回流 |
| **L3 特权 / 外网 / 本地直写** (`privileged_or_network`) | 本机非容器进程、开放任意外网、访问敏感环境变量或请求直接写入工作区 | **强制每次显式人工审批**，不可由 Agent 自动绕过 | 明确标注风险与目录边界；即便本机执行也优先输出到 staging 再回流 |

- **工作区信任前置（`workspace.trust`）**：未授信工作区**禁止**加载或执行工作区内任何 `.tano/runtimes/` 环境配置或预设任务脚本；必须先完成工作区授信。
- **密钥隔离**：执行环境默认清空宿主环境变量（仅保留最小白名单），凭据与 API Key 不通过命令行明文传入。
- **前端 UX 与安全边界分离**：TypeScript 层的 `controller.approve(jobId, 'human')` 与 `read_only` 的 `auto-allow-session` 仅作为前端交互（UX）与 Agent 挂起步骤；**真正的本机执行安全边界在原生层**（见下节「安全边界」）。

### 安全边界（Core `0.22.1` 强制不变量）

1. **正式版构建零执行原生命令**：`execution` 不包含在 `tano-native` 的 `default` Cargo features 中。正式版发布构建不启用 `dev-execution`，产物原生命令登记表中完全不存在 `native.execution` 及任何 `execution_*` 命令；发布脚本与自动化单测对此做硬性断言。
2. **原生确认是唯一能放行本机执行的地方**：在启用了 `execution` 的开发频道构建中，主窗口内的任何 JavaScript（无论是受信模块、Agent 工具循环还是被注入的脚本，包括直接调用 `invoke('execution_submit', ...)`）都不能单独启动子进程。`execution_submit` 提交后只进入原生侧的 `pending` 状态，必须由原生层自己渲染的操作系统级确认对话框（Win32 `TaskDialogIndirect` / macOS `NSAlert` / Linux 原生对话框，绝不使用主窗口 WebView DOM）展示**后端、完整命令与参数、工作目录、挂载卷与 staging 目录、环境变量白名单、网络是否开启、资源上限**，并经用户显式点击允许后才会启动进程。
3. **不信任调用方声明的风险等级与固定会话边界**：
   - 原生层忽略请求中附带的任何风险声明（如 `read_only`）；前端的 `auto-allow-session` 最多跳过前端提示，绝不能跳过原生确认。
   - `local-process` **每次执行都必须经过原生确认，没有任何例外**。
   - `local-container` 仅在同时满足「当前宿主进程会话内、同一镜像、同一命令与参数模板、且不开网络（`networkPolicy == "none"`）」四个条件时，允许用户在原生对话框中选择记录原生内存级会话授权；授权记录只保存在 Rust 原生内存（窗口关闭或恢复重载即清空），不接受 JS 传入。
4. **沙箱插件隔离**：`native.execution` 与 `execution_*` 永不进入 Plugin V2 沙箱插件可直调的 `plugin_native_request` 原生命令白名单；沙箱模块只能经由 `tano.execution` 能力间接提交任务，同样受原生确认强制约束。

### E5：产物回流与对象溯源闭环（File → Job → Artifact → Object）

执行成功或失败后，后端生成不可变的 `ExecutionReceipt`：
- **输入指纹与一致性**：参与执行的工作区文件稳定 ID、路径与 `baseHash`（确保可核对执行基于哪一版内容）。若后端采用宿主机只读挂载（`read-only-mount`）而非只读快照拷贝，结束时需复核输入文件 hash 并在 `ExecutionReceipt.inputHashDrifted` 中标出运行期间被外部修改的文件，供人工审阅告警。
- **环境与命令摘要**：后端 ID、镜像/运行时摘要、工作目录、退出码、起止时间与资源用量。
- **产物清单（Artifacts）**：staging 目录中产出的文件列表（相对路径、MIME、字节数、SHA-256 与分类预览：`text-diff` / `image` / `table` / `binary`）；超过 `maxArtifactBytes` 的大产物标记为 `oversized`，不自动内联 diff，需用户显式导出或确认落盘，且禁止产物路径指向 `.tano/` 内部数据。

回流规则严格遵守 Tano 核心不变量：
1. **提案审阅 + `baseHash` 条件写入**：产物不会静默覆盖工作区文件；用户或 Agent 勾选需要采纳的产物后，经由现有工作区条件写入链路（`writeIfMatch`）落盘，若执行期间外部工具修改了目标文件，触发标准冲突保留流程。
2. **结构化对象自动关联（可选，依赖 `tano.objects`）**：采纳产物时，若已加载 `tano.objects` 且用户勾选“采纳并记录来源”，则在 `.tano/objects/` 生成一条 `ExecutionRun` 记录，并用关系链接输入文档/代码文件、实验对象与输出图表/报告文件，实现从任意报告一键回溯“哪次运行、基于哪版代码和数据、跑出了这个结果”。
3. **无工作区发行版兼容**：若当前发行版未加载 `tano.workspace`，产物默认保存在模块作用域的应用数据存储（或供用户显式导出），`tano.execution` 依然完整可用。

### E6：Agent 运行时集成（统一 Gateway、MCP 与非阻塞执行）

- **工具贡献**：`tano.execution` 通过 `workbench.agent-tools` 向助手和 MCP 暴露最小正交工具集：
  - `exec.backends`：列出当前可用执行后端及能力（CPU/GPU/网络/容器状态）。
  - `exec.submit`：提交结构化执行请求（指定后端、运行时、命令、只读输入文件 ID 列表与超时）；命中审批门槛时返回 `pending_approval` 并挂起等待人类决策。
  - `exec.status` / `exec.logs`：按 `jobId` + `cursor` 轮询或订阅增量日志（带字节上限防上下文爆炸）。
  - `exec.cancel`：中止运行中的任务。
  - `exec.propose_artifacts`：将选定输出产物转为标准工作区审阅提案（复用现有 `ChangeDiff` UI 与条件写入）。
- **异步长任务支持**：执行耗时超过单轮对话阈值（如 15 秒）时，`exec.submit` 返回 `jobId` 与运行中句柄，不阻塞 UI 和其他 Agent 轮次；任务结束后通过内核能力事件（`execution.job.completed`）唤醒或通知订阅方。
- **拦截与治理**：`execution.before_submit` 作为 `bail` 能力事件开放，允许企业策略模块或审计模块在提交前否决高危命令。

### E7：模块契约、卸载降级与 AUTP 可见性（ADR 0002 / 0003 清单）

- **模块身份**：`id: 'tano.execution'`、`origin: 'factory'`、`domain: 'trusted'`（负责桥接原生 IPC、审批队列与工作区提案）；可复用的任务模板、日志解析器与结果可视化渲染器以声明式贡献或沙箱模块扩展。
- **能力声明**：
  - `requires`：`[{ name: 'workspace.session', optional: true }, { name: 'workspace.trust', optional: true }, { name: 'objects.store', optional: true }, { name: 'ssh.hosts', optional: true }]`（前置要求：X1/X3 落地前需先在 `tano.objects`、`tano.ssh` 及工作区信任模块补齐对应的 `provides` 声明）
  - `provides`：`['execution.runtime', 'execution.backends', 'execution.jobs']`
- **卸载与降级**：停用或未加载 `tano.execution` 时，先触发 `beforeDeactivate` 提示仍有运行中任务（允许用户否决或选择后台分离/取消）；卸载后移除任务面板、命令与 Agent 工具，不影响文档编辑与工作区正常使用，应用数据中的历史记录保留。
- **AUTP 可见性**：任务队列、单任务详情、审批确认按钮与产物勾选列表通过 AUTP 标准节点暴露，Agent 可读取任务状态并在人类授权范围内执行低风险操作（如筛选日志、取消自己发起的任务），高风险审批确认动作标记为 `confirm` 风险等级，禁止 Agent 自批。
- **`agent.suite` 可改写性**：`agent.suite` 可以热替换沙箱域的任务仪表盘、日志高亮/图表视图与自定义产物预览器；核心审批门禁、风险分级与原生执行桥接保留在受信域，不可被沙箱改写绕过。

### E8：资源配额与云端计费契约

在 `@tano.page/protocol/execution` 中统一定义 `ExecutionResourceLimits`（`timeoutMs`、`maxMemoryMb`、`maxCpuCores`、`gpu`、`networkPolicy`、`maxArtifactBytes`）与 `ExecutionUsageReceipt`（实际 CPU 秒、GPU 秒、内存峰值、网络出流量）。本地后端用其实施安全硬限，云端后端（`Tano-cloud`）直接对接组织额度、扣费账单与并发上限，无需两套协议。

### E9：便携环境定义（`.tano/runtimes/`）

允许工作区在 `.tano/runtimes/<name>.json` 中声明便携的运行环境规格（例如基础容器镜像标签、依赖清单文件路径、允许的只读挂载子目录、默认超时），**严禁包含本机绝对路径、宿主密钥或自动执行钩子**。未授信工作区的 `.tano/runtimes/` 仅作只读展示，不可直接用于启动任务。

### E10：反模式

1. **在工作区主进程或前端直接 `exec` 任意 Shell**：必须经过 `tano.execution` 的风险分级、审批门禁与受控后端。
2. **让执行进程直接覆盖用户 Markdown 或 `.tano/` 数据**：默认只读挂载 + staging 输出 + 提案条件写入，避免静默丢稿或破坏 `.tano/` 契约。
3. **把原始终端日志和中间缓存塞进工作区根目录**：日志与缓存属于应用数据目录，工作区只留用户确认采纳的产物。
4. **未授信工作区自动运行 `.tano/runtimes/` 或任务脚本**：打开陌生仓库必须默认安全、零代码执行。
5. **在移动端开放本地进程执行**：移动端始终只走远端/云端受控后端。
6. **在开源 Core 中硬编码 `Tano-cloud` 计费或专有调度 API**：Core 只维护通用的 `ExecutionBackend` 与 `ExecutionUsageReceipt` 契约。

---

## 实施阶段（X0–X6）

| 阶段 | 内容 | 当前实际进度与退出条件 |
| --- | --- | --- |
| **X0（已完成）** | **本 ADR 定案与协议契约**：在 `@tano.page/protocol/execution` 落盘 `ExecutionBackend`、`ExecutionJob`、`ExecutionReceipt`、`ExecutionResourceLimits`、状态机与三级风险/便携运行时校验，补齐单测 | **已完成**：协议类型零外部依赖并通过 `boundary:check` |
| **X1（已完成）** | **L2 执行模块核心与内存/模拟后端**：实现 `@tano.page/execution`（`tano.execution` 状态机、前端 UX 审批步骤、有界日志缓存、产物 staging 与提案回流桥接、`beforeDeactivate` 保护、AUTP 节点），配 Mock 后端跑通全链路 | **已完成**：单元测试覆盖全部状态转移、审批拒绝、取消、产物 `baseHash` 冲突保留与无工作区降级 |
| **X2（dev 开关后，代码与单测已完成）** | **本地容器与受限进程后端（仅桌面开发频道）**：在 `crates/tano-native` 提供显式可选 Cargo feature `execution`（移出默认 features，正式版不编入），实现原生侧 OS 确认门禁（含离线容器内存级会话授权）、`local-container` 与 `local-process`（Job Object/进程组级联清理、环境变量白名单、只读卷 + staging 卷），以及前端 `[tano-host:capability-absent]` 降级适配器 | 代码、单测与 Windows 开发频道原生确认已随 Core `0.22.1` 落地；当前挂在 `executionService: 'dev'` 与 `dev-execution` Cargo feature 后，正式版构建零 `execution_*` 命令 |
| **X3（dev 开关后，代码与单测已完成）** | **远程 SSH 执行后端**：实现 `remote-ssh` 后端适配器（远端命令流、断线重连 `(jobId, lastCursor)`、远端取消与安全产物拉取过滤） | 代码与传输层单测已完成，处于 `executionService: 'dev'` 开关后；真实 SSH 远端主机实机联调与原生侧确认接线待后续验证 |
| **X4（dev 开关后，代码与单测已完成）** | **Agent 工具集成与对象溯源**：实现 `exec.*` 最小正交工具集（异步非阻塞句柄与日志字节上限）、`before-submit` `bail` 拦截与 `ExecutionRun` 对象溯源记录器 | 代码与内核集成单测已完成，处于 `executionService: 'dev'` 开关后 |
| **X5（服务端路由与本地 runner 已接，生产沙箱池未接）** | **云端托管沙箱后端（`Tano-cloud`）**：在 `Tano-cloud` 落地 `@tano/cloud-contracts/execution`、`apps/server/src/modules/execution` 服务端 HTTP 路由/配额计费与本地开发 runner、`packages/cloud-ui/src/execution` 客户端适配器 | Cloud 服务端路由与本地 runner 已完成单测；生产环境隔离微虚拟机/容器沙箱池尚未接入 |
| **X6（单测级红队与桌面原生确认已验，真实 SSH 未验）** | **验收与回归**：落地 `ai-research` 科研复现闭环单测与安全红队单测集（未授信工作区、恶意路径穿越、绕过前端直接调用原生 `execution_submit`、伪造 `read_only`、移动端本地执行拦截） | TS 与 Rust（默认 features / `--features execution`）单测级红队及 Windows 桌面开发频道原生确认实机已验；跨平台桌面完整回归与真实 SSH 节点实机尚未验收 |

---

## 开放问题与审阅结论

| 编号 | 问题 | 结论 / 状态 |
| --- | --- | --- |
| Q1 | `tano.execution` 是直接独立为可选 Core npm 包（`@tano.page/execution`），还是先放在 `@tano.page/workspace` 内？ | **已定案**：独立为可选 Core 包 `@tano.page/execution`，避免给无需执行能力的发行版增加依赖，并支持无工作区发行版按需引入；在 `features.ts` 处于 `dev` 期（X1–X2）时先作为内部 workspace 包，待 X2/X4 契约稳定后正式升格纳入公开 Core 分发集合 |
| Q2 | 本地默认优先推哪种执行后端：`local-container` 还是 `local-process`？ | **已定案**：桌面端双轨策略——检测到 Docker/Podman 时默认推荐 `local-container`（L2 隔离计算）；未安装容器引擎时允许用户显式开启 `local-process`（L3 强制审批），并在 UI 清晰标注隔离差异 |
| Q3 | 交互式 PTY 终端（如内嵌 xterm.js）是否纳入 ADR 0004 首期？ | **已定案**：首期仅做结构化非交互 `ExecutionJob` + 流式只读日志，交互终端继续复用 `tano.ssh` 外部终端；后续按需作为可选模块评估 |
| Q4 | 产物回流时是否默认自动创建 `ExecutionRun` 对象？ | **已定案**：仅在已加载 `tano.objects` 且用户勾选“采纳并记录来源”时创建，避免轻量临时脚本制造噪音对象 |
| Q5 | ADR 0004 与 Core `0.22.0`（收口 Cloud 剩余 19 处 D6 迁移）的推进顺序？ | **已定案并完成前置**：`Tano-cloud` 剩余 19 处 D6 迁移与 `DistroOverlay` 已在 Core `0.21.0` 上清零（`Tano-cloud` `c357ab3`）；X0 已随 `0.22.0` 周期落盘，待 `0.22.0` 同步验证后即可按 `dev` 开关启动 X1–X2 |
