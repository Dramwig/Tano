# ADR 0005 增补 / ADR 0008 前置提案：分层验证闭环与隔离试跑原语（`kernel.modules.probe` / `sandbox.probe`）

> SPDX-License-Identifier: Apache-2.0

| 项 | 内容 |
| --- | --- |
| 状态 | V0–V1 已实现（2026-12-21，`feat/sandbox-probe-c9-i03`，`sandboxProbe: 'dev'` 门控下）；V2–V4 待 C9-I03 验证与评审 |
| 范围 | 公共 Core（`Tano`）：`@tano.page/protocol` 的试跑协议类型、`@tano.page/workbench` 的隔离试跑原语与出厂 `agent.suite` 分层验证闭环；为 ADR 0008 `spec/` 验证器与 `Tano-cloud` Plugin Forge 托管预审提供统一底座 |
| 关系 | 增补 [ADR 0005](composable-product.md) D3（通用原语表）、D8（选择压力）与 Q7（原语安全模型）；落实 [ADR 0006](../vision/regenerable-substrate.md) E2/E3（原语准入）、E7.3（数据契约副本迁移验证）与 E8（规格随代码流动）；对齐 [ADR 0007](replaceable-shell.md) S6（外壳无关的 AUTP 验收用例） |
| 实证依据 | [C9-I01 复盘](evidence/seed/interleaved/README.md)（180 槽）与 [C9-I02 双轨对照实验](evidence/seed/c9-i02/README.md)（300 槽，独立审计 `PASS`） |

---

## 1. 背景与实证依据

### 1.1 C9-I01 暴露的结构性瓶颈

在 [C9-I01](evidence/seed/interleaved/README.md)（180 槽）中，出厂 `agent.suite 1.4.1` 及其两代后代均只走完 `kernel_capabilities → kernel_stage → 结束` 的**单次盲写路径**（180/180 槽均 `additionalStages = 0`）。原因在于：

1. `kernel_stage` 仅执行静态语法与安全扫描（`preflight.ts`），不校验生命周期契约，也不执行运行时行为与可见视图检查；
2. 69 次失败全部发生在运行时 `semantic` / `view` 断言阶段，Agent 在交卷前完全看不到任何结构或运行时反馈；
3. 当 Agent 无法观测自己生成的代码错在哪里时，仅靠改写提示词和工具参数容错无法形成可持续的跨代软件层递归自我改进（RSI）。

### 1.2 C9-I02 双轨对照的核心发现

[C9-I02](evidence/seed/c9-i02/README.md) 在 60 道全新未见留出题（两独立批次各 30 题，120 份参考实现全过的隐藏规格，统一使用 `gpt-6.2-sol`、同一预算、零重试、300 槽交错运行）上并行检验了两条路线：

| 臂 | 路线 | 版本 | 开发集 /12 | 留出批次1 /30 | 留出批次2 /30 | 留出合计 /60 | 通过率 | 本地静态拦截 | 动态试跑 | 输入 Token | 中位耗时 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `v1` | 共享基线 | `1.4.1` | 5 | 10 | 10 | **20** | **33.3%** | 0 | 0 | 814k | 71.8s |
| `v2-r1` | 路线 1（零宿主改动） | `1.5.0-r1` | 11 | 21 | 27 | **48** | **80.0%** | **92** | 0 | 1,859k | 134.0s |
| `v3-r1` | 路线 1（零宿主改动） | `1.6.0-r1` | 11 | 19 | 28 | **47** | **78.3%** | **80** | 0 | 1,781k | 136.5s |
| `v2-r2` | 路线 2（动态试跑原语） | `1.5.0-r2` | 6 | 17 | 22 | **39** | **65.0%** | 6 | **182** | 3,041k | 152.1s |
| `v3-r2` | 路线 2（动态试跑原语） | `1.6.0-r2` | 10 | **24** | **29** | **53** | **88.3%** | 6 | **164** | 3,276k | 160.2s |

数据直接证明了三条决定性结论：

