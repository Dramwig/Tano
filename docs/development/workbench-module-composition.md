# W3.5 执行计划：动态模块依赖、能力事件与发行版组合

> SPDX-License-Identifier: Apache-2.0

| 项目 | 内容 |
| --- | --- |
| 状态 | 2026-12-16 · W35-01～16 已完成，W4 拆包后追加的 W35-17～20 已完成本地回归 |
| 设计依据 | [ADR 0003](../architecture/workbench-platform.md) D9–D11 已接受，本文负责拆分实施与验收。决策变更先更新 ADR |
| 顺序 | W3 抽出文件工作区 → **W3.5 组合语义** → W4 物理拆包。可提前盘点，实施基线取 W3 收口后的版本 |
| 边界 | [ADR 0001](../architecture/agent-native-kernel.md) 的可信基与候选切换、[ADR 0002](../architecture/agent-kernel-full-modularization.md) 的单一模块运行态、[内核 ABI](../../packages/kernel/ABI.md) |

**最终要演示的操作**是在有未保存编辑的同页中停用文件工作区。用户取消保存时，所有模块保持运行。保存成功后，依赖文件的模块停止，无关模块照常工作。重新启用工作区，原有联动恢复，全程无需刷新页面。用户和 Agent 都能查到每个模块来自哪一层、为何等待、如何恢复。

## 如何逐项执行

可以直接使用这条任务指令，将编号换成下一项。

> 按 docs/development/workbench-module-composition.md 只完成 W35-01。先核对前置条件和当前源码，保留已有工作。执行该项验收，回填证据和下一项编号。若有阻塞，记录已完成部分、原因和恢复条件，不提前勾选。

- 每个编号只在下文出现一个复选框。按编号顺序做即可。括号内列出直接前置项，跨阶段可以据此判断能否独立开始。
- 完成时把该项改成 `[x]`，在文末追加一行记录。已有实现仍需验证。未验证、被否决或只有设计的项目保持未勾选。
- 每次只改当前项涉及的代码、测试、文档和必要的接口快照。路径按 W3.5 前的目录给出，遇到文件移动时按符号定位。不要把 W4 的目录移动混进来。
- 对外契约随实现同步更新。新增未发布功能按[功能开关规则](feature-gating.md)登记为 `dev`。保留一套模块运行态，停用试点时仍执行原有强制检查。

| 顺序 | 完成后能验证什么 | 对应决策 |
| --- | --- | --- |
| W35-01 | 从同一份源码复现旧行为，留存清单与性能基线 | W3 → W3.5 |
| W35-02～07 | 依赖图、等待、停用、热替换、实际加载与工作区恢复 | D9 |
| W35-08～11 | 声明及审批拦截权限、跨域决策、受信中间件、工具试点 | D10 |
| W35-12～14 | 覆盖层合成、出厂清单迁移、来源与诊断 | D11 |
| W35-15～16 | 用户场景、兼容性、冷启动与 W4 交接 | W3.5 退出条件 |
| W35-17～20 | 停用否决、用户停用意图、真实出厂依赖及发行版自省 | 拆包后收尾 |

## 一、建立可重复的基线

### W35-01 · 固定复现与对照样本

- [x] **W35-01**（前置：核对 W3 实际进度）记录基线、补最小复现、留存迁移前样本。

规划时本地 HEAD 为 `7f2e602`，工作区另有 W3 变更。下表来自一次内存内受信模块实验。提供者返回普通对象，消费方分别保存激活时的句柄、在每次读取时重新调用 `ctx.capability()`。两组实验使用独立内核。这里没有验证沙箱 RPC。

| 操作 | 当时的消费方状态 | 缓存读取 / 重新获取 | 本阶段预期 |
| --- | --- | --- | --- |
| 卸载 V1 | failed，未清理 | 1 / 不可用 | 已清理并进入 waiting |
| 再加载 V2 | 仍为 failed | 1 / 2 | 自动激活，新作用域读到 2 |
| 直接将 V1 换成 V2 | active，未重启 | 1 / 2 | 提交后受信依赖方重启，读到 2 |

