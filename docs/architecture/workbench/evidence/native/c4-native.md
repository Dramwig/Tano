# ADR 0005 C4 原生使用权与 D11 设备档案

> SPDX-License-Identifier: Apache-2.0

2026-12-18，Windows x64，基线 `ae15595881ee407774c9ceb03a9c978082dbd98a` 及进行中的工作树。见 [C0 命令清单](c0-native.md) 和 [执行清单](../../execution.md)。改动涉及 `crates/tano-host/src/{activation,ipc,lib}.rs`、`crates/tano-native/src/{activation,profiles,live_bridge,mail,ipc,lib}`、`apps/client/src-tauri` 和工作台调用、邮箱与外部 Agent 网关生命周期。

## 调用契约

- 桌面产品在 `apps/client/src-tauri/src/lib.rs` 的 `FACTORY_ACTIVATIONS` 指定模块、已链接命令组、设备作用域、窗口及所属套件。宿主先检查声明与实际登记组、命令名和匹配器，重复和未链接项失败。每条受控 IPC 使用实际 WebView 标签和进程内随机句柄校验。不可凭档案内容增加命令、修改映射或取得已撤销的授权。
- `host_claim_activation({moduleId})` 只接受指定窗口的出厂模块，返回 `{token,generation,scope,commands,ttlMs}`。兼容没有组合档案的旧版时，以原生出厂记录为起点。有档案时根据手动选择、升级快照、套件顺序判断当前意图。停用记录或档案禁用时，下一次申请强制原生确认，审批期间导航、窗口销毁、档案变化均令候选失效。套件选择不能扩大权限。现阶段仅授权主窗口。
- `claimNativeActivation` 每个实例创建一次。闭包持有令牌，调用时通过 `x-tano-activation` 请求头传入，限用声明的命令集合。有效期 300 秒，每 60 秒调用 `host_renew_activation({token})`。续期只能保留原代。过期立即拒绝调用，后台每秒清理过期持有者。
- 显式停用执行 `host_release_activation({token})`，先撤销授权再清资源，并将拒绝标记写到应用数据 `activation/<moduleId>.disabled`。导航或关窗只释放该窗口。旧实例不能查询新令牌。登记表区分每代持有者及末位持有者。使用权记录支持固定原语 config，调用适配器需通过 `permits` 校验每次操作。当前原生命令组仅限受信代码，不向沙箱直接开放。
- `FactoryCapabilityContext.waitUntilReady` 将异步原生申请纳入内核加载结果。激活时注册，拒绝后撤回已挂载项并运行清理函数。已有同步模块保持原契约。

## 命令与资源边界

