# A4 · 第 364–380 轮停用与恢复

2026-12-21，Windows x64，dev 基于 `9eff787f1ba100160bee59317b32921e0fe3fb61` 加本地修改。实际样本为独立设备档案、临时目录和浏览器演示。没有真实邮件投递、物理麦克风采集、远端日历更改、新的模型费用或用户工作区写入。[逐项判定](../../../acceptance.md)保留旧样本的时间和范围。

## 桌面数据与命令

第 364 轮先修正测试子模块的命令宏路径。第 365 轮真实 WebView2 在写同步状态时报告“请使用 .md、.markdown 或 .table.json 扩展名”。两个设备 JSON 误走文档接口。现在用[固定文件名的设备存储](../../../../../../crates/tano-native/src/plans/device.rs)，保留工作区扩展名限制。先锁定设备文件，再按原始读取摘要验证，暂存后再次比较，首次创建拒绝覆盖。连接列表写回沿用读入时的版本。保存失败清理新建凭据，删除失败按变更后的摘要尝试恢复原清单。文件锁只协调遵守相同锁的写入者。另测并发两写只有一次成功、旧配置能读、损坏和过期写入保留原文件。未模拟系统凭据库故障。

第 367 轮六类数据通过。第 371–373 轮加入无凭据、未启用的日历元数据及第二次条件更新。每次用独立应用 ID、两个真实进程、两套 WebView2 缓存、同一临时目录。逐次检查 Markdown、个人计划、同步状态、日历账号元数据、邮件草稿、助手会话和已取消的收件箱任务。每次重载都用前代令牌尝试六次不同写入，第二个进程还主动释放五组权限，再试六次。只认分派返回的能力缺席。三次共 54 次拒绝，五个停用标志均存在。

- [Rust 父进程与 WebView2](../../../../../../apps/client/src-tauri/tests/activation_smoke/retention.rs)核对应用返回值与标识。[独立 Python 程序](../../../../../../apps/client/src-tauri/tests/activation_smoke/audit.py)在每个子进程结束后读取落盘文件，以只读连接检查两个 SQLite 库的完整性、记录数和正文。比较同一读取方式在两次退出时的摘要，IPC 序列化与磁盘字节不要求使用相同表示。[12 条记录](storage373.jsonl)含扩展配置两次和默认配置一次。
- [默认配置](ipc373.json)共 217 个命令，15 组持有 191 条。撤销后、同名替换后分别拒绝 191 条，异组拒绝 2674 次。[扩展配置](ipc372.json)共 227 个命令，16 组持有 197 条，分别拒绝 197 条与 2955 次。模型网关参与重载。命令清单中的独立接口与应用专属接口另计。异组试验核对分派结果，实际有内容的写入见上。

## 浏览器音频

第 364 轮三个失败样本涉及权限迟到、已停录音回调及旧识别结果。现在[语音输入](../../../../../../packages/distro-docs/src/assistant/composer/voice-input.ts)区分等待授权和录音，取消或卸载后立即失效，迟到的授权释放音轨，旧回调按实例和请求归属丢弃。第 369 轮 13 项测试通过。桌面物理设备与真实转录服务没有参与。

第 367–369 轮探针分别处理浮窗遮挡、Enter 被录音快捷键消费、组件卸载时序。第 370 轮[前两种场景](voice370.jsonl)通过。[第 372 轮](voice372.jsonl)与[第 373 轮](voice373.jsonl)在真实 Chromium 中使用合成音源和可延迟的转录替身。等待授权、录音、转录三个时点通过组合中心停用助手。全部音轨结束，录音期间的 70、200、2000 毫秒定时器清零，转录请求收到一次中止信号，恢复后迟到结果未写入，旧控制器无法再录音。首次离线核对误把旧版布尔字段与新版阶段名直接比较，修正后对旧版只核对原有字段。

## 可见入口、工具和 AUTP

|样本|停用与恢复|旧引用|旧动作调用被拒|
|---|---|---|---|
|Chromium [374](actions374.jsonl)、[376](actions376.jsonl)、[380](actions380.jsonl)|各 15 组、104 个登记项，重启在内 32 次三类数据检查|各 121 次|各 9 组有动作，101 个节点与动作组合 × 2 种标识 × 2 个时点，404 次|
|桌面 [376](surface376.jsonl) 及[重启](restart376.jsonl)、[379](surface379.jsonl) 及[重启](restart379.jsonl)|各 24 组、142 个登记项，14 组旧租约失效，恢复代次递增，重启修订 49|各 40 个|各 10 组有动作，18 个节点与动作组合 × 2 种标识 × 2 个时点，72 次|