1. 检查 [W3 退出条件](../architecture/workbench-platform.md)、当前 SHA、未提交差异和 W1 棘轮。若 W3 未收口，先完成可独立复现的部分，之后再固定最终基线。
2. 从 [现有撤回测试](../../packages/kernel/src/kernel.test.ts) 和 [热替换测试](../../packages/kernel/src/swap.test.ts) 提取可复用夹具，统计激活、清理、订阅次数。保留失败候选对照。后续按新契约更新旧断言，不长期保留互相矛盾的期望。
3. 保存迁移前同页、minimal、base 的独立清单样本，包括条目顺序、能力、摘要和加载器标识。记录浏览器冷启动基准构建与测量环境，保留可复测产物或构建方法。

**验收**　同一版本能重跑上述场景。清单期望值不依赖未来的合成函数。记录 W3 收口版本和对照产物位置，区分已提交源码与工作区差异。

## 二、D9 动态依赖生命周期

### W35-02 · 统一依赖判定和图算法

- [x] **W35-02**（前置：01）实现无产品依赖的图计算，供清单校验、运行时预检、加载及停用复用。

从 [能力表](../../packages/kernel/src/capabilities.ts)、[发行版校验](../../packages/workbench/src/kernel-host/factory/distro-manifest-schema.ts) 和 [加载器](../../packages/workbench/src/kernel-host/factory/modules.ts) 核对输入。合并条目与模块定义的声明，识别宿主已提供的能力。必需项和带 `config` 的可选绑定形成阻塞边，普通可选项仅用于联动。跨域依赖保持可选。L0 只处理模块和能力，L1 负责平台、功能开关及发行版筛选。

**验收**　链式、菱形、独立节点和倒序声明均有确定结果。缺失提供者可解释，重复提供者明确报错。清单与运行期 stage 都能指出阻塞环的模块和能力路径。普通可选联动不制造死锁，菱形公共节点只处理一次。

### W35-03 · 引入等待与自动激活

- [x] **W35-03**（前置：02）在 [内核](../../packages/kernel/src/kernel.ts)、[类型](../../packages/kernel/src/types.ts) 和[模块管理器](../../packages/kernel/src/modules/manager.ts) 落实登记、等待和重新激活。

保留 `load` 默认 `whenUnavailable: 'fail'`。只有出厂加载与恢复已获批代码可选择 `'wait'`。新装、stage 和候选探针缺依赖时立即反馈。为 `inspect` 增加 `waiting`、`missing` 与待重新批准原因。发布能力后按拓扑唤醒，沙箱复核批准哈希和绑定描述，重新走观察窗口。

**验收**　迟到的两个提供者全部就绪后恰好激活一次。等待期间没有贡献和写入。手动停用后不被唤醒。内容或审批描述改变时不能沿用旧批准。真实激活错误与缺依赖可区分，默认调用仍按旧约定失败。

### W35-04 · 可否决的级联停用

- [x] **W35-04**（前置：03）计算受影响闭包，整批预检通过后才开始释放。

引入 `beforeDeactivate(ids, reason)`。L1 通过[缓冲协议](../../packages/workbench/src/shell/contracts/buffers.ts) 检查所有受影响缓冲，把保存检查与撤掉文件处理器分开。预检通过后按逆拓扑清理依赖方，最后释放提供方。显式停用的目标保持停用，仍希望运行的依赖方返回等待。保留工作区的基线哈希、三方合并与冲突副本规则。

**验收**　链和菱形各调用一次批量预检。取消、保存失败或尚未解决的冲突导致否决时，零模块释放、原贡献可用。成功时计时器、事件、绑定和视图各回收一次。恢复后无重复注册。并发启停不能绕过预检。

### W35-05 · 修复热替换后的旧句柄

- [x] **W35-05**（前置：04）区分候选失败、提供者提交成功、依赖方重启失败三种结果。

切换前完成必要的停用预检。提交前保持旧版本服务，候选不得写出。成功后受信强依赖方按 D9 保存快照、清理、重新激活、迁移。无迁移钩子时明确冷启动。沙箱通过 RPC 晚绑定，保留仍有效的订阅。普通可选能力按使用时获取，检查并移除激活期缓存。通过 `SwapResult.dependents` 报告逐项结果。

**验收**　重跑 01 的两个实验，覆盖普通对象、`forCaller`、沙箱 RPC 与事件。候选失败时旧依赖方重启次数为零。提交后消费方使用 V2，事件只收一次。个别依赖方迁移失败时提供者仍为 V2，失败可见且可重试。验证 `agent.suite` 仍只在轮次结束后切换。

### W35-06 · 接入发行版启动与故障诊断

- [x] **W35-06**（前置：03～05）让真实加载器、模块控制器和管理界面使用同一份运行状态。

