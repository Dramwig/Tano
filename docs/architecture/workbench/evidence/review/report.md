# ADR 0005 第 348–354 轮复验

2026-12-21，Windows x64，Node 24.12.0，开发工作树基于 `9eff787f1ba100160bee59317b32921e0fe3fb61`。历史版本和当前复验分开记录。[逐项判定](../../acceptance.md)涵盖全部阶段。未发布、未重置开发账本、未写用户工作区或真实邮件。测试凭据来自被 Git 忽略的本机开发配置，未放入证据。

## 真实连接

|范围|调用与结果|计量|
|---|---|---|
|G1 顺序|[首次](dual348.txt)使用两个独立客户端和两条 HTTPS 连接。STEP 的 step-5 返回指定文本。撤销首个客户端和首条连接后改走 DIAKTOROS 的 gpt-6.1-sol，核对别名与返回值，关闭后可重新绑定端口|2 次，输入 32、输出 22|
|G1 加权|同一 DIAKTOROS 账号下 gpt-6-sol、gpt-6.1-sol 同一优先级，权重 2 和 1，无会话头，一轮分配 A、B、A。没有把两个服务商标为同池|3 次，输入 39、输出 15|
|C6 兼容性|[逐请求摘要](replace348.jsonl)同一五模块种子，独立根视图，不带套件管理。先 deepseek-flash，后 gpt-6.1-sol。两次均读取文件、编辑工作副本、暂存、请求安装、拒绝、恢复、撤权|12 次，输入 65473、输出 1808。首次安装请求即拒绝，未改出厂摘要|
|G2 API Key 首次|[首次 SDK 运行](sdk.txt)中，Responses 普通请求成功，流式请求在本机因超额被冻结。Messages 两种模式均通过|3 次到达上游，4213 Token。另一次 429 未转发|
|G2 API Key 复验|[真实 SDK 复跑](sdk2.txt)使用 DIAKTOROS 的 gpt-6.1-sol 和 claude-sonnet-5。两种协议各一次普通请求、一次流式请求。另有 [SDK 回环](sdk-loop.txt)|4 次，8378 Token，未报告用量的次数为 0|

24 次真实调用共 79980 Token。网关固定输入只要求返回 BLUE。C6 只使用空档案和公开出厂源码。真实响应不存正文。用户允许使用配置中的 API 且未限制用量，未将历史预留或历史失败计为零。这里没有服务商逐笔账单，不能将 Token 或余额变化当作实际费用。未使用公网明文 HTTP 连接。订阅 OAuth 按用户指示暂缓。

网关通过真实 Rust 监听器、路由、预算、协议和 TLS 传输。仅测试构建将系统凭据来源替换为本机开发文件，按协议、地址及模型匹配密钥。SDK 子进程只得到临时客户端令牌。两个服务商的切换由撤权触发，额度耗尽与恢复使用受控用例。未证明真实服务商额度自动恢复。C6 使用 Chromium 156.0.8078.4，页面离线，受信 Node 桥接真实请求。测试页面替代产品根视图，未热切换正在运行的桌面窗口。

## 路由配置

在开发版模型网关的“配置连接与路由”中，若连接会在客户端请求之外增加输入，可为该别名指定每次额外预留。示例仅展示一条路由，目标 a 需已有独立授权。

```json
{
  "alias": "coding",
  "strategy": "ordered",
  "extraInputTokens": 4608,
  "allowPaid": true,
  "allowCrossProvider": false,
  "targets": [{ "id": "a", "priority": 0, "weight": 1 }]
}
```

默认额外预留 0。该值只增加本地预算占用，不能改变请求体、输出上限或服务商费用。额外预留按别名作用于每次尝试，同时约束上下文、客户端和连接预算。实报超出预留仍会冻结，不能自动放宽限制。4608 仅取自本次受测路由的复验配置，不是通用建议。服务商报告的总量不能解释额外输入的具体来源。

## 可复验性和审计范围

下列离线核账不读取开发密钥。真实调用入口分别为 `node scripts/bench/local-dev/replace-model.mjs --reject-only` 和 Windows 原生测试 `model_gateway::process_tests::dual`。后者在设置 `TANO_GATEWAY_LIVE=dual-public` 后显式使用 `--ignored --nocapture --test-threads=1`。只传递 STEP_BASE_URL 和 DIAKTOROS_BASE_URL 两个公开地址。其他配置由 Rust 测试按需读取。实际 SDK 为隔离安装的 OpenAI Node 7.77.0 和 Anthropic 1.22.0。重跑真实入口会产生新调用。

```powershell
node scripts/bench/local-dev/audit.mjs
node scripts/bench/local-dev/acceptance.mjs
node scripts/bench/seed/trial/public.mjs
node scripts/bench/seed/compatibility.mjs
node scripts/bench/composition/withdraw-navigation.mjs --matrix
node scripts/smoke/seed.mjs --regression-conflict
```