| 归属 | 运行期情况 |
| --- | --- |
| `tano.mail` | `native.mail` 全部 25 条命令，精确列表见 C0。实例卸载清计时器、监听、Pinia 实例和内存投影，撤销 OAuth。异步操作捕获原调用的授权，在账户和凭据排队后、DNS 查询、登录、每批 IMAP 请求、SMTP 发送与取件结果入库前检查。已经进入阻塞 IMAP 调用的线程尚不能强制中断，已发生的发送等外部副作用无法撤回 |
| `tano.agent-gateway` | `native.live-bridge` 覆盖 `live_bridge_status`、`live_bridge_take`、`live_bridge_respond`、`live_bridge_malleable_read`、`live_bridge_malleable_write`。删除全局 `live_bridge_set_enabled`。无 setup 监听，获批后启动，连接与 accept 循环由专用运行时托管，停用后取消子任务、清理 pending 和本代发现文件，最长等待两秒。事件只通知 requestId，已通过认证的请求由持有者取一次 |
| 可信宿主机制 | `host_capabilities` 报告链接清单。申请、续期、释放和 `host_profile_store` 不依赖业务授权。原有窗口、看门狗、托盘、打印、截图、外部链接、启动和独立文件命令保持原路径 |
| `tano.git` | `native.git` 负责两条工作区命令。前端注销轮询、后端和工具，销毁 Pinia 实例。Rust 查询最长 15 秒、按 25 ms 检查撤销，系统 Git 同步每条命令前检查。网络命令每 30 ms 检查撤销，Windows 用 Job Object，Unix 使用独立进程组。为避免破坏工作树，已启动的本地 Git 写操作等到单条命令结束或原 90 秒超时，不再排下一条。已提交或推送的更改不会自动回滚 |
| `tano.ssh` | `native.ssh` 原 19 条及新增 `ssh_open_workspace`。工作区适配器按实例登记 URI 打开函数，受控宿主拒绝从 `open_workspace` 旁路打开 SSH。助手固定主机只能借用 SSH 模块已连接的主机。撤销后旧代远程会话拒绝使用，移除连接池、取消挑战、停止观察、清资源缓存，异步关闭每条传输的等待上限为两秒。用户显式打开的外部终端不属于宿主可回收的工作线程 |
| `tano.plans` | `native.plans.personal` 六条、`native.plans.sync` 八条。桌面端由模块绑定账户与个人计划适配器，卸载时停止刷新、提醒、同步并销毁两个 Pinia 实例。OAuth 回调每 50 ms 检查授权，已接收的回调套接字读取超时两秒，令牌交换和远程请求每 25 ms 检查原代 |
| `tano.models-extensions` | `native.models-extensions` 12 条。模型目录、CC Switch、额度、转录和连接管理独立编译、独立取消。目录遇到 CLI 类型返回明确分流标记，调用方必须另持任务运行环境的使用权。模型目录不能单独启动 CLI。种子 `native.models` 的四条命令独立保留 |
| `tano.agent-harness` | `native.agent-harness` 包含会话、收件箱、旧版模型请求、CLI 目录查询、编码、PTY、LSP、MCP、网页和技能。撤销时终止请求并清理子进程与连接池，耗时查询限定原请求代次。模型扩展、运行环境和外部网关可分别裁剪。原 `assistant` Cargo feature 保留为前两者的兼容组合 |
| `tano.model-gateway` | `native.model-gateway` 由独立模块管理，撤销调用 `GatewayState.close()` 停止端口。配置、计费与客户端授权的验收另计。 |
| `tano.workspace` | `native.storage` 由工作区持有，文件与附件、导出、工作区 Agent 接口均经此授权。撤销会释放 Session、目录观察与工作区锁。原生请求上下文提供实际 WebView 标签，`tano-asset` 在开始与响应前核验同一代，不在 URL 中附加授权令牌。SSH 打开及重连必须同时持有工作区、SSH 两个授权。 |
| `tano.import` | 六条 `native.import` 命令。导入向导持有临时凭据，撤销时中断回调、清空临时账号表，取消 HTTP；授权结果入表前再次检查原始代次。 |
| `tano.plugins` | 十条 `native.plugins` 命令。桌面插件模块注入连接服务，卸载归还当前宿主状态。登记工作区请求后再次核验调用授权，撤销设置在途 HTTP、Git 及 OAuth 的取消标志。 |
| `tano.execution` | 仅启用 `dev-execution` 的桌面构建注册 `native.execution`。提交与撤销由同一把锁排序，撤销取消任务并清空会话审批。迟到的确认不能为已取消的容器作业重建授权。ADR 0004 原有系统确认仍有效。 |
| `tano.updates` | 四条 `host.updater`。候选与下载字节绑定授权代次，后台刷新与下载每 25 毫秒检查有效性，进入安装前再核验。已经交给系统的安装操作无法由模块撤销。 |
| `tano.models` | 文档产品 `native.document-models` 独立持有四条 `document_models_*`，实际授权必须经系统确认，释放终止当前补全请求。恢复种子 `native.models` 使用独立临时授权表和系统凭据服务。两者共用连接、请求校验和流式传输实现，关闭文档产品的连接不影响用户另行授权的恢复种子。 |
| 限制 | 生产策略仅授权主窗口；通用注册表按持有者计数。移动端、辅助窗口、宿主 Tauri 插件和应用扩展仍需单独实机审计。其他产品调用旧 `configure_with_commands` 不会自动获得活体桥监听，需要接入声明式激活策略。 |

`tano.agent-gateway` 为 factory / trusted 模块，因需本地监听、鉴权和回收而受信。要求 `workbench.agent-tools`，可选 `workspace.session`，提供只读 `agent.gateway.status`。无工作区时仅返回在线状态，拒绝工作区操作。无助手视图也能装载，工作台的工具策略仍适用。AUTP 通过模块中心看到启停状态，不暴露令牌。受信传输只能随宿主升级，`agent.suite` 可通过统一审批路径提议组合或替换沙箱视图，不可改写传输和授权。离线 MCP 不依赖该监听。

## D11 桌面存储

