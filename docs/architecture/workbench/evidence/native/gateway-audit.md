# ADR 0005 网关独立复核

## 第 128、132 轮 · 真实流式续轮及中断

第 128 轮规范化官方地址带 `/v1` 时仍按 DeepSeek 执行。Node 随机挑战两次 HTTP 200，400 Token，完整流式验证通过。第 132 轮 Windows release 网关测试 34 通过、3 默认忽略。在相同显式测试参数上设置 TANO_GATEWAY_STREAM=yes 和 TANO_GATEWAY_CANCEL=yes，仍只允许最多两次，到达中间帧时销毁客户端响应。网关检测到下游断连，停止本地转发。该信号可能来自读取断开或写入失败。测试监听器在收到断开证据后才关闭。两次请求均 HTTP 200，没有第三次尝试。未收到第二个用量回执，不能由下游断开推断服务商停止计算或不计费。

```text
GATEWAY_UPSTREAM attempt=1 http=200
GATEWAY_METER input=Some(278) output=Some(17) cached=Some(128) reasoning=None
GATEWAY_UPSTREAM attempt=2 http=200
GATEWAY_CANCEL client=true disconnected=true attempted=Some(2) usage_total_and_unknown=Some((295, 1))
```

环境为 Windows 11 x64，当前源码差异摘要 `b46d1e3e02d57acdc6f54f03fd287ce6966b60cc20a292cfcc3315dfd2aa132c`。已验证第一帧后取消，此例不能计作完整工具回答。第一条回执 295 Token。第二条保留一笔未知，按 1M 上下文与 512 输出限额、峰值每百万输入 2 元、输出 8 元估算，单独预留 2.11 元，包含按 1048576 输入计算的余量。无双上游共同调度结论。

## 第 125 轮 · 第二个真实上游 DeepSeek

Windows 11 x64，HEAD `33b3a1dc029038f4b07ee058325d468d59f5cde6` 加未提交改动。最后一次测试二进制 SHA256 `e3996456762318fd032f50f9c80e1028ae4babeb6ed18af97975ddf1a338395a`。网关 server、process_tests、protocol、protocol_tests 四个 Rust 文件与 gateway-harness.mjs 的相对路径到文件 SHA256 映射，Python json.dumps 按键排序后 SHA256 为 `c3f2c2e01e28fd2ce2d02da890a7b307a7c6804f54681950591068fa9cce70f4`。

用户授权 DeepSeek 官方 `deepseek-flash`，本轮上限 10 元人民币。Windows 普通凭据仅供受信测试进程读取。模型列表和余额均 200。[官方价格表](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)列出 DeepSeek-V4.1-Flash-1214，未锁定可变别名。仅发公开工具提示与随机挑战，不发送工作区或邮件。每次运行最多两次，单次请求体上限 8192 字节，输出上限 512 Token，无自动重试。

|轮次|HTTP|总 Token|结果|
|---|---|---:|---|
|首次|200|295|外部客户端未完成续轮，第二次未到达上游。未保存原始回复，无法断定具体字段|
|标准字段重构工具调用|200、200|396|随机挑战通过，测试传输层关闭思考模式|
|客户端显式关闭思考模式|200、200|400|正式 Chat 校验只放行明确禁用值，原样转发，挑战通过|
|第二次响应流式|200、200|398|检查 SSE、模型别名、stop、用量、结束标记及拼接后的完整随机值，均通过|

共 7 次推理 1489 Token。按全量计最高输出价 8 元每百万 Token 得到保守估算 0.011912 元。余额接口从 21.00 到 20.99 元，账户差额不能代替逐请求账单。未使用停用渠道。Sub2API 模型列表两次 503，用量查询先超时后 200，未获费率。未向其发送付费请求。

沿用本文的 release 命令，网关测试 34 通过、3 忽略。显式运行 `model_gateway::process_tests::live_node_client -- --ignored --exact --nocapture`，环境变量 TANO_GATEWAY_LIVE 和 TANO_DEEPSEEK_PROBE 均为 two-public-requests，TANO_SEED_BASE 为 https://api.deepseek.com，TANO_SEED_MODEL 为 deepseek-flash，流式另设 TANO_GATEWAY_STREAM=yes。独立 Node 进程只获本机临时令牌。测试专用凭据路径未验证正式桌面绑定。两家真实上游已分别成功，尚未在同一池完成联合切换、加权与取消验收。

## 第 124 轮 · 账号范围