- [独立检查程序](../../../../../scripts/bench/local-dev/audit.mjs)仅用 Node 标准库读取已脱敏记录，不导入生成器、宿主、评分器和账本代码。[核对结果](audit350.json)覆盖三代源码、父子关系、17 次交接响应与 12 次换源响应、看板四进程重启、日报、拒绝、邮件包摘要、正文比对记录、撤销和回滚记录。它只能证明文件间一致性，不能认证原始审批主体或上游票据。本轮没有新增独立人员签字。历史独审的时点和范围见[种子审计](../seed/final-audit.md)、[组合审计](../native/composition-audit.md)和[网关审计](../native/gateway-audit.md)。
- [宿主恢复](../seed/agent/chain/verification.json)使用三代真实导出包，每代 5/5。用临时校验值绑定导出的审批投影，模拟首次 RPC 失败，由实际宿主自动恢复，重新打开后不继承模型授权。另行测试损坏启动和内核通知。[公开派发](public348.jsonl)只用公开计数器，三代各四种结果和取消均符合预期。
- [浏览器撤回](matrix349.jsonl)复核 15 组、104 条登记和 121 个旧动作引用。另跑 `--decline`、`--retire-plans`。种子冒烟分别使用 `--approval-boundary`、`--data-conflict`、`--regression-conflict`、`--changed-at-denial`、`--cancel-scope` 和 `--agent`。历史依据被编辑的场景初次失败，修正过时预期后连续两次重开保持隔离。没有更改审批或故障保护来让用例通过。
- [本机模板](../../../../../scripts/bench/local-dev/acceptance.example.env)复制到同目录 `.env.acceptance.local`。[预检](../../../../../scripts/bench/local-dev/acceptance.mjs)只检查外部登记与本机路径，返回 2 表示材料未齐，1 表示检查失败，0 只代表离线一致。它不登录、不派发、不执行外部入口。当前缺不可变模型证明、计费证据和独立评估材料，不能将真实兼容性回执登记为正式对照。

## 回归与复核

|命令或范围|结果和边界|
|---|---|
|`npm run check`|第 350 轮 628 文件，4846 通过、1 跳过，生产构建及后续检查通过。L2 为 0 文件、0 边、0 域对。此后改动为 Rust 列表过滤、离线预检可选参考网址、浏览器验证脚本与记录，各项另验|
|`npm run test:native`|第 351 轮 326 通过、13 忽略。按各顶层结果累加，去掉重复的子进程验证行|
|tano-native release 扩展库|开启 tauri/custom-protocol、model-gateway、execution、readonly-transport，两个测试线程，373 通过、18 忽略。与仓库原生回归有重叠|
|原生网关专项|47 通过、6 忽略。新增用例先重现模型目录在客户端余额不足时仍列出别名，修正后上游可用但客户端不够支付最小预留时不再展示，请求被本机拒绝|
|研究与预检|7 文件 105 项通过。仅测试实现和输入校验，正式研究未启动|
|浏览器实际编辑|[31 个检查点](retention353.jsonl)覆盖 15 次停用、15 次恢复和重开。写入随机 Markdown 与个人计划，比较整个演示工作区和计划存储解析结果，恢复时重新读取编辑器及同 ID 计划。首轮存储发生变化，第二轮定位到演示助手异步创建的人员对象。等该初始化完成后再取基线，保留全部对象并逐项比对|
|其他检查|三份 manifest 的 cargo fmt 已执行。i18n 检查通过，4113 个字面量键，624 个可能未使用键，未据此删除翻译|

第 354 轮再执行 `node scripts/bench/composition/withdraw-navigation.mjs --matrix --preserve --intervals --ticks`。[计时记录](timers354.jsonl)覆盖计划、模型、Agent harness 的停用前、停用后和恢复后共九个窗口。分别等待最慢定时器间隔再加一秒，计划每次约 61 秒，后两者各约 3 秒。31 个数据保持检查点重复通过。[独立验证](audit354.json)按旧句柄比对触发次数，确认新句柄执行。浏览器演示中计时器受控，无真实邮箱、远程服务器或外部网络流量。

[回归摘要](regression354.json)记录本轮关键文件和本机日志的 SHA-256。原始日志仅保留在 `artifacts/adr5-r348/`，未把完整测试输出、地址或本机环境文件纳入源码证据。

当前结果不能代替物理断电、所有原生后台任务的外部副作用对账，或用户本人逐次批准新权限的证据。历史误批后的隔离处置仍有效。没有依据推进到正式研究或晋升版本。

## 第 355–362 轮补充

[A3 旧版升级与断电](power/README.md)实测 208 次 QEMU 断电，含 32 次重复验证。对真实旧版升级产生的 12 组档案执行其中 144 次。全部达到完整提交或原状态重试的预期。[A4 停用与进程重启](sessions/README.md)以新演示会话和独立临时配置重复两次，每次核对 32 处数据、拒绝 121 个旧引用。首次审计发现标题计数差异，已保留诊断记录并验证修正后的录入步骤。第 362 轮另跑 17 文件、129 项通过。上表全量构建和原生回归的时点保持不变。详见[执行记录](../../execution.md)。

第 363 轮补充[升级后的取消和回滚](power/README.md)。A3 在记录的分段样本范围通过。两次拒绝后保留旧指针，12 次取消保持全部档案键值不变，随后均可正常切回。完整限制见[分项表](../../acceptance.md)。

## 第 364–380 轮补充

[停用与恢复](lifecycle/README.md)按命令、数据、音频、动作和工具拆分证据。新发现的三项问题为计划配置写入失败、助手语音释放竞争、旧工具回调可调用。最后一次桌面实测使用新构建，第 380 轮又在工具修复后重跑浏览器动作矩阵。独立核账只依赖回执。进程退出后另由 Python 直接读盘。两者均未验证真人审批。正式留出未开始。

## 第 381–384 轮 · 本机交错实验

用户放宽实验条件后，另行登记[同一 API 的两批对照](../seed/interleaved/README.md)。180 次运行、540 次真实响应，全部保留。评估者复核 60 组题目承诺和全部评分记录，独立 Python 程序复算事件与六项配对统计。[审计与回归记录](../seed/interleaved/verification.json)包括核对范围和限制。三代通过率 55%、70%、60%。两批主比较都未达标。原方案预检结果只适用于原准入要求。