`createDesktopProfileBackend` 以 Web Locks 串行化各窗口的切换过程。Rust `host_profile_store({distroId,operation})` 使用文件锁，操作只有 head、read、stage、publish、preserveConflict、conflicts。每个请求只接受结构化数据，不接受任意路径。桌面文档发行版保存在应用数据下的 `profiles/`，其他发行版按 `distributions/<distroId>/profiles/` 隔离。

1. stage 校验 2 MiB 上限、选择字段白名单、发行版、名称、路径段和 SHA-256。不可变历史写入 `.revisions/<hash>.json`，临时文件同步后发布。目录拒绝符号链接和 Windows 重解析点。
2. publish 校验父摘要、连续版本、当前指针、镜像内容，再原子替换 `current`。只有指针成功才算提交。过期写入保留 `.conflicts/<hash>` 与双方完整历史，失败候选不能通过枚举目录进入启动状态。
3. `<profileId>/composition.json` 保存单个档案的可读镜像。中断后 head 根据已提交版本修复丢失或前一代镜像。遇到外部编辑保留现有文件并阻止后续覆盖。当前指针是恢复依据。
4. `tano:profile-changed` 只通知发行版名。订阅方回读，原生依据已提交选择撤销已停用模块。授权令牌、监听凭据、私钥及后台常驻权均不在档案中。

## 助手生命周期与最小组合

- `tano.session` 与界面共享主会话 Pinia。保留主会话，原生调用随提供方代次重建，旧函数持有原始授权。界面卸载停止活动任务，销毁独立的内联运行器并清除 Pinia 缓存。SSH 设置页经可选 `ssh.hosts` 获取主机列表。
- 内联改写可直接使用已授权的 `models.completion`，不要求任务运行环境或服务商目录。只传指令和选中文字，不传工作区标识、路径、周围正文、历史或工具。校验工作区打开代次、原文及选区后，经现有预览、三方合并、基线检查和写入回执提交，撤销也经过同一路径。卸载界面、关闭任务或撤销模型授权会中断请求。

## 验证记录

- 2026-12-18 05:52，Q7 之前的工作树执行 `npm run test:native`，277 项通过、0 失败、11 忽略。

- 启用执行后端的正式检查命令 `cargo test --release --locked --features dev-execution,tauri/custom-protocol --manifest-path apps/client/src-tauri/Cargo.toml --test activation_smoke desktop_activation_and_revocation -- --ignored --nocapture` 1.44 秒通过。页面到达独立原子步骤 0。真实临时目录中的 Markdown 与 PNG 可读，关闭重开后保持工作区身份，档案停用后附件不可读。真实回环端口分别返回错误令牌 401、身份不匹配 409、无工作区 409。命令组包含工作区、文档模型、插件、导入、更新与执行。只用临时测试账号，未发送第三方请求或安装更新。内联另补同一区域在模型回应前被外部编辑时拒绝写入，保留磁盘版本，W35 与助手 58 项、客户端 typecheck 再次通过。

- 扩展回归 `npm test -- packages/distro-docs/src/plugins packages/distro-docs/src/import packages/distro-docs/src/execution packages/distro-docs/src/assistant packages/workbench/src/distro-api packages/workspace/src/stores/workspace.test.ts` 85 文件 751 项通过。早于工作区授权接线。更新、工作区与助手贡献 11 文件 46 项通过。其后复验 `npm run typecheck -w @tano/client`、助手贡献与设置、W35 历史基线 11 文件 58 项、文档导出与种子协议等 6 文件 24 项通过。最小组合改写与撤销用例由运行中的内核、真实种子编解码和 DemoAdapter 执行，HTTP 响应为测试夹具，不能证明实际模型或编辑器界面验收。
- `cargo check --release --locked --features dev-execution,tauri/custom-protocol --manifest-path apps/client/src-tauri/Cargo.toml` 含文档模型独立命令组通过。WebView2 先前版本（含插件、导入、可选执行，早于工作区授权）1.07 秒通过。扩展真实目录后首次 WebView 测试未生成全部停用标记，发现 Windows run_return 退出码未反映页面状态，改为读取独立 Rust 原子变量记录的页面步骤。构建中切换模型策略还曾造成旧 crate 与新产品映射不一致，重新按同一版接线编译复验。

