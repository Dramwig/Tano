# ADR 0005 原生激活独立复核

2026-12-18，基线 ae15595 加当时共享工作树，供修复前后比对。仅审计其他作者实现的原生权限、桥和只读传输。排除本人参与的网关、模型目录和额度、邮箱预设、计划策略。未访问真实邮箱或第三方服务，未读取凭据。本文不代表最终发布修订的验收。

## C4 / C5 的机制及限制

- `crates/tano-host/src/activation.rs` 的注册表校验窗口、命令、令牌、到期、代次及共享资源最后一个持有者。`ipc.rs` 从真实 WebView 标签和请求头取证，受控命令缺令牌被拒。`apps/client/src-tauri/src/lib.rs` 的 14 个产品绑定均限定 main，同一模块 ID 只能注册一次。辅助窗口不能领取。多持有者通过 host 单测，未在实际产品多窗口复验。
- `crates/tano-native/src/activation.rs` 的 operation_guard 捕获原租约，while_active 每 25 ms 复核，续期和释放要求原始凭据。300 秒 TTL，1 秒回收周期，导航、销毁和退出触发退役。`packages/workbench/src/platform/native-bridge.ts` 在调用前后检查关闭状态并释放原令牌，避免旧异步回调借用后继代次。
- 仍需验证新增业务命令组遗漏注册时是否一律拒绝。仅检查已声明组存在不能证明反向完备。独立恢复模型与只读通道另有审批边界。

## 阻止签署的发现

1. **D6 依赖撤销不完整**。`profiles/mod.rs` 的 Document.enabled 单独计算用户选择、套件与升级快照。`activation.rs` 的 profile_changed 仅撤销该判断返回 false 的模块。单独关闭 tano.models，保留 Agent 套件选择时，tano.agent-harness 和 tano.models-extensions 的原生租约可能继续有效，直到前端释放或其他退役事件。`assistant/mod.rs` 的 assistant_request 依赖自身租约并从 load_connection 取得已存连接，未绑定模型代次。建议以原生解析的有效组合撤销所有依赖者，并测试关闭、立即重开、旧回调和在途请求。静态发现，原作者已确认，未在实机演示越权。
2. **授权依据存在歧义**。检查时无已提交 head 时默认可领，file-* 窗口可发布档案，选择禁用项经本机确认后可签发独立租约。应区分首次启动、旧用户迁移和切换事务，限定发布主体，按照有效组合或明确的受限事务授权。领取仍限受信 main，未观察到沙箱直接获得令牌。
3. **在途副作用需逐项确认**。`plans/connections.rs` 的同步凭据写入、刷新后保存和 `assistant/cc_switch.rs` 的配置更新，抽样未见在副作用提交处再次核对租约。外层取消不足以证明同步执行中的写入停止。`assistant/mod.rs` 存在受信扩展读取明文密钥的路径，未见 Worker 成功读取，不能推出全部扩展均无明文访问。

## A4 证据界限

| 对象 | 本次检查 | 尚需实机证据 |
| --- | --- | --- |
| IPC、命令、窗口 | host 单测、绑定、桥生命周期 | 多窗口切换、进程异常和全部命令禁用后拒绝 |
| 助手与模型 | 原生连接路径、前端桥测试 | D6 级联、工具和 AUTP 撤销、旧请求不回流 |
| 邮件、计划、SSH、Git | 清理分派与部分凭据操作 | 真实连接和后台资源逐类退出，Git 与计划未见单独清理分支，需核实实际资源归属 |
| 设置、数据、恢复 | 档案提交与领取路径 | 全模块 UI、设置、恢复前后用户数据一致性 |

## Q7 只读通道

`crates/tano-native/src/readonly/{desktop,mod,imap}.rs` 固定 TLS 993，解析后拒绝非公网地址，登录前校验证书和系统凭据用户名，命令限定 EXAMINE、UID SEARCH、FLAGS、BODY.PEEK。用户批准绑定 UID 和 UIDVALIDITY、模块摘要、主体、范围与代次。5 分钟、32 次、单次 1 MiB、总量 4 MiB、单并发、20 UID、20 秒超时，失败也占配额。撤销与超时取消等待，结果发布前复查。

`packages/workbench/src/seed/transport/{private,view,index}.ts` 仅向受限 user sandboxed 模块开放，正文在内存隔离，关闭或超时终止，未见 HTML 或 AUTP 输出。实际包摘要由前端校验，原生依赖受信宿主提交摘要，未独立验证包。chunk 读取已缓存正文时仅复核调用者和上下文，原生退役若未同步触发前端 abort，已取得的字节不会被原生收回。未证明第三方真实账户端到端验收。

## 本次复跑

- tano-host release、locked、tauri/custom-protocol，activation:: 通过 3/3。
- tano-native 独立 readonly-transport 的 readonly:: 测试通过 6/6，覆盖范围、UID、限额、撤销与协议命令。
- Vitest 运行 workbench 的 platform/native-bridge.test.ts、seed/transport 和 distro-docs 的 assistant/distro/native.test.ts、assistant/agents/live-bridge.test.ts，通过 4 文件 14/14。

上述测试不覆盖真实账号、多窗口产品生命周期或所有在途副作用。C4/C5/D6/A4/Q7 保留未决项，需按修复后的版本重新审计。

## 同日修复后源码复核

- 原生策略已引入 requires。网关、模型扩展与 agent-harness 明确依赖 tano.models，领取时检查上游 active，cleanup 递归撤销子租约并清理尚未确认的申请。原发现 1 的前端独自承担级联问题在当前原生路径中已有针对性修复。还需实机验证关闭、立即恢复、已在途副作用，以及到期与周期回收之间短窗口的行为。
- file-* 已限 Head / Read / Conflicts，不能发布。无已提交档案改为逐模块 legacy_enabled，模型网关默认关闭。已禁用项确认后直接签发仍需明确其与配置切换事务的关系。
- 本次追加仅为源码复核，无新增实机授权或越权结论。

## TTL 和 D6 追加核对

原作者随后在 host 的 `ActivationRegistry::issue_requiring` 引入提供方租约代次检查，测试 `expired_or_replaced_provider_invalidates_consumer_before_reaping` 覆盖周期回收前的过期和替换。原作者报告的实机证据见 [A5 复验](a5.md)。其中单独禁用模型可回收网关，WebView2 冒烟覆盖模型、harness、扩展旧代次拒绝。上述为转引，不作为本审计的独立复跑。