用户提供 Codex 20× 作为测试候选，未证明当前 CLI 对应此账号。[OpenAI 登录说明](https://developers.openai.com/siwc/quickstart)列出符合条件的 Plus 和 Pro 账号。应用需取得独立授权，按[推理契约](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)使用公开 Responses 接口，核对可用模型并等到完成事件。未验证跨客户端转发及多账号调度。没有 Gemini API Key，G1 仍缺第二条独立的 API Key 连接。

## 第 123 轮 · 订阅资格复核

本机 `codex login status` 显示 ChatGPT 登录。未读取 CLI 登录文件，未调用付费推理。[OpenAI 开源应用授权](https://developers.openai.com/siwc/token-sharing-open-source)提供独立注册和 Responses 推理授权。尚未核实向其他客户端提供通用代理的许可，未计入 G2。

[Google Antigravity FAQ](https://antigravity.google/docs/faq/)明确限制第三方使用该运行时的凭据及将其用作原始模型代理。独立的 Gemini API Key 可作为 G1 候选，用户确认没有该密钥。两项订阅均未计作第二个 API Key 上游。

2026-12-18 06:15，Windows x86_64。基线为 `ae15595` 加未提交工作区。审计者负责过 D6 通用绑定、种子与文档连接分离、活体桥生命周期，故这些部分仅作交叉检查。此次未参与编写或修改被审的模型网关引擎、管理界面、路由、外部探针及样例客户端。按 [ADR 0005 D14、G0–G3、A5/A6](../../composable-product.md) 核对 [原实施记录](../g0.md)、[桌面单选](../c6-composition.md)、[活体桥记录](c4-native.md) 和源码。下文原生文件名相对 `crates/tano-native/src/model_gateway/`。审计时 SHA-256 前 12 位为 server.rs 3466C7244295、routing.rs 47091D4C0DDD、management.rs 68E78CAB9A4D、protocol.rs FAE381AE7DB4、process_tests.rs 9A3DF02A4B2E。后续修改需重验。

## 独立复验

- 将 CARGO_TARGET_DIR 设为 apps/client/src-tauri/target，执行 `cargo test --release --lib --no-default-features --locked --features tauri/custom-protocol,model-gateway --manifest-path crates/tano-native/Cargo.toml model_gateway`，12 通过、0 失败、2 跳过。跳过 authorized_usage_probe 及 live_node_client。测试使用真实本机 TCP、子进程和合成上游。没有读取账户、凭据或请求真实推理。
- `npm test -- packages/distro-docs/src/model-gateway packages/distro-docs/src/assistant/agents/live-bridge.test.ts` 两文件 5 项通过。只覆盖模块契约及活体桥分派。未对当前产品进行真实用户操作。

## 验收判定

| 条目 | 可复核证据 | 缺口及判定 |
| --- | --- | --- |
| G0 | C6 记录的 WebView2 网关单选只有种子、插件、更新及网关两模块，出现真实面板。原实施记录固定 CLIProxyAPI 8.1.31、SHA-256、许可证、无签名、明文配置和错误日志正文，决定拒绝集成。原生协议拆包、终帧与别名定向测试通过 | 未独立下载引擎、复验其日志，未核验传递依赖声明。可支持拒绝引擎和有限协议结论。无文件首页与合成上游分别有证据，缺同一完整产品运行链 |
| G1 | 本机测试覆盖鉴权、密钥撤销、冲突、工具续轮、流中断、取消及进程隔离。Node 客户端使用随机挑战。原实施记录仅一次真实 POST 429，预留 1458，未获实耗。其后一次只读账户汇总查询 200，不可归因到该次推理 | 未通过。测试探针截断为单连接，未走生产密钥查找。缺两个获准代理的真实上游、独立客户端完整工具续轮和可归因用量 |
| G2 | 仅 Chat、Responses、Messages 同协议请求子集。顶层拒绝 previous_response_id、store=true、部分托管工具。拆帧测试通过 | 未通过。没有 OAuth 登录、订阅代理许可、刷新、撤销、恢复、多账号切换、真实目标客户端矩阵。GET /v1/models 返回客户端白名单，管理状态的 protocols 来自配置，不能证明兼容 |
| G3 | 条件恢复、冲突保留、临时目录无密钥、强杀子进程后同端口重绑通过。原生使用线程，未集成外部引擎 | 部分。缺真实托盘常驻、崩溃后产品恢复、切换后客户端复连、失败用量完整性和无孤儿进程的产品级证据 |
| A5 | 活体桥单测涵盖工作区、只读权限、提案、工具执行前检查。既有原生烟测验证未授权和工作区不符拒绝及端口回收。两个网关分别拥有不同的原生组、鉴权与监听 | 未通过。缺真实 Gateway v1 读取、提案、基准哈希条件写入全链，缺单选模型网关推理后增删写作并复用原端口和密钥的连续实验 |
| A6 | exhaustion_and_recovery 验证 A 120 秒、B 30 秒恢复以及全池不可用。weighted_and_sticky 验证等健康无粘性 abaabaaba，客户端分离。wire_tests 验证耗尽切换、工具续轮、中断和取消。其他单测覆盖撤销、付费关闭与本地限制 | 局部通过。需补下列会话、用量、协议与授权边界的端到端负例。不能仅据模拟上游断言实际零费用 |

## D14 分项审计与修复建议

1. **连接与凭据**。生产路径 management.rs 的 SERVICE 独立于种子，routing.rs 的 account 组合连接 id 和协议、规范端点、模型哈希。配置前由原生对话框确认，密钥单独传入系统库。Management.vue 持久化通过校验的配置模板。客户端随机令牌在 Access 中仅留 SHA-256。高优先级缺口在显式测试分支，process_tests.rs 的两个探针及 server.rs 的 live 分支单独从启动环境读取凭据目标、地址与模型，未核验目标与已批端点的绑定。用量探针将路径改为站点根下 /v1/usage。无法用这些结果证明生产授权，不推断发生过错发。复测前应固定获批的凭据引用、规范端点、用途、模型、预算与截止时间，并对不匹配执行零出站验证。另一个风险是 configure 逐项写入后才确认其余密钥可用，后项失败会留下已改凭据和已停止的旧服务。应测试部分失败与回滚。
2. **单端口与出站**。server.rs 绑定 127.0.0.1，16 并发、180 秒。http.rs 要求准确 Host，拒绝 Origin、重复头和转发编码，重新构造上游请求。models/mod.rs 的 send_bound 使用 HTTPS，网关路径关闭系统代理、重定向和库重试。Access 将客户端和请求两层本地限制取并集，路由只认回环字面量。GatewayConfig 拒绝上游同监听端口。种子直连另有配置，未发现对当前网关地址的显式交叉核验，只有 HTTPS 与明文监听不匹配。未验证真实出站流量、日志和端口复用。签发或撤销任意客户端都会触发 Listener 全局 invalidate，导致其他客户端的在途请求中止。应验证不同客户端撤销互不干扰。
3. **路由授权与计量**。routing.rs 按协议、工具、上下文、预算、健康、付费、服务商及池筛选。付费和跨服务商默认拒绝，跨服务商还需较低优先级。provider、pool、paid 均为用户声明，没有来自连接器的代理许可或额度池证明。配置确认不能作为订阅许可。上游总余额未知时可用的是用户批准的本次预留额度。protocol.rs:131 使用输入字节、输出上限和固定余量估算。server.rs:395–400 仅写回正常完成响应的 usage，错误、取消、超时、流中断和断连会保留 calls 与 reserved，却未记入 unreported。真实 429 回执的 usage 为 None 印证该路径。建议每次尝试先登记待核实，终态更新为已报告、明确拒绝或未知且不可重复入账。超出预留的上报需保守停用并提示核对。不得用预留替代费用或以账户总额推断实耗。
4. **会话与重试**。单层重试上限一次。401 撤销，明确耗尽无恢复时间时暂停，429 解析 Retry-After。已输出、工具已执行或不明失败不重放。风险在 server.rs:281、323 固定 portable=true，而 protocol.rs 主要限制顶层字段，tool_choice、嵌套消息及工具字段没有完整白名单。工具结果仅阻止当前请求的第二次尝试，若旧目标在续轮开始前不可用，首选仍可能切到其他目标。需明确哪些历史可跨连接转发，对服务端状态、未知扩展和不可迁移续轮保守拒绝，测试旧目标失效时其他上游收到零次请求。另需覆盖 429 错误体读取失败时仍尊重已收到的暂停头。
5. **引擎及能力边界**。拒绝外部引擎的理由与实测限制一致。packages/distro-docs/src/model-gateway/index.ts 把 complete 限定为受信出厂 harness，面板仅能调用 status。当前检索 models.gateway 只见提供者与面板管理依赖，未见内置 harness 的消费选择、失效提示与禁止静默直连的实际链路。管理 status 还向面板返回客户端 id、剩余额度、端口和连接 id，需核验替换面板及 AUTP 的字段最小化。未验候选改写、规则模拟与回滚。
6. **客户端配置**。受信 UI 复制需用户事件，client_config.rs 限应用数据下示例客户端，预览、备份、校验和竞争保护有测试。scripts/bench/gateway-harness.mjs 只用本机地址和本地密钥。配置改写和恢复记录为两步，若替换后写恢复记录失败，原始备份仍在但自动恢复可能不可用。需故障注入与用户恢复指引。没有验证第三方 CLI 配置，不能对外宣称兼容。

结论为保留 G1、G2、G3、A5 和完整 A6 的未通过状态。真实上游、OAuth、托盘、网关组合连续性与费用界限须分别取得证据。此报告未修改被审代码。

## 2026-12-18 11:20 单上游工具续轮复验（执行者追加）

Windows 真实 Sub2API，已绑定 OpenAI 兼容连接 gpt-6.1-sol。测试专用监听器使用模型连接的规范端点与模型绑定查询系统凭据，随机客户端令牌，经独立 Node 进程发送公开请求。客户端收到一次 get_challenge 调用后生成随机 UUID，第二次响应必须精确等于该值。未保存 UUID、密钥和原始模型内容。未用第二上游，不证明桌面正式配置和多连接切换。先前 429 与 403 结论保留。

命令 `cargo test --release --locked --features tauri/custom-protocol,model-gateway,execution --manifest-path crates/tano-native/Cargo.toml --lib model_gateway::process_tests::live_node_client -- --exact --ignored --nocapture`，显式授权模式 two-public-requests。

```text
GATEWAY_UPSTREAM attempt=1 http=200
GATEWAY_METER input=Some(55) output=Some(15) cached=None reasoning=None
GATEWAY_UPSTREAM attempt=2 http=200
GATEWAY_METER input=Some(74) output=Some(28) cached=None reasoning=None
GATEWAY_RECEIPT verified=true attempted=Some(2) reserved=Some(2961) usage_total_and_unknown=Some((172, 0))
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 305 filtered out; finished in 6.12s
```

## 第 29–31 轮 · G3 客户端恢复复核

1. 重新检查工作树时，恢复头已经先于客户端安装写入，但恢复头发布到客户端安装之间存在中断窗口。现在单条记录保存预期摘要、原始摘要、上一条可用恢复关系、唯一保留件和暂存件名称。兼容旧双摘要记录。新记录长度不随变更历史增长。恢复仍需预览并确认，没有根据任意旧版本匹配自动覆盖用户文件。
2. 第 29 轮原生 304 通过。独审指出删除型中断与用户删除混淆、审批期间恢复依据失效、晚到大文件未回到原路径三项反例。持锁后再次读取恢复依据。若移走的文件与预期不符或读取失败，尝试无覆盖硬链接恢复原路径并提示保留件位置。第 30 轮原生 306 通过。独审复验确认原三项已修复，并提出 Windows 共享占用导致重命名失败时不能丢弃暂存凭证。补充占用拒绝和旧双摘要兼容测试。
3. 九个子进程中断场景逐一验证退出码 86。更新在发布恢复头、移走旧配置及安装完成三个阶段中断。恢复为无文件时，在发布后分别测试用户删除与保持不变，另在移走文件后及返回前中断。其余两项在移走原文件后中断，在恢复预览与提交之间改动保留件或删除暂存件。另有备份被编辑、外部删除或还原旧字节、2049 字节晚到编辑测试。未进行物理断电，未证明非协作写入的跨进程原子性。
4. 已实测测试副本的 WebView2 与原生差异确认，示例客户端配置生效、外部修改后拒绝恢复、恢复原字节均通过。没有改动用户的第三方客户端配置。受控测试不涉及真实模型。
5. 绑定 Sub2API 的只读计量探针 HTTP 200，存在当日和累计 cost、actual_cost 字段。响应未确认 currency 为 USD，没有 pricing 或 subscription。不能据此核算本实验费用。未输出余额、凭据或响应正文，未新增付费推理。

第 31 轮补丁在重命名失败时保留已同步的暂存件，使上一条可用恢复关系仍可验证。Windows 拒绝删除共享的文件占用和旧格式兼容均通过，原生全库 308 通过、13 忽略。第 32 轮同一独立桌面构建的 client、model、continuity 各自使用新建的测试数据，退出均为 0。[原生结果和桌面回执](regression/gateway32.json)同时保留第一次工具续轮定位失败。占用失败的暂存文件留在应用数据目录，不自动清扫。

## 第 136 轮 · 未终止流的客户端取消

独审指出第 132 轮只检查首帧和结束标记，不能排除同块内另有终止帧。复验要求所有已收到的数据行完整，每个数据帧均为同一别名的未结束增量，尚无错误、终止原因、用量或结束标记。客户端通过检查后主动断开。使用相同命令参数和本轮编译的 Windows 测试程序，重现以下结果。

```text
GATEWAY_UPSTREAM attempt=1 http=200
GATEWAY_METER input=Some(278) output=Some(17) cached=Some(128) reasoning=None
GATEWAY_UPSTREAM attempt=2 http=200
GATEWAY_CANCEL client=true disconnected=true attempted=Some(2) usage_total_and_unknown=Some((295, 1))
```

第二条仍记未知。两次取消合计预留 4.22 元，9,694 个已知 Token 按最高单价估算 0.077552 元。账户余额由 21.00 至 20.98 元，不能据此给单个请求分摊金额。Sub2API 再次查询模型列表为 503 upstream_error，用量查询 200 仍未提供费率。未尝试付费切换。

## 第 144 轮 · 单上游实测费用

[桌面组合续轮](a5.md)四次真实请求均有用量，共 711 输入、79 输出。每次发出前独占账本记录预留并同步到磁盘，收到并核对用量后才继续。测试前已有两笔未知费用合计预留 4.22 元，加 9694 个已知 Token。按此前保守口径每百万 Token 8 元计算，本次新增 0.00632 元，累计已知 10484 个 Token，含未知预留的估算上界 4.303872 元。逐次临时预留峰值 6.413096 元。上限 10 元，实际账单未核验。这是独立测试驱动的单次额度控制，不能外推到其他进程或生产计费。未测试两条真实连接的联合调度。

## 第 175–183 轮 · 关闭监听、流式请求与预算

本地 Windows 验收采用两层观测。原生测试通过 `GatewayState::close` 关闭实际 TCP 监听器，桌面测试通过 WebView2 释放当前测试模块的原生租约，核对回收、重新启用、面板数据和单个客户端撤销。上游为本机 HTTP 测试服务。桌面副本注入测试配置、随机本机令牌及启动动作，重启监听只用同一进程，没有测试产品配置授权或持久保存密钥。

### 复现

从仓库根目录构建独立副本。每次用新的 fixture.json，避免复用设备档案。最后一行的占位符使用上一行输出的文件路径。

```text
cargo test --release --locked --features tauri/custom-protocol,model-gateway --manifest-path crates/tano-native/Cargo.toml
node scripts/bench/composition-desktop-build.mjs --revision=surface119 --withdrawal --restore --gateway-loss
node scripts/bench/composition/build-resources.mjs --surface --expanded --running-gateway
node scripts/bench/composition/resources.mjs <fixture.json> --surface --expanded --restore --generations --gateway-loss --running-gateway
```

### 观测结果

- 第 175 轮两条在途请求均中断，临时端口可重绑，合计保留 3248 Token 预留。两笔计为用量未知。撤销其中一个客户端后，另一个仍可调用。第 176 轮观察到真实桌面模块撤退时两端 TCP 都断开。
- 第 177 轮旧流已经输出部分内容，随后只断开，未发出错误帧。第 178 轮新增普通请求的 HTTP 502 断言也先失败。修复后停止接收，优先取消请求，允许所有异步请求共享 500 ms 发出错误并收尾。该期限不包括调度延迟及线程汇合时间。第 179 轮观察到 interrupted 事件，无成功终帧。
- 第 180 轮先复现两项失败，数据行未等到空行即标记成功，完整事件到达后又等待 HTTP 断开。改为拼齐事件再下发，终帧写完即结算。覆盖 Chat、Responses、Messages 分块。模型列表写出前标记已开始响应，避免中途关闭时再次写响应头。
- 第 182 轮实测端口 50945，模块第 7 代至第 17 代。旧管理命令失效，新命令可打开面板。授权客户端仍能使用重启后的同一端口。显式撤销测试客户端后被拒绝，HTTP 401，没有第四个上游请求。没有对全进程做网络抓包。早期脚本将 externalCalls 写死为 0，汇总已移除该字段。

|第 182 轮操作|面板剩余 Token|上报累计 Token|未报告请求|
|---|---:|---:|---:|
|初始配置|50000|0|0|
|输出部分内容后撤权，再次启用|48367|0|1|
|普通请求成功|46733|5|1|
|完整结束事件先于 HTTP 断开|45100|13|1|

每次按请求体字节数、输出上限 1024、基础余量 512 和单条消息余量 16 预留。实际用量单列，不按上报值退回差额。这些数字只描述本地测试计数，不能推算付费服务账单。关闭监听不能证明真实供应商已经停止计费。没有验证正式启动审批、跨应用进程预算恢复、两个真实上游联合切换或 OAuth 代理。

[第 175–184 轮回执和日志摘要](gateway/shutdown184.json)。第 183 轮独审还指出，发送成功终帧到最后一个换行符之前，若在此时追加错误通知，通知前的空行会意外补齐终帧。现在进入终帧写入前即禁止追加错误。用容量比成功帧少一字节的双向流复现挂起并取消，剩余读取直接结束。慢读端可能只观察到断开，无法保证错误通知一定送达。该变化晚于第 182 轮桌面副本，另由原生全库和关键用例连续 10 轮验证。

## 第 201 轮 · 工具链实现失败

[失败计量](../seed/agent/live/attempt201.json)复用第 128 轮规划，扣除已有 552 输入和 124 输出后，新增 12,426 输入和 226 输出。已知共 23,136 Token。最后一个请求未知，沿用单笔 2.11 元预留，三笔共 6.33 元。按此前每百万 8 元的估算，累计含预留为 6.515088 元。余额查询返回 200、20.94 元，仅为账户快照。未将余额差额当作逐次账单，未释放预留。未重发。

## 第 208 轮 · 只读连接复核

12 月 19 日北京时间 22:13，使用开发环境已绑定的 Sub2API 密钥，经 TLS 请求 `/v1/models` 得到 HTTP 503，`/v1/usage` 得到 HTTP 200。响应顶层未找到 pricing、price、rates、rate_card、unit_price 字段。未对该连接发送推理请求，不能据此断定所有推理端点均不可用。G1 双真实上游切换与加权仍待验证。

## 第 211–212 轮 · 独立种子开发账本

2026-12-19 查阅 [DeepSeek 官方价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。当日 deepseek-flash 对应 DeepSeek-V4.1-Flash-1214，文档明确描述了别名升级，不能将该别名当作版本锁。上下文 1M，普通文本输入按缓存未命中高峰 2 元、输出按高峰 8 元每百万 Token。只允许非流式文本及函数工具。外部 Search 和 Fetch 不在此次授权内。

独立桌面验收壳在本地开发构建中强制执行预留。一次预留 1,048,576 × 2 + 8,192 × 8 = 2,162,688 微元。三笔旧未知费用均按这个数重算，旧 23,136 个已知 Token 继续按每个 8 微元保守估算，合计 6,673,152 微元。10 元上限下首个新请求预留后合计 8.835840 元。该数值包含未结算预留，不能当作账单。后续仅在模型、响应标识摘要、输入、输出与总数通过检查后按上报计数以高峰价结算。中断不释放预留，不自动重发。未获取供应商逐笔账单。

本机首次运行 `node scripts/bench/local-dev/initialize-review-budget.mjs 10000000 6673152`，以微元为单位，账本和摘要在本地应用数据目录 app.tano.seed.review 中。已验证重复初始化被拒，原摘要不变。每次发送前独占打开两文件，校验历史及进程内固定前缀，追加预留并同步。进程在两文件写入之间退出会拒绝继续，需要独立核账。不要删除历史重开额度。关闭所有实例后同时人为恢复两份旧文件无法由本地程序识别。旧二进制、浏览器、其他脚本、网关及外部客户端不在此账本内，本轮不并行发起这些付费调用。独立验收不改正式发行版、系统凭据策略或内核 ABI。

## 第 280 轮 · 独立对账与模型列表

2026-12-20 16:02（北京时间）只读核查本地开发账本。原始字节 SHA-256 与单独保存的 32 字节头一致。第 217、218 轮分别剔除一次已计入的导入规划后，按序对照第 2–15 笔结算与原始运行回执的输入、输出及响应摘要，14/14 一致，摘要未重复。初始计入 6.673152 元，第 1 笔未结算仍预留 2.162688 元，另加 14 笔上界 0.569664 元，共 9.405504 元。20 元限额内保守可用 10.594496 元。以上仅核对本地记录，不能证明上游实际扣款或结清历史请求。

使用开发配置直连两个已授权主机，在 TLS 校验下仅 GET `/v1/models`。Sub2API 返回 503，DeepSeek 返回 200 并列出 deepseek-flash。未调用推理接口，仍不能给出双真实上游切换与权重判定。