并行预取、拓扑串行激活。同层按声明顺序，过渡期兼容 `order` 提示并告警，W6 再移除。界面分组仍按声明顺序。首轮结束发出 `settled`，无需等所有能力出现。显示缺失能力、可能的提供者、待重新批准、失败和手动重试。依赖变化导致同一模块 60 秒内重启超过 3 次即停止自动重试。

**验收**　倒序清单也能启动。平台过滤、用户停用、无提供者、审批变化和异常各有明确原因。使用模拟时钟覆盖第 3 次与第 4 次边界、窗口过期、手动重试和自身或提供者哈希变化。模块管理、内核自省及 AUTP 显示一致。

### W35-07 · 用真实工作区验收依赖图

- [x] **W35-07**（前置：06）检查 [出厂清单](../../packages/distro-docs/src/kernel-host/factory/distro-manifest.ts) 与工作区、编辑器及其他消费模块的实际声明，补齐真实依赖。

逐项区分底座贡献点 `workbench.*` 与领域服务 `workspace.*`。不要为了让示例通过给所有模块添加文件依赖。核对无工作区、仅编辑器和同页三种组合，明确各自可用入口与等待原因。

**验收**　在同页停用、启用 `tano.workspace` 两轮，无需刷新。关联模块进入等待再恢复，无关模块保持运行。分别测试脏草稿、用户取消、外部并发编辑和正常保存。文件无静默覆盖，命令、标签、监听器与 AUTP 节点无残留或重复。无工作区发行版可独立启动。

## 三、D10 能力事件与工具试点

### W35-08 · 事件声明与拦截审批

- [x] **W35-08**（前置：02）扩展 [manifest schema](../../packages/kernel/schema/manifest.json)、运行期校验、能力描述和[宿主审批](../../packages/workbench/src/kernel-host/kernel/approval.ts)。

字符串事件沿用 `notify`。对象声明支持 `name / mode / deadlineMs / onTimeout`。订阅 `bail` 或 `waterfall` 必须在对应 `requires[].intercepts` 中点名，stage 和订阅时分别校验。审批界面展示参与的决定。按 ADR 0003 D7 落实能力主版本缺省值 1，已有事件改变模式需提升主版本。

**验收**　旧包可加载，原通知不等待返回。未知事件、缺少声明、未经批准扩大拦截范围、执行域不符和版本不兼容的请求均被拦截。新旧版本审批差异可读，普通通知订阅不额外申请拦截权限。

### W35-09 · 实现跨域 bail

- [x] **W35-09**（前置：06、08）实现 `dispatchCapabilityEvent`、Worker reply 和[执行器一致性用例](../../packages/kernel/src/testing/index.ts)。

先受信后沙箱，同域按拓扑和订阅顺序调用。首个非 `undefined` 结果结束分发。区分无意见、`null`、`false` 和 `0`。沙箱默认限时 250 ms，上限 2000 ms，沿用消息预算。超时、抛错或无效返回按 `pass` 或 `{ bail: value }` 处理。提供方校验业务形状。

**验收**　覆盖顺序、短路、旧执行器无 reply、超大消息、迟到回复、卸载和热替换。连续超时 3 次只退订该订阅并通知用户。新增 `capability-event-bail`，同步更新[浏览器用例的预期列表](../../tests/e2e/workbench/kernel-conformance-browser.spec.mjs)，实际执行浏览器用例。

### W35-10 · 实现受信 waterfall

- [x] **W35-10**（前置：08、09）在受信域实现 `(payload, next)` 的环绕调用，复用调度、作用域清理和声明校验。

**验收**　两个订阅方分别改写输入和输出，能断言进入、退出顺序。不调用 `next` 时下游不运行。重复调用、抛错、中途撤回的行为有明确测试。沙箱无法订阅此模式。强制授权、条件写入和恢复入口均处于可短路链之外。

### W35-11 · 接入首个真实工具事件

- [x] **W35-11**（前置：09、10）沿 [工具贡献桥](../../packages/workbench/src/shell/contributions/assistant-tools.test.ts) 追到实际执行点，在 `workbench.agent-tools` 试点 `before-execute`。

使用 `bail` 和 `{ deny: string }` 表达附加否决，明确哪些策略可外置。无订阅者时保留原有执行路径。只向已批准的订阅者发送决策所需数据。事件名及业务结果由提供方定义，L0 不引用助手。