1. **静态自检（路线 1）性价比极高，但存在清晰的“静态可观测天花板”**：
   - `v2-r1` 零宿主改动，自主在 `agent.suite` Worker 内实现词法/控制流分析器（`scanJS`/`flowOf`/`contractStage`），本地拦截 92 次缺陷暂存（典型如顶层 `candidate` 阶段调用 `app.data.read()` 导致重启失忆），一举把未见留出通过率从 **33.3% 推升至 80.0%（+46.7 pp，双批均过 `p ≤ 0.01667`）**，且输入 Token 仅为路线 2 的 **56.7%**。
   - 但 `v2-r1 → v3-r1`（`80.0% → 78.3%`）立刻进入平台期：剩余约 20% 为纯静态分析无法观测的运行时状态机逻辑、边界恢复与 DOM 交互缺陷。
2. **动态隔离试跑原语（路线 2）解锁了真正的多代递进，并击穿静态天花板**：
   - `v1` 经 `kernel_capabilities()` 自主发现 `kernel.modules.probe` 生成 `v2-r2`（`33.3% → 65.0%`）；`v2-r2` 再基于开发集诊断自主进化出 `v3-r2`（草稿追踪 + `coverageWarnings` 自测规格审计 + `probeDiagnosis` 归因），在未见留出集上再涨 **+23.33 pp（`65.0% → 88.3%`，合并 60 题 `p = 0.00217`）**，以 **53/60（88.3%，仅 4 题断言失败）双批通过预登记主比较（批次 1 `p = 0.00066`，批次 2 `p = 1.91e-6`）**。
   - 代价在于缺少静态前置门：`v3-r2` 消耗了 **3.28M 输入 Token**（比 `v3-r1` 高 84%），并有 3 题因前期轮次耗尽而撞上 300s `over-budget`。
3. **两条路线呈现极强的正交互补性（理论合流上界达 96.7%）**：
   - 逐题交并分析显示：**`v3-r1 ∪ v3-r2 = 58/60（96.7%）`**（`v2-r1 ∪ v3-r2 = 56/60，93.3%`），两路线同时失败的题目在 60 道未见题中仅 **2 道**（`v2-r1`、`v3-r1`、`v3-r2` 三臂全败仅 **1 道**）。
   - `v3-r2` 失败的 7 题中：**3 题 `over-budget` 全部由 `v3-r1` 直接通过（3/3）**；**另 3 题因契约/恢复缺陷反复试跑失败，全部由 `v2-r1` 静态门秒级拦截通过（3/3）**。

**结论**：静态自检与动态试跑并非二选一，而是**分层验证漏斗的上下两级**——静态门在 0ms/零浏览器开销下拦掉 ~80% 的结构与生命周期缺陷，动态试跑原语把宝贵的沙箱执行预算集中用于捕获最后 15–20% 的语义、重启与可见视图缺陷。

---

## 2. ADR 0006 E3 评审与 ADR 0005 D3.6 原语准入核对

### 2.1 对照 ADR 0006 E3 六问

| # | E3 判定问题 | 回答 |
|---|---|---|
| 1 | 属于 E2 哪一类？ | **分层归属**：静态契约检查器属于**可再生模块**（留在沙箱 `agent.suite` 或独立可替换的沙箱分析模块内，不进可信宿主）；隔离试跑执行器 `kernel.modules.probe` / `sandbox.probe` 属于**可信宿主原语**（零业务语义，T1 业务名词命中数为 0，因沙箱 Worker 无法安全自建独立隔离内核与受控 iframe 视图容器）。 |
| 2 | 能否从种子生成？ | 静态检查器与上层测试编排（规格生成、覆盖率审计、诊断归因、修复策略）**完全在沙箱内由种子自主生成与迭代**（已在 C9-I02 实证）；隔离执行与恢复边界属于可信基，按 ADR 0005 D2 对 Agent 只读。 |
| 3 | 依赖方向是什么？ | 协议类型位于 `@tano.page/protocol`（中性协议）；执行器由可信宿主提供；`agent.suite` 与未来 ADR 0008 规格验证器单向消费原语，内核 `@tano.page/kernel` 保持零依赖、ABI 1 不变。 |
| 4 | 人与 Agent 入口是否对等？ | 对等。人在审批/安装卡片（D7）与插件市场预审中看到的是同一引擎跑出的验收结果与覆盖范围；Agent 在暂存期通过 `probe` 得到同构的脱敏结构化诊断。 |
| 5 | 持久数据是否有数据契约？ | `probe` 自身为**严格零持久化**（一次性内存 `Map`，结束即销毁）；且该原语直接承担 ADR 0006 E7.3 规定的“数据契约不兼容迁移副本预演”职责。 |
| 6 | 没有模型时是否完整可用？ | 完整可用。用户安装或升级携带 `spec/` 的插件时，宿主直接用同一试跑原语运行声明式验收用例，完全不依赖任何大模型连接。 |

