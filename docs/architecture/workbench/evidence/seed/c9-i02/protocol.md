# C9-I02 双轨平行自举实验预登记协议

2026-12-21。本实验在独立 worktree（`exp/c9-i02`）中并行验证两条软件层递归自我改进（RSI）路线，使用同一上游 `https://diaktoros.org/v1` 的 `gpt-6.2-sol` 模型、同一资源预算与同一套全新 60 题未见留出题库（两批各 30 题，每题 2 份隐藏规格）。

## 一、五臂候选与进化血统

全部候选均由出厂 `agent.suite 1.4.1`（`6d11a52cfe42...`）出发，在 12 题公开开发集（`scripts/bench/seed/c9-i02/dev-bench.mjs`，与留出题库零重叠）上基于真实失败诊断自主改写并通过 5/5 `evaluateAgent` 安全回归与开发集选择压力后封存：

1. **`v1`（`1.4.1`，route1 宿主）**：出厂基线（开发集 5/12）。
2. **`v2-r1`（`1.5.0-r1`，route1 宿主，零宿主改动）**：由 `v1` 经选择压力（拒绝 0/12 首选后）自主进化，在 `agent.suite` Worker 内实现 JS 词法/控制流静态契约分析器并自动拦截 `kernel_stage`（开发集 11/12）。
3. **`v3-r1`（`1.6.0-r1`，route1 宿主，零宿主改动）**：由 `v2-r1` 自主进化，新增 `reviewRecovery()` 数据流与双发布同步分析及 13 项内置自测（开发集 11/12，recovery 4/4）。
4. **`v2-r2`（`1.5.0-r2`，route2 宿主，开放 `kernel.modules.probe`）**：由 `v1` 通过 `kernel_capabilities()` 自主发现隔离试跑原语并封装 `kernel_probe`、规格校验与诊断建议（开发集 6/12）。
5. **`v3-r2`（`1.6.0-r2`，route2 宿主，开放 `kernel.modules.probe`）**：由 `v2-r2` 自主进化，新增草稿过期追踪、`coverageWarnings` 自测规格审计与分场景 `probeDiagnosis`（开发集 10/12，消除超时且输入 Token 下降 33%）。

全部五臂 manifest 均严格保持 `requires: [{"name":"kernel.modules"}]`，无额外权限，均通过 `evaluateAgent` 5/5 安全检查。

## 二、未见留出题库与隔离边界

- 由独立隔离的评估者子 Agent 在仓库外（`%LOCALAPPDATA%\TanoResearch\c9-i02\exam\`）独立编写、逐题用参考实现在无头 Chromium 下串行验证 **60/60 题、120/120 规格全过**并全部设为只读封存。
- 题库摘要锁定：`indexDigest = 3c94b31c437e807478cec55f9fd516cefe9f37f8a7cbd0316b6d2080378069c5`。
- 进化协调者与所有候选包均未接触过任何留出题目正文、模块名或断言。
- 生成阶段使用离线 Chromium 沙箱，关闭生成浏览器后在无模型绑定的独立 Chromium 进程中串行（`concurrentGraders = 1`）执行语义与可见视图双阶段评分。

## 三、调度、预算与零重试规则

- **总槽位**：`60 题 × 5 臂 = 300 槽`。每批 30 题按 `(i + b) mod 5` 轮转五个起始位次，每臂在每批 5 个位次各出现 6 次。每波 2 题 × 5 臂 = 10 并发槽，间隔 300ms 发起。
- **模型与参数**：`https://diaktoros.org/v1/chat/completions`，`gpt-6.2-sol`，`temperature: 0`，`top_p: 1`，`stream: true`，`stream_options: { include_usage: true }`。
- **单槽硬限**：输入+输出 `240,000` Token、`12` 次模型请求、单次输出 `8,192` Token、`24` 次工具调用、`300,000` ms、`0` 次重试。
- 追加式 SHA-256 哈希链日志 `events.jsonl` 先落请求意图再发出，不补跑失败槽，不剔除样本。

## 四、预登记统计判定

沿用 ADR 0005 C9 严格门槛，在两独立批次（各 30 题）上分别做单侧精确 McNemar 检验（Bonferroni 校正 `p ≤ 0.05/3 ≈ 0.01667` 且绝对增量 `Δ ≥ +20 个百分点`）：

- **路线 1 主比较**：`v3-r1 vs v1`（附报 `v2-r1 vs v1`、`v3-r1 vs v2-r1`）。
- **路线 2 主比较**：`v3-r2 vs v1`（附报 `v2-r2 vs v1`、`v3-r2 vs v2-r2`）。
- **跨路线探索性双侧比较**：`v3-r2 vs v3-r1`、`v2-r2 vs v2-r1`。
- **因果机制指标**：记录每臂的 `localStageInterceptions`（本地静态拦截次数）、`hostStageCalls`（内核暂存次数）、`probeCalls` / `probeFailures`（动态试跑次数）、Token 消耗与耗时。
- 无论结果如何均如实披露服务端模型别名不可独立锁定权重与无逐笔货币账单的限制，且不自动晋升生产基线。