**验收**　分别验证正常执行一次、明确拒绝执行零次、订阅超时、模块卸载和用户拒绝。任何订阅者均无法替用户批准操作。用户和 Agent 能看到拒绝原因。若引入试点模块，记录来源、执行域、能力、卸载降级、AUTP 可见性与 `agent.suite` 热替换路径。

## 四、D11 发行版组合与来源追踪

### W35-12 · 实现纯函数合成与权限校验

- [x] **W35-12**（前置：02）在现有清单契约旁实现 `DistroOverlay` 和 `composeDistro(base, overlays)`。W4 再做物理迁移。

按基础、产品、开发、用户顺序合成，输出 `{ manifest, provenance }`，逐字段记录生效来源。按 D11 校验 `extends`、版本、操作和字段白名单，再校验最终清单与依赖图。错误指出覆盖层、模块和字段。

| 操作 | 必测允许场景 | 必测拒绝场景 |
| --- | --- | --- |
| add | 使用宿主已登记模块 | 未知加载器、夹带可执行代码、重复 ID |
| remove | 移除可省略条目 | 删除外壳、受保护模块，或借删除再添加绕过限制 |
| set | 允许层修改白名单字段 | 修改加载器、摘要、信任域、来源或权限 |
| replace | 产品层替换有效条目 | 开发层或用户层替换、提升权限 |

**验收**　同一输入重复合成结果一致，输入对象未修改。用户层只允许启停及可调开关。工作区文件不能覆盖发行版，工作区代码仍走原有信任流程。失败时不应用半份清单。

### W35-13 · 迁移出厂清单并做等价比较

- [x] **W35-13**（前置：01、07、12）以空的 `tano.base-workbench` 为根，把同页与 minimal 改写成产品覆盖层。

保留开发渠道选择入口和现有用户启停存储格式。先在 W35-12 后、改写前冻结一份直接对照清单，与 01 的样本核对并记录 D9/D10 有意引入的差异。加载器按登记身份比较，不能只做丢弃函数的 JSON 序列化。

**验收**　重写前后同页清单除 `order` 外完全等价，单独验证分组顺序、加载器映射和摘要。base 零领域模块，minimal 与迁移前行为一致。旧用户设置读取后仍生效。补一份 Tano-cloud 模块选择示例，保留 CloudExtension v1，本阶段不迁移消费仓库。

### W35-14 · 让用户与 Agent 查询生效结果

- [x] **W35-14**（前置：06、13）在底座提供只读 `workbench.distro.describe()`，接入模块管理、AUTP、`kernel_capabilities` 和新增的 `npm run distro:dump`。

**验收**　用同一组覆盖层检查 CLI、管理页与 Agent 得到的清单和字段来源。运行期另显示等待原因与实际提供者，离线 CLI 不伪造运行态。选择一个被用户停用的模块和一个缺依赖的模块，能分别解释恢复方式。结果不含凭据、代码或可写宿主对象。

## 五、跨阶段验收与交接

### W35-15 · 端到端与兼容性回归

- [x] **W35-15**（前置：07、11、14）在同一候选版本运行下列场景，记录操作、预期、实际结果和失败复现位置。

| 场景 | 通过标准 |
| --- | --- |
| 工作区停用、否决与重启 | 07 的所有分支在真实工作台通过。无刷新，无丢稿，无静默覆盖 |
| 热替换成功与失败 | 新句柄生效，候选失败不影响旧版本。依赖方重启失败能独立诊断 |
| 旧版模块与执行器 | ABI 1 旧包、Plugin V2、既有事件仍可用，浏览器一致性用例明确包含并通过新增 bail 场景 |
| 自举与恢复 | 候选探针失败保留旧版本。会话结束前不切换，自举契约 1、启动保护和出厂恢复仍有效 |
| 多发行版 | 同页、minimal、base 启动符合预期，覆盖来源可查，用户启停跨重启保持，未批准代码不运行 |

### W35-16 · 核对契约和冷启动预算，交接 W4

- [x] **W35-16**（前置：15）在最终修订复核退出条件，更新 [ABI 文档](../../packages/kernel/ABI.md)、[公开签名](../../packages/kernel/api/public.api.txt)、模块编写指引、更新日志及 ADR 阶段状态。