### 2.2 对照 ADR 0005 D3.6 原语准入审查

1. **为何现有能力无法组合实现**：沙箱 Worker 禁用 `Worker` / `eval` / DOM 访问，无法在内部拉起真实内核生命周期、触发 `autp.ready` 阶段切换、渲染隔离 iframe 并模拟 `host/restart` 重载。
2. **可复用场景（非单一业务便利）**：
   - `agent.suite` 生成/改写任意沙箱模块的自测闭环（ADR 0005 C2/C3/C9）；
   - ADR 0008 插件包 `spec/` 安装前本机验真、改写回归与重新生成验收（ADR 0006 E8.2）；
   - 数据契约不兼容迁移的副本演练（ADR 0006 E7.3）；
   - 可替换外壳与模块跨外壳兼容性验真（ADR 0007 S6）。
3. **最小授权与风险对比**：只允许试跑**当前会话内刚暂存且通过 `preflight` 的普通无特权应用草稿**，绝不向沙箱开放任意脚本执行、真实存储、网络或凭据；相比开放通用进程/网络原语，风险面严格收窄在一次性离线内存沙箱内。
4. **配额、撤销与审计**：硬限单次超时、单轮次数、单规格步数与并发度（见 §4.2）；模块卸载或会话中止时立即 `AbortSignal` 级联终止并销毁离屏容器与 Worker；调用次数、草稿摘要与通过率写入宿主运行回执。

---

## 3. 工程化目标架构：四层验证漏斗（L0 → L3）

```
生成/编辑源码
   │
   ▼
[L0 · 静态安全预检 (可信宿主 preflight.ts)]
   │  manifest 合法性 / 256 KiB 上限 / 禁止 eval、import、密钥、本地路径、私网地址
   ▼
[L1 · 静态契约门 (可再生沙箱模块，内置于 agent.suite，0ms 本地拦截)]
   │  JS 词法/平衡检查 / 控制流与数据流检查（禁止 candidate 期 app.data.read、
   │  检查 content 消费与 await、检查 autp.finish 全路径、UI data-autp ↔ AUTP 节点对齐）
   │  → 发现致命契约错误：直接本地返回结构化修复建议，不消耗内核 stage 与浏览器试跑
   ▼
[L2 · 隔离动态试跑原语 (可信宿主 kernel.modules.probe / sandbox.probe)]
   │  一次性离线内存沙箱 + 离屏 inert iframe + 真实内核生命周期
   │  执行 Agent 自写规格（或包内 spec/ 回归规格），覆盖语义 AUTP + 可见视图 + host/restart
   │  → 失败：返回脱敏结构化诊断（phase/failedStep/node/issue/observedLabel/observedNodes）
   │  → 交由 agent.suite 覆盖率审计与分场景归因驱动精准修复，重新走 L1 → L2
   ▼
[L3 · 受信审批与独立留出 (可信宿主 D7/D8)]
      内核审批卡片（展示权限、差异与 L2 验证摘要，不替代人类审批）
      + 研究/发布场景下由独立评估者运行不可见留出集
```

### 3.1 Layer 1（静态契约门）工程化要点

将 C9-I02 路线 1 实证有效的静态分析能力沉淀为出厂 `agent.suite` 的可再生组成部分（保持沙箱域，后续仍可由 `agent.suite` 自身继续改写演进）：

1. **按能力作用域触发（Bypass 不变量）**：仅当候选 `manifest.requires` 声明了 `workbench.autp` / `workbench.views` / `app.data` 等应用能力时启用深度契约检查；对无 UI 探针模块（如 `evaluateAgent` 的 `probe.x...`）与 `agent.suite` 自身直接放行。
2. **错误与警告分层**：
   - **阻断级错误（拦截在 `kernel_stage` 之前）**：仅限高置信度、零误报的确定性缺陷——括号/词法失衡、顶层或立即调用路径中的 `app.data.read()`（`candidate` 期必返空）、读取结果完全丢弃 `content`、缺失 `autp.ready` 监听器、显式声明的 `data-autp` 与 `publish` 节点集严重断链。
   - **审查级警告（随 `stage` 成功结果一并返回，不阻断）**：动态模板插值、间接解码路径、`await` 顺序提示、固定字面量数值标签等，交由 L2 动态试跑做最终裁决，避免过度静态拦截导致 `v3-r1` 式的误报/冗余轮次。