只重试消失节点上实际列出的动作。用旧版号配稳定 ID 或短引用分别调用 `act`，停用后和恢复后都必须返回 `denied / stale_revision`，后续界面版本允许继续递增。第 375 轮增加版本预检时遇到模型扩展没有移除节点，树版本未变。现对没有动作的组记零，保留有动作时的版本检查。桌面比第 95 轮多一项 `tano.mail / buffers / mail.composer`。基础模块插件管理和更新不属于组合中心这 24 个可选项。测试副本只重新启用已选出厂模块，进程、文件摘要、对话框和模块均受检查。未批准生成模块或模型调用。

第 377 轮发现注册项消失后，缓存的工具函数仍可调用。第 378–379 轮让[出厂工具入口](../../../../../../packages/workbench/src/kernel-host/factory/agent-tools.ts)绑定本次激活信号。重用相同定义也会取得新入口。等待策略或审批后仍须校验原实例。异步工具结果交付前复核，提供方还接收调用和模块的组合取消信号。工具专项 12 文件 52 项通过。第 379 轮通过桌面注册表缓存浏览器四项、终端四项、执行服务一个工具提供方。停用及恢复后各 9 次旧入口均报不可用，新实例的两个列表查询正常。写入类工具使用读取参数立即失败的测试对象，必须在读取前拒绝。执行服务只查询后端。未通过工具运行终端命令。

## 复验

在仓库根执行。两种桌面构建使用临时测试产物。默认配置原生回归会跳过交互式专项，以下命令另行选择。用默认版本复验时只保留 `tauri/custom-protocol`。

```powershell
$env:RUST_TEST_THREADS='2'
npm run test:native
$env:TANO_TEST_STORAGE_AUDIT='1'
$env:TANO_TEST_RELOAD_ROUTER='1'
$options = @('test','--release','--offline','--locked','--features','tauri/custom-protocol,dev-execution,dev-readonly','--manifest-path','apps/client/src-tauri/Cargo.toml','--test','activation_smoke')
cargo @options retention::native_data_retention -- --ignored --nocapture
cargo @options desktop_activation_and_revocation -- --ignored --nocapture
node scripts/bench/composition/withdraw-navigation.mjs --voice --intervals
node scripts/bench/composition/withdraw-navigation.mjs --matrix --preserve --sessions --restart --receipts --actions
node scripts/bench/composition-desktop-build.mjs --revision=surface119 --withdrawal --restore --actions
$fixture = node scripts/bench/composition/build-resources.mjs --surface --expanded --actions
node scripts/bench/composition/resources.mjs $fixture --surface --expanded --restore --generations --actions --tools
node scripts/bench/composition/resources.mjs $fixture --surface --expanded --restored-restart
node scripts/bench/local-dev/audit.mjs
node scripts/bench/local-dev/lifecycle-audit.mjs
python -I scripts/bench/local-dev/lifecycle-controls.py
```

两套离线程序只读已存回执，检查集合、代次、计数、摘要与阶段间约束。与进程退出后直接读取文件的审计分开记录。未做独立第三方签证。已接受的外部写入可能仍生效，不能据此承诺撤回远端副作用。对没有暴露动作的节点、未打开的其他面板、真实后台账号和其他操作系统也不作推断。

## 第 380 轮回归与独立复核

[回归摘要](regression380.json)保存基准提交、主要变更文件摘要、已跟踪源码差异摘要、证据和本机日志摘要。工作树含未提交改动，不能靠基准提交重建本次结果。原始日志位于本机 `artifacts/adr5-power/`。第 370 轮全量测试 4851 项通过。修复工具生命周期后第 379 轮 `npm run check` 退出 0，628 个文件 4853 项通过、1 项跳过，生产构建通过，L2 的文件、边、域对均为零。第 380 轮 Chromium 重新执行含助手会话和重启的 15 组矩阵，通过 404 次旧动作拒绝。

三个 Rust manifest 均已格式化。第 371 轮 `RUST_TEST_THREADS=2` 执行 `npm run test:native` 退出 0，329 通过、0 失败、15 忽略。按顶层汇总，过滤后单独运行的子进程没有重复计数。另跑的 WebView2 专项单列。Rust 有未构造的 Interrupted 枚举警告，前端测试有模拟 DOM、实验性 SQLite 和构建分块提示。

[独立核对](../../../../../../scripts/bench/local-dev/lifecycle-audit.mjs)直接从前后节点集合和当时动作列表重建调用清单，未复用应用或验收驱动代码。[反例](../../../../../../scripts/bench/local-dev/lifecycle-controls.py)在临时副本中分别改动草稿摘要、拒绝数、中止信号数、异组计数、动作返回码、工具名、租约代次、重启数据摘要。八次均触发断言，原始副本在前后两次检查均通过。另跑历史交接回执、用量和断电记录核对，均通过。研究预检返回 2，未启动正式实验。
