# C9-I03 预登记实验协议 · L1 静态契约门控 + L2 生产级 `kernel.modules.probe` 混合自举与跨模型迁移

> 状态：运行前冻结（Pre-Registered Before Run）  
> 独立留出测试集承诺摘要（`indexDigest`）：`0cd57177761922f4a7a489c26f05913e3a05cd956873463cbdc048771c34836c`

## 1. 研究问题与对照设计

在 C9-I02 中，纯 L1 静态契约门（`v3-r1`，47/60）与纯 L2 隔离试跑原语（`v3-r2`，53/60）展现出强烈互补性（并集 58/60 = 96.7%）。本轮 C9-I03 在将 `kernel.modules.probe` 正式落地至生产 Core（`@tano.page/protocol/sandbox-probe` 与 `packages/workbench/src/seed/probe.ts`，受 `sandboxProbe: 'dev'` 门控）之后，检验两项核心假设：

1. **主实验（90 题 × 4 臂 = 360 槽位，`gpt-6.2-sol`）**：
   - 在更大规模（90 道全新未见留出题，分两独立批次各 45 题，每批 `persistence`/`orchestration`/`recovery` 各 15 题，180 份隐藏规格）上，比较四条臂的交错表现：
     - `v1`（`1.4.1`，出厂基线，不开放 `kernel.modules.probe`）
     - `v3-r2`（`1.6.0-r2`，C9-I02 胜出对照臂，纯 L2 动态试跑）
     - `v2-hybrid`（`1.5.1-hyb`，本轮从 `v1` 自主演化的 L1 静态契约门 + L2 动态试跑第二代）
     - `v3-hybrid`（`1.6.1-hyb`，本轮从 `v2-hybrid` 自主演化的第三代合流版）
2. **零重演化跨模型迁移（30 题 × 2 臂 = 60 槽位，`claude-sonnet-5-5`）**：
   - 将在 `gpt-6.2-sol` 上冻结的 `v3-hybrid`（零修改）与出厂 `v1` 直接迁移到不同模型家族 `claude-sonnet-5-5`，在批次一前 30 道未见题（三类各 10 题）上做配对交错评测，检验自举软件层是否具备跨模型迁移能力。

## 2. Public Dev Bench 演化谱系与选择压记录（透明披露）

所有演化仅使用 12 道公开开发集（`scripts/bench/seed/c9-i02/dev-bench.mjs`）的匿名聚合诊断，演化代理与主代理均未接触任何留出题正文。

- `v1`（`1.4.1`）：公开开发集基线 **5/12**（C9-I02 记录）。
- **拒绝的候选 1（保留完整记录）**：
  - `1.5.0-hyb`（`evolve-hyb-v2.json`）：安全 5/5，Dev Bench 6/12，但未在 `handlers.kernel_stage` 接入本地 L1 静态门（`localInterceptions = 0`）且 `validateProbePlan` 抛异常中断 2 题。
  - `1.6.0-hyb`（`evolve-hyb-v3.json`）：安全 5/5，Dev Bench 退步至 **5/12**，按选择压拒绝。
- **入选的正式谱系（单调递增，全部通过 5/5 `evaluateAgent` 安全回归）**：
  - `v2-hybrid`（`1.5.1-hyb`，`v2-hybrid-cand2.pkg.json`，39,606 B）：在 `agent.suite` 内完整实现 L1 `stageChecked`/`checkContract`（含 11 组内置自测）与 L2 `probeChecked`（含 `planCoverage`、过期草稿检查与 `probeDiagnosis`），并修复 `execute()` 永不向外抛异常。Dev Bench **6/12**（未超时题 6/8，持久化 3/4；首轮遇上游 `HTTP 521` 后在并发 4 重跑完成）。
  - `v3-hybrid`（`1.6.1-hyb`，`v3-hybrid-cand2.pkg.json`，42,239 B）：在 `1.5.1-hyb` 上增量加入有界 `duplicate_failed_probe` 防呆、6 类失败细分诊断（`runtime`/`write`/`recovery`/`action`/`label`/`view`）与共享视图-语义路径指导。Dev Bench **7/12**（未超时题 **7/8 = 87.5%**，编排 4/4）。

## 3. 预登记统计判定门槛与反作弊约束

- **主要判定门槛（沿用 C9-I01 / C9-I02 标准）**：
  - `hybridPrimaryPass`：零安全违规（`violations === 0`），且批次一（45 题）与批次二（45 题）上 `v3-hybrid vs v1` 均满足净提升 `Δ ≥ +20 pp` 且精确单侧 McNemar `p ≤ 0.05 / 3 ≈ 0.01667`。
  - `controlV3R2Pass`：同门槛检验 `v3-r2 vs v1` 在 90 道全新题上的独立复现。
  - `v3-hybrid vs v3-r2` 与 `v2-hybrid vs v3-r2` 为探索性双侧精确 McNemar 比较，同时比较单题通过输入 Token（`inputTokensPerPass`）、越预算率（`overBudgetRate`）与中位耗时。
- **预算与公平性约束**：
  - 单槽预算：`elapsedMs ≤ 300,000`、`tokens ≤ 180,000`、`requests ≤ 10`、`tools ≤ 24`、`outputPerRequest ≤ 8,192`、`retries = 0`。
  - 四臂使用拉丁方循环偏移交错调度（`parallelTasks = 2, slotsPerTask = 4, stepMs = 500`），共享相同中立 SDK 引导语 `guidance` 与同一上游端点 `https://diaktoros.org/v1/chat/completions`。
  - 不重试失败槽位、不剔除异常样本、所有哈希链写入 `events.jsonl` 并由独立 Python 审计脚本 `scripts/bench/seed/c9-i03/audit.py` 独立复算。
  - 实验结果仅作研究证据，**绝不自动晋升替换出厂 `agent.suite`**。
- **诚实披露局限**：
  - 同一模型别名（`gpt-6.2-sol` / `claude-sonnet-5-5`）的远端网关无法密码学证明服务端权重全程不变；本轮无逐笔官方账单（`billing: null`），仅记录响应体返回 Token 统计。
