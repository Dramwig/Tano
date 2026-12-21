# ADR 0008：模块规格、数据契约与 Q7 通用原语安全模型

> SPDX-License-Identifier: Apache-2.0

| 项 | 内容 |
| --- | --- |
| 状态 | 已接受（2026-12-21） |
| 范围 | 公共 Core（`Tano`）：`@tano.page/protocol/module-spec`、`@tano.page/protocol/q7-primitives`、`@tano.page/protocol/core`、出厂模块 `spec/spec.json` 与 `crates/tano-native/src/readonly` 通用策略驱动原语；`Tano-cloud` 作为跨宿主原语与插件市场预审消费方 |
| 关系 | 落实 [ADR 0006](../vision/regenerable-substrate.md) E7（数据比代码长久）、E8（规格随代码流动）、E9（宿主只是原语提供方），定案 [ADR 0005](composable-product.md) Q7（通用原生原语安全模型），并遵守 [ADR 0007](replaceable-shell.md) S6（验收用例与外壳无关） |

## 背景

ADR 0005（强自举与可组合产品）和 ADR 0007（可替换外壳）已经跑通了内核沙箱、意图型贡献点、可替换外壳与 180/180 交错实验，但落地终态（ADR 0006 E4）还缺两块公共协议拼图：

1. **模块规格与数据契约没有统一格式（E7 / E8）**：出厂模块带 `spec/` 的比例长期为 `0/63`，重新生成或升级模块时没有机器可校验的“存储层级优先级、数据迁移审批门槛、外壳无关 AUTP 验收用例”。
2. **通用原生原语缺少统一安全契约（ADR 0005 Q7 / E9）**：受限网络传输曾将具体域名与协议写死在可信原语中，导致 T1 可信宿主出现业务语义污染，也无法在桌面与云端宿主之间复用同一套原语配置契约。

## 决策

### M1 · 随包流动的 `spec/spec.json` 格式

每个可再生模块可在包内附带 `spec/spec.json`（协议版本 `MODULE_SPEC_VERSION = 1`，定义与校验器位于 `@tano.page/protocol/module-spec`）：

- **目标与能力声明**：`moduleId`、`moduleVersion`、`goal`、`capabilitiesRequired`、`capabilitiesProvided`。
- **数据契约（`dataContracts`）**：
  - `storageTier` 严格按 ADR 0006 E7.2 优先级分级：`workspace-files` → `tano-objects` → `private-cache`。
  - 声明 `private-cache` 时**必须**提供 `privateCacheJustification`，供审批界面展示。
  - 兼容演进标记为 `additive`；破坏性迁移标记为 `breaking-migration`，**必须**声明 `migration.fromVersion -> toVersion` 且 `migration.requiresApproval === true`（先在副本执行验证，提交走条件写入并保留迁移前版本）。
- **外壳无关的验收用例（`acceptanceCases`）**：
  - `targetRoot` 必须以 `module:` 开头（ADR 0007 S6 稳定模块 AUTP 子树根）。
  - `sideEffects` 必须固定为 `isolated-only`（ADR 0006 E8.4：禁止真实凭据或外部副作用）。
  - 校验器显式拒绝任何引用 `shell.workbench.*`、布局位置名（`sidebar`、`topbar`、`tabBar`）或屏幕坐标的步骤目标。
- **可选谱系（`lineage`）**：默认仅保留本机，不自动上传。

### M2 · 规格的三种宿主用法

1. **安装预检**：安装或更新带 `spec/` 的插件包前，宿主校验 `spec/spec.json` 并在隔离沙箱运行 `acceptanceCases`；通过结果作为审批界面的附加依据，**永不替代权限审批**。
2. **按需改写**：Agent 改写模块后，原有 `acceptanceCases` 必须继续通过；若修改数据契约导致不兼容变更，必须走破坏性迁移审批。
3. **清空重建（T2）**：保留可信宿主、公开协议与用户资产，按 `spec/spec.json` 驱动重建等价模块并验证旧数据可读。

### M3 · Q7 通用原生与跨宿主原语安全契约

`@tano.page/protocol/q7-primitives` 定义三类受审批的通用原语配置契约（桌面与云端宿主按 ADR 0006 E9 共享同一协议，区别仅在于宿主提供的原语集合与配额）：

1. **受限网络原语（`net.readonly` / `net.http`）**：
   - `hosts` 必须为 1–16 个显式公网域名，禁止通配符、字面 IP、回环与内网段（SSRF 拦截）。
   - `tls` 必须为 `true`；`readonlyOnly: true` 时仅允许 `GET` / `HEAD` 或宿主受控只读协议操作。
   - 强制窗口调用次数、单次响应字节与累计字节配额（先预留、后结算，取消不退额）。
   - 原生侧 `crates/tano-native/src/readonly` 彻底抽象为策略驱动的 `ReadonlyPolicy` 原语，具体协议适配器留在业务域模块，保证 T1 业务名词命中为 0。
2. **不透明凭据句柄（`credentials.handle`）**：
   - 沙箱仅持有不透明 `handleId`，`exposesPlaintextToSandbox` 恒为 `false`。
   - 凭据绑定显式 `targetHosts`，由宿主在发包边界从系统钥匙串或云端密钥库注入。
3. **租约绑定的后台任务（`tasks.schedule`）**：
   - 最小周期 60 秒、单次上限 300 秒，生命周期绑定 `ActivationRegistry` 租约，停用即停止。
   - 显式声明本地降级策略（`while-open` / `manual-only`）与 `supportsCloudResident`，使同一模块在桌面打开时运行、接入云端宿主后无缝获得常驻执行能力。

## 验收与首批落点

- `@tano.page/protocol/module-spec` 与 `@tano.page/protocol/q7-primitives` 提供完整运行时校验器与单元测试，并通过 `@tano.page/protocol/core` 统一导出。
- 首批 5 个出厂沙箱模块（`kanban`、`daily-report`、`task-insights`、`excalidraw`、`tano.folder-home`）已附带并通过 `module-specs.test.ts` 校验，[substrate-baseline.mjs](../../../scripts/check/substrate-baseline.mjs) 实测指标从 `0/63` 推进至 `5/63`。
- `scripts/check/check-boundaries.mjs` 将 T1=0 纳入强制门禁，保证后续原语扩展不再向可信宿主回渗业务名词。
