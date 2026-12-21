# C8 · 沙箱业务提供方

## 邮箱

- `tano.mail-rules` 为 factory / sandboxed，提供 `mail.rule`，无依赖。桌面个人事务套件勾选，旧用户首次迁移跟随邮箱。生产代码在 `mail/distro/contribution.ts` 绑定当前 Pinia 的可选能力，在 `MailWorkspaceView.vue` 挂载、聚焦筛选区及打开回复或转发编辑器时读取。Agent 可编辑 Worker，重新暂存安装后下一次读取生效。无规则时提示并保留原筛选和模板。
- 威胁包括窃取邮件、凭据重定向、隐匿筛选项、在草稿中插入跟踪链接、阻塞回复。Worker 只收到空参 `describe()`。受信端限制筛选项和转发头为完整排列、前缀为固定枚举、引用为 1–40 行，500 ms 超时降级。发送、目标、TLS、OAuth、收件人和实际邮件内容始终留在受信侧。八个预设来自编译进原生模块的 `mail/presets.json`，OAuth 是否已配置由原生端填充。拒绝从工作区加载替代服务器。此步骤未授予原语或扩大网络权限。
- `node scripts/bench/sandbox-providers.mjs` 在 Chromium 156.0.8078.4 加载实际内核、Worker 和生产读取函数，独立的测试宿主只声明可选依赖。检查无提供方、出厂提供方、卸载、改包重载（40 → 7 行、星标排在未读前）、恶意 URL 前缀、无响应。全部通过。这是提供方边界实测，未登录真实邮箱，未操作桌面收发。
- `npm run typecheck -w @tano/client`、`npm run boundary:check`（L2 为 0）、`npm run structure:check` 通过。邮箱与套件定向 Vitest 5 文件 22 项通过。修复 `mail` 单开需引用 `storage::temporary` 的编译问题，提取共用临时文件函数并保留存储导出。Windows `cargo test --release --lib --locked --no-default-features --features tauri/custom-protocol,mail --manifest-path crates/tano-native/Cargo.toml mail::` 13 项通过，含预设、授权撤销和本地缓存验证。

## 计划同步

桌面端提供八个独立的 factory / sandboxed Worker，出厂关闭，不随套件隐式启动。用户在模块列表选择，是否挂载由档案决定。现有连接及远端授权独立，启用这些模块不会发起或批准一次额外同步。内核单一提供方约束使每个扩展点命名为 `plans.provider.<协议>`，例如 `plans.provider.google`。每个 Worker 的 requires 都为空。无提供方的已授权连接保留旧版受信适配。

| 模块后缀 | 读取 | 写入 |
| --- | --- | --- |
| google | 日历分页与本地名称优先级 | 有 ETag 才 PATCH，创建带固定 id，关闭通知 |
| google-tasks | 清单和任务均分页，页标记编码 | 读回比较版本，PATCH 带 If-Match，创建不自动重放 |
| outlook | calendarView 分页 | PATCH 要求 If-Match，创建带 transactionId |
| microsoft | Microsoft To Do 分页 | 读回比较版本，PATCH 仅发送差异 |
| caldav | 可要求显式写权限，含 iCloud、飞书 | 修改带 If-Match，新增带 If-None-Match，PUT 后重读 |
| ics | 严格模式拒绝部分解析 | ICS 和 WebCal 无写入 |
| todoist | 活跃任务分页，消失项独立查证 | 读回比较，更新、清日期、关闭与重开分开，创建带请求 ID |
| ticktick | 滴答和 TickTick 拒绝不完整响应 | 读回比较，修改和完成分开，不自动重放创建 |