- 2026-12-18 C4、C5 接线后，`npm run test:native` 共 275 通过、11 忽略，包含助手四组链接清单对照、真实临时 Git 两设备同步与冲突、进程取消、邮件撤销前置检查和活体桥关闭。模型网关编译警告为 `Failure::Interrupted` 未构造。下述 WebView2 单独运行 0.99 秒通过。七个模块分别验证授权、跨组拒绝及撤销，直接通过工作区打开 SSH 被拒绝，模型扩展组无法启动 PTY，任务组无法读模型密钥，档案暂存保留在用邮箱权限，发布后旧代命令和续期立即被拒绝。真实网关回环 HTTP 错误令牌返回 401，已认证且无工作区返回 409，释放后发现文件立即消失。
- 使用同一目标目录 `apps/client/src-tauri/target` 分别执行 `cargo check --release --locked --no-default-features --features <feature>,tauri/custom-protocol --manifest-path crates/tano-native/Cargo.toml`。三种 `<feature>` 取 `models-extensions`、`agent-harness`、`assistant` 均通过。前者未启用 storage，后两者在无 SSH、无其他业务模块时有未使用分支等警告。未做 macOS 或 Linux 实机验证。
- C8 助手通过 `ssh.hosts`、`attachments.text`、`suggestions.publish` 按需访问受信模块，保留工作区数据表端口与协议层三方合并。附件解析仅接收调用方提供的字节，建议发布在提供方执行，撤销后明确报缺席。原文定位的纯函数已迁至 protocol。定向 `npm test -- packages/distro-docs/src/assistant packages/distro-docs/src/git packages/distro-docs/src/ssh packages/workspace/src/workspace/native-workspace-opening.test.ts` 66 文件 503 项通过。将可选端口移入 assistant/distro/ports 后重跑同一命令，66 文件 504 项通过，客户端 typecheck 同步通过。补充多视图身份和提供方卸载用例后另跑助手贡献、W35 基线、清单和建议贡献，4 文件 14 项通过。前端 Git Windows 用例使用真实临时仓库和 IPC 替身。此处未证明真实 SSH 登录、Office 全格式兼容、在线日历 OAuth、外部订阅或所有后台任务的在途回收。

- 并入 D11 选择联动、C5 首次拆分与路径防护的工作树再次运行 `npm run test:native`，273 项通过、10 项忽略。此轮早于邮件各批次检查。扩展桌面夹具后的单独运行用时 0.92 秒，验证 Web Locks 可用、stage 不改变 head、CAS 提交、已提交档案可回读、错误基线被拒绝和镜像落盘。

- 按 AGENTS.md 对宿主、原生模块和客户端三个 manifest 运行 cargo fmt。首轮 `npm run test:native` 在补齐 WebView 集成夹具后通过，270 项通过，10 项忽略（含下方单独运行的 WebView 测试）。该轮含档案存储的并发、不可变摘要、镜像冲突和中断恢复四项测试，早于后续档案联动及 C5 拆分。
- 首次将 Wry 测试置于 lib 测试目标时 Windows 报 0xc0000139。dumpbin 显示导入 TaskDialogIndirect，构建脚本只为 integration tests 声明 Common Controls v6。移至 `tests/activation_smoke.rs` 并配置测试 updater 后单独通过。命令为 `cargo test --release --locked --features tauri/custom-protocol --manifest-path apps/client/src-tauri/Cargo.toml --test activation_smoke desktop_activation_and_revocation -- --ignored --nocapture`。最小测试页面使用真实 Windows WebView2、Wry、原生分派和 TCP 端口。验证未持权、跨组、旧代和续期拒绝，获批后读取邮箱预设，网关端口可连接，释放后连接失败且发现文件消失。未接真实邮箱或外部 Harness，不代表验收 A5 或 B 邮件通过。
- `npm run typecheck -w @tano/client` 通过。以下定向测试 9 个文件 41 项通过，覆盖实例续期与释放、拒绝撤回、独立网关、跨窗口档案和工作台生命周期。TS 原生边界使用测试替身。

```powershell
npm test -- packages/workbench/src/platform/native-bridge.test.ts packages/distro-docs/src/mail/distro/contribution.test.ts packages/distro-docs/src/assistant/agents/live-bridge.test.ts packages/distro-docs/src/kernel-host/factory/distro-manifest.test.ts packages/distro-docs/src/assistant/distro/contribution.test.ts packages/workbench/src/kernel-host/factory/modules.test.ts packages/workbench/src/kernel-host/factory/topological-boot.test.ts packages/workbench/src/composition/profiles.test.ts packages/workbench/src/composition/desktop-backend.test.ts
```