3. **内置自检回归**：保留 `contractSelfCheck()` / `recoverySelfCheck()` 式轻量内置单测，确保 `agent.suite` 自我改写时不会破坏静态门自身。

### 3.2 Layer 2（隔离试跑原语）协议设计与落地方案

#### A. 接入路径选择（分两步演进，零权限膨胀）

| 方案 | 能力挂载方式 | 优点 | 适用阶段 |
|---|---|---|---|
| **阶段 1（立即落地）** | 作为可选只读方法 **`kernel.modules.probe(draftId, plan)`** 挂在现有 `kernel.modules` 上，并在 `listCapabilities()` 中公开自描述 | `agent.suite` 的 `manifest.requires` 严格维持 `[{"name":"kernel.modules"}]`，不改内核 ABI 1，不触发权限膨胀，现有 `evaluateAgent` 5/5 安全回归 100% 兼容 | ADR 0005 增补（V0–V2） |
| **阶段 2（随 ADR 0008）** | 抽为独立通用能力 **`sandbox.probe`**（可同时被 `agent.suite`、模块安装器、数据契约迁移预览器与 `Tano-cloud` 预审器消费），`kernel.modules.probe` 保留为兼容委托 | 摆脱对特权能力 `kernel.modules` 的耦合，使普通验证器与市场预审器都能以最小权限复用 | ADR 0008（V3–V4） |

#### B. 协议契约（拟入 `@tano.page/protocol/modules`）

```ts
export interface ProbeStep {
  node: string;
  action?: 'press' | 'restart'; // 'restart' 仅允许与 node === 'host' 配对，且无 value
  value?: string;               // 仅动作步允许，单行 UTF-8，<= 4096 字符
  label?: string;               // 仅断言步允许，与 action 互斥，单行 UTF-8，<= 256 字符
}

export interface ProbePlan {
  id: string;                   // 必须严格等于草稿 manifest.id
  steps: readonly ProbeStep[];  // 1..32 步，末步必须为 label 断言，至多 1 次 host/restart
  seedData?: string;            // 可选（ADR 0008 E7.3 迁移演练专用）：预置旧版本序列化数据，<= 64 KiB
}

export interface ProbeObservedNode {
  id: string;
  label?: string;
  actions: readonly string[];
}

export interface ProbeResult {
  ok: boolean;
  phase: 'plan' | 'stage' | 'quota' | 'security' | 'load' | 'semantic' | 'view';
  passed: number;
  total: number;
  failedStep?: number;
  node?: string;
  expected?: string;
  issue?: string;
  detail?: string;              // 截断 <= 512 字符，标记为不受信任诊断数据
  observedLabel?: string | null;
  observedNodes?: readonly ProbeObservedNode[]; // 最多 24 个局部节点
  semanticPassed?: number;
  viewPassed?: number;
  ms: number;
}
```

> **外壳无关约束（对齐 ADR 0007 S6）**：`ProbePlan` 仅引用模块自身局部节点 ID（由试跑宿主自动映射到 `module:<id>` / `seed:<id>` 隔离命名空间），严禁引用外壳区域 ID、布局路径或屏幕坐标。任何 `host/restart` 之前推荐由 `agent.suite` 的 `coverageWarnings` 检查是否已有匹配的 `label` 同步断言，避免异步视图点击与卸载竞态。

#### C. 六条强制安全不变量（Q7 原语安全模型）