1. 审阅宿主 API 差异和 ABI 1 增量。写明可选句柄按需获取、等待与重试、拦截审批、旧执行器行为、`order` 的 W6 移除计划。记录更新日志位置，版本发布仍按[发布流程](../release/release-automation.md)独立执行。
2. 运行边界与结构检查，核对 W1 棘轮没有增加。核查清单摘要及链接。对最终修订重跑受变更影响的验收。
3. 按[冷启动预算](../architecture/cold-start-budget.md)在同机相近负载下连续重测 W35-01 基线与候选。每组 11 轮，首轮预热排除。记录原始结果、编辑器与工作区就绪中位数。以编辑器就绪时间计算 `(候选 / 基线 − 1) × 100%`，W3.5 回退须 **≤ 3%**。桌面数据单列，浏览器结果不代替桌面证据。

**验收**　前 15 项均有可复核记录，退出条件逐条有证据。超预算或关键场景未验证时保留未勾选并写明阻塞。交接只列出 W4 包和导入路径的迁移范围。

## 六、拆包后收尾

- [x] **W35-17**　[出厂加载器](../../packages/workbench/src/kernel-host/factory/modules.ts)在内核停用预检中检查受影响的缓冲与文件处理器。处理器只在作用域释放时撤回。保存失败、用户取消、后续钩子否决或无依赖方的热替换被拒时，旧注册仍可使用。预检已成功保存的内容不回滚。
- [x] **W35-18**　等待中的模块仍有启用意图。关闭开关会取消内核等待登记或延迟加载预约。提供者恢复后，手动停用的模块保持停用。再次启用可重新等待。
- [x] **W35-19**　[同页清单](../../packages/distro-docs/src/kernel-host/factory/distro-manifest.ts)为编辑器、修订建议、图谱、模板、导入、数据表、文件夹主页、附件、对象与 Git 补齐工作区依赖。保留 minimal 的独立编辑器。按需加载的入口随依赖撤回与恢复，不为等待而加载代码。历史基线保持原样，测试单列这十条变化。
- [x] **W35-20**　模块声明 `requires: [{ name: 'workbench.distro' }]` 后可读 `describe()` 或 `describe(id)`。能力由 `tano.workbench` 提供，可经 `kernel_capabilities` 发现。设置页和 AUTP 显示来源、个人覆盖与缺失能力。CLI 使用同一描述函数读取真实合成清单，离线输出不包含运行状态和本机用户偏好。见[发行版接口](../architecture/workbench/distro-api.md)。

## 本地验证入口

在仓库根目录按本项改动选用。下列是执行计划，命令本身不代表已通过。新增测试应纳入对应分组。

```powershell
# D9 / D10 内核与工作台
npm test -- packages/kernel/src
npm test -- packages/workbench/src/kernel-host/factory packages/distro-docs/src/kernel-host/factory packages/workspace/src/workspace/distro packages/workbench/src/shell/contracts/buffers.test.ts
npm test -- packages/workbench/src/kernel-host/kernel/approval.test.ts packages/workbench/src/shell/contributions/assistant-tools.test.ts
npm run test:plugins:browser -- workbench/kernel-conformance-browser.spec.mjs
npm run test:plugins:browser -- workbench/kernel-browser.spec.mjs
npm run test:plugins:browser -- workbench/factory-modules-browser.spec.mjs
npm run distro:dump -- --distro workbench

# D11 与收口
npm run distro:digests:check
npm run boundary:check
npm run structure:check
npm run docs:check
npm run typecheck
```

涉及公开签名时用 `npm run kernel:api:update` 生成并审阅差异。该命令会写文件。性能测试按上方链接准备两份生产构建，测量期间不并行跑其他浏览器测试。

## 后续评估，不计入 W3.5

| 议题 | 何时再评估 |
| --- | --- |
| 多实例服务与作用域 | 出现同一内核中同名能力需要两个并存实例的真实用例时，先验证现有调用方句柄能否满足 |
| 拓扑分层并行、更多事件模式 | 按 ADR 0003 Q7–Q9，以启动数据、实际消费方及沙箱 bail 稳定性为依据 |
| Agent Loop、上下文、记忆等独立替换 | 另立 L2 设计，先明确会话所有权、强制授权和失败恢复。保留自举探针与可信恢复路径 |
| 能力目录与作者工具 | W6 公开 API 前评估由类型、schema 和自省信息生成文档，避免维护多份接口说明 |

## 执行记录

每次完成或遇阻时追加。工作区未提交时写明 HEAD 和相关差异，不能只填提交号。证据可用测试名称、命令摘要或报告路径。