**受信端保留的职责**　`plans/sync/store.ts` 每次列出清单和同步时解析提供方。Worker 空参 `describe()` 返回读取策略，`mutations()` 返回请求方法、路径模板、可变字段和前置条件。仅受信端持有账号、URL、日历原文、令牌、外部请求、字段值、冲突与幂等收据。服务商可以移除操作或收紧允许修改的字段。可信边界在 `adapters/mutations.ts` 验证每个操作均为相应服务商允许的子集，拒绝改写主机、跨协议切换、修改收件人或删除版本保护。拒绝按整次请求处理，不截断字段后继续。沙箱没有凭据、网络原语和任意 RPC。Worker 的过期句柄、超时、无效响应、执行期间替换均不得触发写入。未提供服务端原子版本锁的接口仍受服务商自身并发模型限制。

**替换实测**　`node scripts/bench/sandbox-providers.mjs` 使用 Chromium 和实际内核，逐个加载和卸载八个出厂包，读取生产消费策略，验证超额分页降级。以真实 HTTP 回环接收器和生产写入绑定器测试 Google Calendar，只有一个合法请求抵达，路径 `/calendars/private%2Flist/events/event?sendUpdates=none`、方法 PATCH、If-Match 为 v1。缺少版本、新增授权外字段及旧句柄均拒绝。四次重载分别限制字段、改变通知范围、替换成 DELETE、削弱版本保护，均未增加请求。测试不会访问第三方服务。这里的替换是内核卸载后加载不同 Worker，未计作真实 Agent 自改进。已迁移协议策略和写入请求声明，原生服务商协议细节、OAuth 和业务字段解析仍受信，不能据此宣称已移除通用网络与凭据原语缺口。

## 模型目录与额度

`tano.models-provider` 是可单选的桌面 factory / sandboxed 模块，提供 `models.provider`，无依赖。受信 `tano.models-extensions` 在已授权目录和额度查询前通过零参数调用取回声明。只允许既有请求代理与同源认证目标，Worker 不得直接请求、不接触任何响应或登录信息。目录只允许从 models 数组读取 model、id、name，不能用备用格式掩盖错误的标准 data 响应。额度映射语言仅允许每种模式对应的数值和订阅窗口槽位，不能注入路径、URL、标题或临时密钥。自定义映射归用户单独配置。无扩展时使用原目录格式和额度规则。额度只用于展示，不构成订阅代理、转发、扣费或提高网关预算的授权。

- Chromium 实际加载和重新加载 Worker，目录从 model/id/name 改为 name，OpenRouter 从 keyLimit/credits 改为 credits，下一次读取即生效。恶意 secret 字段被拒绝，卸载后不再返回扩展参数。
- Windows `cargo test --release --lib --locked --no-default-features --features tauri/custom-protocol,assistant --manifest-path crates/tano-native/Cargo.toml assistant::tests::` 20 项通过，2 个需要真实上游的测试按原设计跳过。`assistant::quota::` 同配置另测 3 项通过，含新响应格式、越界字段、非法数字、拒绝响应、订阅窗口、用户自定义映射。
- 最新 Vitest 定向运行覆盖计划同步、邮箱、模型网关、助手传输与发行版 W35 和套件，16 文件 80 项通过。各提供方没有独立界面或 AUTP 动作。已有受信消费界面显示结果和拒绝原因，agent.suite 可编辑 Worker，按正常审批、暂存、安装、回滚路径替换。

## 最终读取路径复验

所有生产读取均采用 Worker 声明的清单、列表或单项请求模板，服务商不在场时仅使用受信端的原协议。受信端校验 GET、PROPFIND 和 REPORT 的固定路径与方法，替换时重新解析，用户标识、路径和查询参数仅在宿主绑定；分页链接由原生同源策略继续校验。实际 Chromium 逐一检查八个读取模板，拒绝更换目标及卸载后重用。更新后重跑 16 文件 80 项 Vitest 和客户端类型检查通过。模型与计划 Worker 仅桌面单选，`tano.mail-rules` 归属个人事务。仍需限定目标的 HTTP、凭据注入、受控后台任务和协议解析原语才能迁出宿主剩余读写代码。