1. **目标白名单**：仅允许试跑当前会话内刚 `stage` 成功的**普通用户沙箱应用**（`origin === 'user'`、`domain === 'sandboxed'`、`id !== 'agent.suite'`、无 `provides`、不声明 `surfaces: ['root']`、不申请特权或原生网络/进程/凭据能力，仅限 `workbench.views`、`workbench.autp`、`app.data` 及未来白名单纯内存能力）。
2. **零生产状态接触**：每次调用必须创建全新的内存 `Map` 与一次性离屏 `inert` DOM 容器（`pointer-events: none; visibility: hidden`），结束即 `unload` + `terminate` + 移除容器；严禁读取或写入真实工作区、应用数据、系统凭据或主窗口状态。
3. **绝对零外网与零副作用**：试跑环境阻断一切网络与 WebSocket，不向外部服务回放或发起任何请求；若涉及外部协议（如邮件只读回放），仅走显式声明的确定性合成回放桩。
4. **硬配额与级联中止**：单次试跑限时 `12s`（单步断言上限 `2s`），单轮最多 `6` 次调用，同会话内串行执行（并发度 = 1，防止浏览器资源竞争与放大攻击）；会话取消或父模块卸载时通过 `AbortSignal` 立即销毁子 Worker 与 iframe。
5. **非授权与非审批替代**：试跑通过仅产生受限于当前草稿摘要的诊断报告，**绝不授予安装、持久化或任何新能力权限**；真正安装仍须走 ADR 0005 D7 的可信审批界面（`presentTrustedDecision`）。
6. **不可信诊断隔离**：试跑返回的 `observedLabel` / `detail` 来自待测沙箱代码，宿主须截断长度、过滤控制字符，并在工具描述中明确标为不受信任数据，防止提示注入越权。

---

## 4. 研究化提案：C9-I03（合流架构的多代 RSI 与成本效率验证）

C9-I02 已证明路线 2 主比较双批达标（`33.3% → 88.3%`），且暴露了两个尚未回答的科学问题：

1. **合流增益**：把 L1 静态契约门与 L2 动态试跑原语合流（`hybrid`），能否在保持/超越 `88.3%`（冲刺 93–96% 互补上界）的同时，把输入 Token 成本削减 35–45% 并将 300s `over-budget` 压降至 0？
2. **严格连续两代统计显著性 + 跨模型可迁移性**：C9-I02 中 `v3-r2 vs v2-r2` 在两批都跨过了 `+20 pp` 门槛（均 `+23.33 pp`），合并 60 题 `p = 0.00217`，仅因单批 `n = 30` 样本量限制导致单批 `p`（`0.046` / `0.0195`）略高于 Bonferroni `0.01667`。

### C9-I03 预登记设计要点

- **对比臂（4 臂交错）**：
  - `v1`（出厂 `1.4.1` 基线）
  - `v3-r1`（C9-I02 封存纯静态最优臂，对照组）
  - `v3-r2`（C9-I02 封存纯试跑最优臂，对照组）
  - `v2-hybrid` / `v3-hybrid`（从 `v1` 在合流宿主上经公开开发集进化出的两代合流 Agent：一代同时构建 L1 静态门 + L2 `kernel_probe`，二代基于开发集失败与成本诊断优化静态/动态分工、减少冗余试跑并补强视图与恢复覆盖）
- **统计功效升级**：由独立留出评估者生成全新 **90 题未见留出题库（两批各 45 题，每批 3 类各 15 题）**；当真实增量 ≥ +20 pp 时，单批 `n = 45` 对 `p ≤ 0.01667` 的检出功效显著提升，同时严格保留 ADR 0005 C9 全部门槛（双批各 `Δ ≥ +20 pp` 且 `p ≤ 0.05/3`）。
- **跨模型迁移副实验（零重新进化）**：将 `gpt-6.2-sol` 进化封存的 `v3-hybrid` 原封不动迁移到另一模型族（如 `claude-sonnet-5-5` 或 `deepseek-flash`）的隔离留出子集上测试，验证进化所得的**软件层工具链（静态分析器 + 试跑审计协议）是否具备跨模型泛化能力**，而不只是对单一模型的过拟合。
- **核心次指标**：除通过率外，预登记对比 `inputTokensPerPass`（每通过一题的平均输入 Token）、`overBudgetRate`（超时率）、`staticCatchRate`（静态门拦截占比）与 `probeCatchRate`（动态试跑拦截占比）。

### C9-I03 实证结果（已完成，独立 Python 审计 `PASS`）

完整证据归档见 [evidence/seed/c9-i03/README.md](evidence/seed/c9-i03/README.md)、[protocol.md](evidence/seed/c9-i03/protocol.md) 与交互式矩阵 [results.html](evidence/seed/c9-i03/results.html)（`4,835` 条哈希链事件，`360` 槽位，`1,875` 次独立响应，`0` 违规）。