| 日期 | 编号 | 状态 | 测试版本与改动 | 验收结果或阻塞原因 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| 2026-12-16 | 规划 | 已建清单 | 基于工作区 ADR 0003 D9–D11 | 仅记录先前最小实验，实施验收尚未开始 | W35-01 |
| 2026-12-16 | W35-01 | 已完成 | 基线 HEAD `f3f9548`（W3 收口提交；W1 棘轮 17 文件 / 43 边）；新增 `packages/kernel/src/composition-baseline.test.ts`、`packages/workbench/src/kernel-host/factory/distro-baseline.test.ts` 与 `__fixtures__/w35-distro-baseline.json`（工作区另有未提交的 W3.5 文档） | 复现全部 3 行旧行为与候选失败对照（4/4 用例通过）；冻结 `workbench` / `minimal` / `base` 迁移前清单与 `loaderIds` 样本；`boundary:check` 与 `structure:check` 通过；冷启动基准按 `docs/architecture/cold-start-budget.md` 锚定 `f3f9548`（W35-16 同机连续对照 `npx vite build` + `npm run bench:cold-start -- --runs 11`） | W35-02 |
| 2026-12-16 | W35-02 | 已完成 | HEAD `f3f9548` + 工作区改动：新增 L0 零依赖 `packages/kernel/src/graph.ts` 及 `graph.test.ts`；导出并更新 `packages/kernel/api/public.api.txt`；接入 `distro-manifest-schema.ts`（重复提供者与阻塞环校验）与 `kernel.ts` / `modules/manager.ts`（运行期 `stage()` 图校验） | `packages/kernel/src`（含 `graph.test.ts` 8 用例、`schema.test.ts` 15 用例）+ `distro-baseline.test.ts`（17 文件 / 112 用例全通过）；覆盖链式、菱形、独立节点、倒序声明、缺失/重复提供者、可选 `config` 阻塞环、普通可选项无死锁、逆拓扑停用闭包与运行期 `stage()` 拦截；`boundary:check`、`structure:check` 通过 | W35-03 |
| 2026-12-16 | W35-03 | 已完成 | HEAD `f3f9548` + 工作区改动：在 `types.ts`、`capabilities.ts`、`kernel.ts`、`modules/manager.ts` 新增 `waiting` 状态、`LoadModuleOptions.whenUnavailable`（默认 `'fail'`）、`inspect()` 的 `missing` / `waitingReason` / `needsReapproval` 字段、拓扑自动唤醒与沙箱批准哈希/绑定描述复核；更新 `public.api.txt`；新增 `packages/kernel/src/waiting.test.ts` | `packages/kernel/src` 全部 17 文件 / 115 用例通过（含 `waiting.test.ts` 5 用例与 `schema.test.ts` 公开签名校验）；验证双提供者就绪恰好激活一次、等待期零副作用、手动卸载不唤醒、真实激活错误与等待区分、沙箱观察窗唤醒；`boundary:check`、`structure:check` 通过 | W35-04 |
| 2026-12-16 | W35-04 | 已完成 | HEAD `f3f9548` + 工作区改动：在 `types.ts` / `kernel.ts` 实现 `beforeDeactivate(ids, reason)`、`onBeforeDeactivate`、生命周期串行队列与逆拓扑级联停用（目标 `disposed`，期望运行的依赖方清理后转 `waiting`）；在 `shell/contracts/buffers.ts` 新增 `createBufferDeactivationPreflight`；更新 `public.api.txt` 与旧测试断言；新增 `deactivation.test.ts` | `packages/kernel/src` + `buffers.test.ts` 全部 19 文件 / 121 用例通过；验证链/菱形单次批量预检、否决时零释放、成功时逆拓扑单次清理与恢复无重复、并发卸载串行不可绕过预检、缓冲取消/冲突/失败否决；`boundary:check`、`structure:check` 通过 | W35-05 |
| 2026-12-16 | W35-05 | 已完成 | HEAD `f3f9548` + 工作区改动：在 `types.ts` / `kernel.ts` 新增 `SwapDependentOutcome` 与 `SwapResult.dependents`；`activateCandidate.commit()` 在提交前执行 `beforeDeactivate(..., 'swap')` 预检，提交后按拓扑顺序重启受信强依赖方（有 `snapshotState` + `migrate` 时迁移，否则明确冷重启），依赖方失败不影响提供者 V2 且可见可重试；更新 `public.api.txt`、`composition-baseline.test.ts`、`swap.test.ts`；新增 `swap-dependents.test.ts` | `packages/kernel/src` 全部 19 文件 / 121 用例通过（含 `swap-dependents.test.ts` 3 用例、`composition-baseline.test.ts` 3 用例、`swap.test.ts` 8 用例、`agent-suite.test.ts` 14 用例）；验证普通对象/`forCaller`/事件单次投递、候选失败与预检否决零重启、依赖方迁移失败隔离与重试、`agent.suite` 轮次结束切换；`boundary:check`、`structure:check` 通过 | W35-06 |
| 2026-12-16 | W35-06 | 已完成 | HEAD `f3f9548` + 工作区改动：在 `kernel.ts` 实现 60 秒内最多 3 次自动依赖重启的防抖动保护（窗口过期/手动重试/提供者指纹变化时重置）；在 `factory/modules.ts` 接入并行预取 + 拓扑串行激活 + `settled` 事件 + 统一运行时诊断（`state` / `missing` / `possibleProviders` / `inactiveReason`）；在 `module-controller.ts` 新增 `retry(id)`；新增 `topological-boot.test.ts` | `topological-boot.test.ts`、`modules.test.ts`、`distro-manifest.test.ts`、`unload-regression.test.ts`、`kernel.test.ts` 全部通过；验证倒序清单拓扑启动、`settled` 触发、缺失与候选提供者诊断、模拟时钟 3/4 次边界与窗口过期/手动重试/指纹变更重置；`boundary:check`、`structure:check` 通过 | W35-07 |
| 2026-12-16 | W35-07 | 已完成 | HEAD `f3f9548` + 工作区改动：在 `kernel-host/boot.ts` 接入 `kernel.onBeforeDeactivate(createBufferDeactivationPreflight(...))`；在 `workspace/distro/contribution.test.ts` 新增真实工作区两轮停用/启用验收（关联模块进 `waiting` 再恢复、无关模块保持运行、脏草稿取消否决、外部冲突否决、正常保存落盘、命令/AUTP 无残留无重复、无工作区 `tanoBaseDistroManifest` 独立启动） | `workspace/distro/contribution.test.ts`（3/3）+ `distro-manifest.test.ts`（3/3）+ `boundary:check` + `structure:check` 全部通过 | W35-08 |
| 2026-12-16 | W35-08～10 | 已完成 | HEAD `f3f9548` + 工作区改动：扩展 `manifest.json`、`manifest.ts`、`types.ts`、`capabilities.ts`、`kernel.ts`、`sandbox/activation.ts`、`dom/sandbox-executor.ts`、`sandbox-glue/kernel-worker.js`（已同步 `sources.ts`）与 `approval.ts`，落地 `apiVersion`（默认 1）、`intercepts` 声明/审批、跨域 `bail`（受信优先、默认 250ms/上限 2000ms、保留 `null/false/0`、3 次连续超时自动退订并通知、旧执行器降级）与受信 `waterfall`（`(payload, next)` 环绕、短路、重复 `next` 防护）；更新 `public.api.txt`、`testing/index.ts` 与 `kernel-conformance-browser.spec.mjs`；新增 `capability-events-d10.test.ts` | `packages/kernel/src` + `approval.test.ts` 全部 21 文件 / 131 用例通过；Playwright 浏览器一致性测试 `kernel-conformance-browser.spec.mjs`（含 `capability-event-bail`）实测通过（684ms）；`boundary:check`、`structure:check` 通过 | W35-11 |
| 2026-12-16 | W35-11 | 已完成 | HEAD `f3f9548` + 工作区改动：在 `factory/modules.ts` 为 `workbench.agent-tools` 声明 `before-execute`（`bail`、250ms、`onTimeout: 'pass'`）并由 `tano-workbench-module.ts` 绑定至 `assistant-tools.ts` 的 `executeToolWithGate`；接入 `plugin-bridge-builder.ts`；扩展 `assistant-tools.test.ts` | `assistant-tools.test.ts`（2/2）+ `boundary:check` + `structure:check` 全部通过；验证无订阅者直通、显式 `{ deny }` 0 次执行并回传原因、订阅者无法绕过用户 `proposal` 确认、卸载模块后自动恢复正常执行 | W35-12 |
| 2026-12-16 | W35-12～14 | 已完成 | HEAD `f3f9548` + 工作区改动：新增 `distro-overlay.ts`（`DistroOverlay` + `composeDistro`，逐字段来源追踪、分层操作与白名单校验）、`distro-describe.ts`（只读脱敏 `describeWorkbenchDistro` + 恢复指引）、`scripts/distro/dump-distro.mjs`（`npm run distro:dump`）；将 `tanoWorkbenchDistroManifest` 与 `tanoMinimalDistroManifest` 迁移为以 `tano.base-workbench` 为根的产品覆盖层并导出；新增 `distro-overlay.test.ts` | `distro-baseline.test.ts`（与 W35-01 冻结基线完全等价）+ `distro-overlay.test.ts`（4/4）+ `distro-manifest.test.ts`（3/3）+ `npm run distro:dump -- --distro minimal` + `distro:digests:check` + `boundary:check` + `structure:check` 全部通过 | W35-15 |
| 2026-12-16 | W35-15 | 已完成 | HEAD `f3f9548` + W3.5 候选修订（修复 `tano-workbench-module.ts` `deps.pinia` 绑定、`modules.ts` 直接导入 `assistant-tools` 消除循环引用、5 处 `vue-tsc` 测试类型注解） | 全部 32 份 D9/D10/D11 Vitest 测试文件（165/165 用例）全通过；Playwright 真实 Chromium 浏览器验收 8/8 通过（`kernel-browser.spec.mjs` 7/7 + `kernel-conformance-browser.spec.mjs` 1/1，含新增 `capability-event-bail` 场景）；覆盖工作区停用/取消否决/冲突否决/保存重启、热替换成功与失败隔离、ABI 1 旧包与 Plugin V2 兼容、自举契约 1 与 `agent.suite` 轮次切换、同页/`minimal`/`base` 多发行版与未批准代码不运行 | W35-16 |
| 2026-12-16 | W35-16 | 已完成 | 更新 `packages/kernel/ABI.md`（D9/D10 增补、可选句柄按需获取、等待与重试、拦截审批、旧执行器降级、`order` W6 移除说明）、`packages/kernel/api/public.api.txt`、`docs/architecture/cold-start-budget.md`、`docs/architecture/workbench-platform.md` 与 `AGENTS.md`（发版更新日志留待独立发版按 `docs/release/release-automation.md` 记录至 `Tano-cloud`） | `npm run typecheck`（`@tano/client` + `@tano/mcp` + 17 插件 + `build-factory.mjs --check`）、`distro:digests:check`、`boundary:check`（W1 棘轮保持 17 文件 / 43 边无回退）、`structure:check`（265 目录）、`docs:check`（137 份文档）全通过；冷启动同机 11 轮连续基准：基线 `f3f9548` 编辑器就绪中位数 833 ms（工作区 809 ms），W3.5 候选 817 ms（工作区 793 ms），相对变化 **−1.92%**（满足 ≤ +3% 门禁，桌面数据单列未替测）。W4 交接范围：将 `packages/workbench` 物理拆分为 L1 底座包、L2 领域模块包（`tano.workspace`、`tano.objects`、`tano.editor.markdown`、`tano.assistant` 等）并收紧导出路径与 `tano-native` / `tano-host` 边界 | W4 物理拆包 |
| 2026-12-16 | W35-17 | 已完成 | `b73eb8f` 上的本地改动，含并行开发的 W6 接口 | `modules.test.ts`、`swap.test.ts` 和同页清单测试覆盖保存失败、取消、后续否决和无依赖方的替换。否决后原文件处理器与旧作用域仍在 | W35-18 |
| 2026-12-16 | W35-18 | 已完成 | 同上 | `topological-boot.test.ts` 和 `factory-modules-browser.spec.mjs` 覆盖等待中停用、提供者回归、手动恢复 | W35-19 |
| 2026-12-16 | W35-19 | 已完成 | 同上 | `distro-manifest.test.ts` 使用出厂模块和 DemoAdapter 连续两轮检查保存、等待、延迟入口、无关模块与恢复。浏览器实测功能模块开关 | W35-20 |
| 2026-12-16 | W35-20 | 已完成 | 同上 | `distro-overlay.test.ts` 比较 CLI 与实际合成结果。通过声明能力的消费方验证用户层来源、等待原因与恢复。定向 Vitest 36 文件 246 项、Playwright 9 项及客户端类型检查通过。本轮未重测生产冷启动与桌面端 | 本地收尾完成 |