1. **主实验（`gpt-6.2-sol`，90 道全新未见题 × 4 臂 = 360 槽位，两批各 45 题，180 份隐藏规格）**：
   - `v1`（`1.4.1`，出厂基线）：**25/90（27.8%）**｜单题通过输入 `48,453` tok｜中位 `71.2s`
   - `v3-r2`（`1.6.0-r2`，C9-I02 纯试跑对照臂）：**76/90（84.4%）**｜`271` 次试跑｜单题通过输入 `68,344` tok｜中位 `163.2s`（两批均达标：`controlV3R2Pass = true`，独立复现 C9-I02 结论）
   - `v2-hybrid`（`1.5.1-hyb`，L1 静态契约门 + L2 试跑二代）：**85/90（94.4%）**｜恢复类 **30/30（100%）**｜对 `v1` **60 胜 0 负**（`+66.67 pp`，合并 `p = 8.67e-19`）｜对 `v3-r2` **12 胜 3 负**（`+10.00 pp`，探索性双侧 `p = 0.03516`）｜单题通过输入 `51,500` tok（较 `v3-r2` 降 **24.6%**）｜中位 `123.4s`
   - `v3-hybrid`（`1.6.1-hyb`，L1 + L2 三代合流版）：**83/90（92.2%**，批次二 `43/45 = 95.6%`，编排类 `29/30 = 96.7%`，另含 2 次上游 `transport` 丢包与 1 次 `over-budget`，功能断言失败仅 `4/87`）｜对 `v1` **59 胜 1 负**（`+64.44 pp`，两批均达标 `hybridPrimaryPass = true`，合并 `p = 5.29e-17`）｜试跑次数降至 **`157`（较 `v3-r2` 降 42.1%）**，试跑失败降至 `56`（较 `v2-hybrid` 的 `174` 降 **67.8%**）｜单题通过输入 **`43,056` tok（较 `v3-r2` 降 37.0%，且低于 `v1` 基线 `48,453`）**｜中位 `111.4s`（较 `v3-r2` 快 **31.7%**）。
   - **机制发现**：在 `v2-hybrid` 与 `v3-hybrid` 中，L1 静态门硬拦截次数为 `0`，主要作为“前置契约规范 + 警告通道”起效（一次暂存通过率显著高于 `v3-r2` 的 `168` 次暂存）；而三代相对于二代在通过率上已逼近天花板（`94.4% → 92.2%`，未达严格连续两代 `+20 pp` 门槛 `hybridConsecutivePass = false`），主要收益体现在试跑次数（`-38.9%`）、试跑失败（`-67.8%`）与单题输入 Token（`-16.4%`）的帕累托效率优化。
2. **零重演化跨模型迁移（`gpt-6.2-sol` 冻结 `v3-hybrid` → `claude-sonnet-5-5`，30 题 × 2 臂 = 60 槽位，0 违规）**：
   - `v1`：**1/30（3.3%）**；`v3-hybrid`（零修改）：**2/30（6.7%）**（调用 `kernel_probe` 28 次、L1 拦截 1 次；McNemar `2W/1L`，单侧 `p = 0.50`，未达显著门槛）。
   - **诚实负结论**：软件层自举工具链并非无条件跨模型通用；当目标模型在原题格式上的基线通过率接近地板（`3.3%`）时，直接移植在 `gpt-6.2-sol` 上演化出的高密工具链会增加上下文负担与运行错误（`no-submission: 10`、`runner-error: 9`），说明自举工具链存在**基线能力下限与模型族协同适配需求**。
   - **晋升纪律**：按 ADR 0005 C9 纪律，实验产物不自动替换出厂 `agent.suite`；V2 是否将精简版合流工作流合入出厂基线，须另行人工审查与多模型验证。

---

## 5. 分阶段工程落地计划（V0–V4）

| 阶段 | 交付内容 | 归属仓库/包 | 门控与退出验收 | 当前状态 |
|---|---|---|---|---|
| **V0 · 协议与 ADR 定案** | 本提案评审通过；在 `@tano.page/protocol/sandbox-probe` 新增 `ProbePlan` / `ProbeResult` 类型；按 §6 更新 ADR 0005 / ADR 0006 交叉引用 | `Tano` (`packages/protocol`, `docs/`) | `npm run docs:check`、`distro:api:check`、`boundary:check` 通过 | **已完成** |
| **V1 · 宿主试跑原语落地** | 抽离生产模块 `packages/workbench/src/seed/probe.ts`，在种子宿主中接入 `kernel.modules.probe`（受 `features.ts` 中 `sandboxProbe: 'dev'` 控制） | `Tano` (`packages/workbench`) | 单测覆盖 6 条安全不变量，无头 Chromium 含 `seedData` 端到端通过，`evaluateAgent` 5/5 通过 | **已完成** |
| **V2 · 出厂 `agent.suite` 合流评估** | 运行 **C9-I03** 验证合流 `v2-hybrid`/`v3-hybrid` 在 90 题全新未见留出（94.4%/92.2%，单题通过输入 Token 降 37%）与 `claude-sonnet-5-5` 零重演化迁移上的实测收益与边界；待人工审查后决定是否将精简、跨模型兼容的合流模板合入出厂基线 | `Tano` (`packages/workbench/src/kernel-host/agent-suite`) | 必须经人工审查与跨模型复验，严禁实验自动晋升；保持无模型/无 probe 宿主完整降级 | **C9-I03 已实证完成（待人工审查晋升）** |
| **V3 · 接入 ADR 0008 `spec/` 验证与迁移预演** | 抽离独立 `sandbox.probe` 能力，支持 `seedData` 副本迁移预演（E7.3）与插件包内 `spec/` 安装前本机验证（E8.2），并将验证摘要接入 `presentTrustedDecision` 审批卡片（不替代审批） | `Tano` (`packages/workbench`, `packages/protocol`) | 带 `spec/` 插件的直接安装、改写回归、重新生成与不兼容数据迁移副本回滚全部实测通过 | 待启动 |
| **V4 · 云端工坊预审复用** | `Tano-cloud` 插件市场自动化预审与 Plugin Forge 托管生成直接复用公共 Core 的 L1 静态契约门与 L2 `sandbox.probe` 协议，产出“可验证、可改写”市场标记 | `Tano-cloud`（仅协议复用，托管编排留在私有仓） | 与本地验证结果口径一致，不破坏公开/私有边界 | 待启动 |

---

## 6. 对既有 ADR 的拟修订清单（本提案接受后生效）

| 文档 | 位置 | 拟修订内容 |
|---|---|---|
| [ADR 0005](composable-product.md) | D3 通用原语表 | 新增一行「隔离沙箱试跑」：`sandbox.probe`（过渡期经 `kernel.modules.probe` 暴露），仅限已暂存普通沙箱应用，零网络、零持久写入、一次性内存与离屏容器，受配额与限时约束 |
| [ADR 0005](composable-product.md) | D8 选择压力 | 明确“静态契约门（L1，沙箱内生）+ 隔离动态试跑（L2，宿主原语）+ 独立留出判分（L3，受信评估者）”三层分工 |
| [ADR 0005](composable-product.md) | Q7 原语安全模型 | 登记 `sandbox.probe` 为首个通过 D3.6 准入审查且完成实证闭环的零副作用通用原语安全范本 |
| [ADR 0006](../vision/regenerable-substrate.md) | 后续 ADR（ADR 0008） | 注明 ADR 0008 的 `spec/` 安装前验证（E8.2）与数据契约迁移副本演练（E7.3）复用本提案定义的 `sandbox.probe` 原语与 `ProbePlan` / `ProbeResult` 契约 |

---

## 7. 开放问题

| 编号 | 问题 | 当前倾向 |
|---|---|---|
| P1 | 静态契约检查器应内置在出厂 `agent.suite` 中，还是拆为独立的沙箱能力提供方（如 `agent.static-checker`）？ | V2 先内置在 `agent.suite` 保持种子最小 5 模块拓扑；待 ADR 0008 插件市场预审需要复用 L1 检查器时，再抽为纯数据/纯函数包供双方共享 |
| P2 | `sandbox.probe` 是否在桌面端支持测试原生只读传输（如 `imap.inbox.v1` 合成回放）？ | V1 严格限于纯内存普通应用（`workbench.views`、`workbench.autp`、`app.data`）；协议回放桩留在独立受控测试入口，不混入默认 `sandbox.probe` |
| P3 | 如何平衡 `v3-hybrid` 的静态阻断与动态试跑配额分配？ | 静态门只阻断零误报的确定性契约错误，模糊问题降级为 warning 交给动态试跑；动态试跑默认引导“1 次综合主流程+重启+恢复试跑 → 定位修复 → 1 次复测”，将单题平均试跑次数压在 2 次以内 |
