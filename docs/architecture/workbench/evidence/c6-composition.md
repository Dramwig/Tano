# ADR 0005 C6 / C7 组合与设备档案实测

> SPDX-License-Identifier: Apache-2.0

2026-12-18，Windows 11 x64，基于 ae15595881ee407774c9ceb03a9c978082dbd98a 的开发工作树。浏览器版本为 Playwright Chromium 156.0.8078.4。测试账户、文件与应用数据均隔离。此记录只覆盖以下列出的组合与档案行为，不计入验收 B、C 或外部模型推理。

## 档案与选择

- `npx playwright test apps/client/src/distro/composition.browser.spec.mjs --workers=1` 在 Vite dev 服务器一轮通过 35 项，耗时 4.6 分钟。32 种组合依次使用全新浏览器上下文，点选、查看并确认变更，按需批准出厂沙箱，检查实际模块列表和根界面，再刷新复查。逐项要求相关主模块处于 active，不出现 failed / waiting。无文件组合不出现编辑器，也不产生浏览器演示文件。空选择仅激活 tano.models 与 tano.plugins。
- 同一轮另三项验证手动关闭文件工作区时知识库的编辑器等依赖处于 waiting，恢复跟随套件后重新激活；中断的沙箱启动不会因已有选择而绕过安全恢复；以 Agent 身份调用主机提议入口时脚本点击不能通过审批，真实取消保留旧摘要，真实确认激活计划。提议测试使用真实页面内的会话方法，不调用外部模型。
- `npx playwright test packages/workbench/src/composition/profiles.browser.spec.mjs --workers=1` 覆盖两个页面的条件写入，保留一份已提交版本及另一份冲突版本。
- `packages/distro-docs/src/kernel-host/factory/suites.test.ts` 按桌面 64 项、浏览器 32 项验证真实产品清单的静态展开、叠加、平台过滤与必需依赖。单测另覆盖模型种子手动停用、档案跨端缺席、旧偏好。静态验证不计为实际启动。
- 首轮浏览器测试曾在工作区插件尚处启动保护期时刷新。下次启动的保护机制正确跳过沙箱。常规重启用例现等待保护期结束，并把中断场景作为独立测试。无工作区时，工作区范围的 Plugin V2 只保留选择，未验证它们在无工作区环境独立执行。

## 浏览器冷启动

使用 `VITE_TANO_CHANNEL=dev` 的 Vite 生产构建，入口摘要 4F9878DE3E382738B932F9E0F944932441B16D199BA76D09E33331CB2FFA4CB6。运行 `node scripts/bench/benchmark-cold-start.mjs --dist <生产目录> --profile blank --runs 11`，写作改为 `--profile writing --compare <C0 原始生产目录>`。原始目录的入口摘要与 [C0](c0-browser.md) 相同。同一浏览器交替运行两版，各预热一次，保留随后 11 轮。新版本先在隔离页面选择组合，随后每轮新建无缓存上下文，仅载入该次选择与原有内核种子选择，不携带工作区文件、会话或个人配置。

| 场景 | 原始毫秒 | 中位数 |
| --- | --- | ---: |
| 新版空白首页 | 257,261,275,268,234,243,252,249,245,238,270 | 252 |
| 新版写作编辑器 | 818,823,788,759,780,786,769,749,740,730,746 | 769 |
| C0 编辑器交错复测 | 878,831,786,760,792,778,809,788,793,771,786 | 788 |

本次同机交错中位数下降 2.4%。与历史单独运行的 C0 653 ms 相比仍高于 718.3 ms，机器并行负载有差别。首轮未优化写作中位数为 814 ms。现仅在工作区与编辑器同时启用时并行请求编辑器实现，开发通道的空白入口不再无条件预取 MarkdownEditor。

## Windows 桌面矩阵

[64 轮原始结果](c6-desktop.json)的 SHA-256 为 66DEF92BB141AA30BB52E05B9D8799200A34E94945DD54912E01386709049F02。掩码以写作、知识库、个人事务、Agent、开发者、模型网关依次对应 1、2、4、8、16、32。每轮启动全新 Windows Tauri 进程与 WebView2 数据目录，使用只含选择的设备档案样本，未写入授权、历史或工作区记录。对选择的出厂沙箱在宿主界面点击批准。只有显式选中工作区才传入隔离 Markdown 目录。每项检查主模块、实际界面、待命与失败状态，含编辑器时检查编辑器已出现。结果 64/64，未观测到 failed、waiting 或启动警告。

空选择 active 为 tano.models、tano.plugins、tano.updates。网关单选另有 tano.model-gateway 和 tano.model-gateway-panel，已测到宿主锚点内真实 iframe，没有创建工作区、启用编辑器或 Agent 助手。初测面板首次探测不可测量，改为把尚未装入窗格的沙箱停放在有尺寸的受信宿主后通过。此项没有验证推理请求、常驻或客户端重连。

运行 `node scripts/bench/composition-desktop-build.mjs` 生成只公开 `listModules` 的测试资产，再以 `VITE_TANO_CHANNEL=dev` 和 `TAURI_CONFIG={"identifier":"app.tano.cold-start-bench.c6","build":{"frontendDist":"../../../artifacts/adr5-c6/desktop"}}` 运行 `cargo build --release --locked --features tauri/custom-protocol,dev-execution --manifest-path apps/client/src-tauri/Cargo.toml`。测试副本 matrix2.exe 的 SHA-256 为 DDB01D56C52122B0656A088192FA1C2E68E9A1CF18090E0EB6A52CE3BA0DD5D4。执行 `node scripts/bench/benchmark-desktop-cold-start.mjs --exe artifacts/adr5-c6/matrix2.exe --identifier app.tano.cold-start-bench.c6 --label c6 --matrix all`。测试脚本会重置指定的独立基准目录。

## Windows 桌面冷启动

使用与浏览器相同的无插桩资产，构建时用 `--plain`、`app.tano.cold-start-bench.c6-plain` 和 `../../../artifacts/adr5-c6/plain`。可执行文件 SHA-256 为 7403B4779FB8116CA77E4A42903BA507EB608172BB018241FF786B68B0EDBB4E。基准命令使用此副本并将 `--matrix all` 换成 `--profile blank --runs 9` 或 `--profile writing --runs 9`。每组预热一轮，按窗口创建至目标界面的时间统计，单位为毫秒。写作组合的浏览器数据为空，已选中文输入的授权在真实宿主上确认。

| 场景 | 原始毫秒 | 中位数 |
| --- | --- | ---: |
| 空白首页 | 726,749,666,749,1158,1044,873,782,722 | 749 |
| 写作编辑器 | 1396,1141,1362,1222,1349,1377,1303,1271,1257 | 1303 |

相对 [C0](c0-desktop.md) 1185 ms 增加约 9.96%，接近 1303.5 ms 上限。两版的原生功能不同，此次为开发通道构建，包含执行服务和本机网关。

同机追加 9 对交替样本，每次先用 0.22.1 原始程序，再用新版写作程序。每次调用独立执行 `--runs 1`，即一次预热和一次计时。旧版原始程序摘要与 [C0](c0-desktop.md) 一致。期间有其他开发检查并行，两版均比各自单独测量时慢。

| 场景 | 窗口到编辑器的原始毫秒 | 中位数 |
| --- | --- | ---: |
| C0 | 1416,1287,1566,1637,1699,1480,1562,1516,1404 | 1516 |
| 新版写作 | 1342,1961,1334,1515,1477,1680,1496,1226,1442 | 1477 |

## 补充验证

- `node scripts/bench/composition-upgrade.mjs <C0 浏览器生产目录> artifacts/adr5-c6/plain` 使用 C0 真实浏览器会话创建四组样本，分别为已有会话、空偏好、手动停用计划与助手、停用中文输入种子。四组迁移均进入原有编辑器，未重新引导，关键选择与旧键保持。断电重试、回读校验失败与激活失败回滚另由 profiles.test.ts 注入故障验证。
- 浏览器增测两项均通过。全套撤销后核对标签、文件处理、侧栏、命令、命令源、Agent 工具、设置页、设置分区、设置项、AUTP 提供者、区域与服务，共 12 类登记表与首次基座相同，沙箱挂载清除，刷新后保持。桌面专属套件和手动模块在浏览器导入标记缺席，导出后选择未丢失。这些检查没有逐条覆盖每个模块的后台任务与原生 IPC 权限。

## 后续交错复测

对相同两份浏览器无插桩资产追加一轮 11 次同机交错。空白用例同时断言没有请求 MarkdownEditor 资源。

| 场景 | 原始毫秒 | 中位数 |
| --- | --- | ---: |
| 空白首页 | 294,261,265,251,243,242,242,254,269,257,256 | 256 |
| 写作编辑器 | 690,709,688,705,759,696,671,686,699,678,733 | 696 |
| C0 交错复测 | 698,746,695,712,733,712,747,707,727,740,774 | 727 |

两轮交错均通过 10% 指标。第二轮写作中位数同时低于历史 718.3 ms 参考线。此结果保留原有波动。

本节和前面的矩阵对应记录的构建摘要。此后修改的种子安装历史界面和新增的可替换沙箱规则模块，需要在最终修订上重新验证。

## 原生授权变更后的复验

Windows 第三次构建在写作组合无法调用 open_workspace，报 capability-absent。补齐原生桥的授权接线后重新构建测试程序，SHA256 为 `77ff1d6f4236823f1ef0d54ecd336913bc9e1b53aba46c081a3692980a26e212`。同一脚本依次启动 64 个独立桌面进程，通过全部 64 个掩码。逐项断言无缺失、无失败，且全部 32 个含个人事务的组合均运行 `tano.mail-rules`。见[授权变更后样本](c6-desktop-leases.json)。本轮早于最后的规则绑定、多语言与分享链接迁移调整。

浏览器追加多套件首页选择、刷新恢复、停用后降级，以及逐个停用并恢复非基座模块、校验演示内容的用例。Playwright 单并发 39/39 通过，用时约 5.5 分钟。该轮同样早于最后的规则绑定调整。

## C8 业务替换后复验

浏览器完整 40 项通过（6.3 分钟），含[目录 Worker 热替换](c8-folder-home.md)。逐个停用时首次遇到演示文件快照不同，核对后为助手首次后台扫描在 `.tano/objects/` 新增浏览器 Agent 身份。将逐字节比较基线放到该身份生成之后，未过滤任何文件。进一步为每个活动或按需的非基座 Web 模块读取宿主注册的贡献点清单，要求停用时清空、重启时恢复原列表，单独复验通过。该检查针对宿主贡献，不代表所有网络端或后台活动均已验证。

用入口 SHA256 `db0bcedabcf529a6da27e8ee2f7bee966ad94cd69ec2f9c2c1eb2cd69b6ce0b3` 的 dev 通道生产资产重新执行 `scripts/bench/composition-upgrade.mjs`，原四组与旧版显式停用 `tano.folder-home` 共 5 组通过，每组 43 条快照记录。旧版手动停用没有因受信转沙箱而失效。模块和套件界面另测英、西、德、日、繁中，发现日文“预览并应用”与“确认应用”同名，修正文案后五种语言的引导及审批均通过。

Windows 第五次构建（`17f4896710178203229c5aa01127a92b869f86952ac0fdbd8cb15ae3d7fd4201`）抽查掩码 2、32、63 通过。增强断言打开真实根目录，校验四列与内部文件隐藏，另从网关双层 iframe 刷新空配置状态，打开管理对话框验证监听关闭和无配置时签发、监听按钮禁用。第六次构建期间计划同步 Worker 与固定摘要跨修订，应用启动拒绝 `tano.plans-provider-ics`。后续矩阵用 `--revision=c8` 隔离前端产物，在构建前后运行 `npm run distro:digests:check` 并比较摘要文件。第七次构建首轮在掩码 16 遇到 WebView2 切换初始文档导致的 CDP 上下文销毁，测试程序改为等应用根节点挂载再轮询，保留原来的所有功能断言及总体等待期限。

## 组合全量复验及无插桩冷启动

- `npx playwright test apps/client/src/distro/composition.browser.spec.mjs --workers=1` 单次 46/46 通过，6.7 分钟。32 种组合冷启动和刷新外，覆盖五语言引导、档案往返、批准、取消、恢复、逐个停启及贡献释放、实际目录 Worker 变更、空白入口进入种子后取消且没有模型授权。
- Windows `matrix7.exe` SHA256 `55c55a85c3953186648ba8e712df154a864870f4585fd718fa07413e4c7d44b1`，全量重跑通过 64/64。[掩码与状态原始样本](c8-desktop.json) SHA256 `cffa92f4a06ab71258da18536d72fbc3d2c950c4f0f9729eae699615964eb2d3`。无失败和等待项。知识库 32 项均有真实沙箱文件夹首页，个人事务 32 项均有邮件规则。掩码 2 的 `layout` 与掩码 32 的 `gateway` 记录真实目录和未授权网关的界面复验。此测试程序在为逐模块核对新增只读 activePoints 查询和后续日文按钮措辞前构建。
- 无插桩构建运行 `node scripts/bench/composition-desktop-build.mjs --plain --revision=final`，使用 `artifacts/adr5-c6/plain-final` 里的同一份前端，入口 SHA256 `41d57f5c3ea212aa254eac57b45fdb051f3367baa16ab686e90a31d40ad950e9`。原生构建同上，替换应用标识为 `app.tano.cold-start-bench.c6-plain`，frontendDist 指向该目录。`plain-final.exe` SHA256 `8db769644062ce702ddb6ce79bd65e161fc978a636382e91bdf8d5771d0dbd35`。重新核对 C0 网页入口与桌面程序哈希分别为 `f6b385640d9fadb0a5fb921da9c4add544de06bed75445a2a82ac0221aad2163`、`e50780b5c8a3840711d084822e2484d6294f145b6076fcb540da35c90a7cc340`。基线取自 ae15595。命令和计时口径与前文相同，桌面交错采用九对，每对先 C0 再新版，分别运行 `--runs 1`。单位为毫秒。

| 场景 | 原始样本 | 中位数 |
| --- | --- | ---: |
| 浏览器空白第一轮 | 311,314,268,251,251,333,252,252,247,249,241 | 252 |
| 浏览器写作第一轮 | 731,746,1211,771,846,742,736,745,796,759,804 | 759 |
| 浏览器 C0 第一轮 | 748,860,1114,837,819,869,843,909,778,896,844 | 844 |
| 浏览器空白第二轮 | 231,225,223,238,259,231,236,239,250,240,232 | 236 |
| 浏览器写作第二轮 | 757,726,690,755,706,619,638,641,631,639,599 | 641 |
| 浏览器 C0 第二轮 | 829,748,841,775,684,643,645,649,654,646,691 | 684 |
| 桌面空白 | 760,652,782,810,661,646,769,802,657 | 760 |
| 桌面写作单独测 | 1194,1369,1270,1221,1386,1207,1250,1334,1269 | 1269 |
| 桌面写作交错 | 2574,1392,1643,1275,1362,1443,1424,1484,1414 | 1424 |
| 桌面 C0 交错 | 1644,1639,1737,1659,1325,1546,1445,1424,1468 | 1546 |

浏览器两轮及桌面同机交错测量均满足 10% 目标。以历史绝对值为参考，浏览器第一轮超过 718.3 ms，第二轮低于该线。桌面单测低于 1303.5 ms，交错轮次高于该线，同期 C0 也较历史慢。保留全部样本，不推断其他设备或所有启动都符合绝对值。所有上述证据只针对列出的开发构建，后续种子评测修复发生在无插桩构建之后。

## 档案互斥和网关面板调整后复验

2026-12-18 07:11，Windows 11 x64，仍基于 ae15595 及所述开发工作树。面板摘要为 `1c0fb0fb9f5d8145d0558ea3fef1e7c3f642bf3e973aa7868e81b49d7cfa7841`。执行 `node scripts/bench/composition-desktop-build.mjs --revision=lock` 前后均运行 `npm run distro:digests:check`，均通过。按上文带检查入口的原生命令构建，frontendDist 使用 `../../../artifacts/adr5-c6/desktop-lock`，identifier 仍为 `app.tano.cold-start-bench.c6`，构建显示大块与未使用的 Interrupted 变体警告。副本 `matrix9.exe` SHA256 为 `81d857328faacdcb1870cc180af3a0cea2ab3c0e1ca2ff046fe83798ca8ad1d9`。

- `node scripts/bench/benchmark-desktop-cold-start.mjs --exe artifacts/adr5-c6/matrix9.exe --identifier app.tano.cold-start-bench.c6 --label lock --matrix all` 退出 0。[64 组原始样本](c8-desktop-lock.json) SHA256 为 `750e3a2a9072737b2d5fbf0a4c9cd9acd563ad4eee11df6aead8232a1eaad9b8`。按 0–63 复核掩码连续、各组 missing 和 failures 均为空，各自的活动模块集合与 matrix7 一致。文件夹首页、邮件规则和模型网关引擎及面板分别在对应套件启用的 32 项出现，其余 32 项均不出现。掩码 2 实际目录四列及隐藏内部文件通过。掩码 32 真实面板刷新、无配置、监听关闭、签发禁用与退出管理页通过。此矩阵不涉及实际推理、OAuth 或进程级撤权，未重测无插桩冷启动。
- `npx playwright test apps/client/src/distro/composition.browser.spec.mjs -g 'seed review|profile choice' --workers=1` 2/2。Agent 档案提议取消与空白进入种子审阅无授权通过。双窗口冲突、交易等待及提前关窗详见 [D7 复验](seed/final-audit.md)。此次构建固定的是测试开始时的前端，后续并行开发的种子用量与授权改动需另验。

## A3 固定旧清单全量复验

本节修正前文“5 组通过”的范围。前文只核对关键项与快照总数。复验用 `scripts/bench/composition-upgrade.mjs` 对所有键的并集逐条比较，缺项、意外新增和布尔值不同均失败。运行真实浏览器旧版，迁移同一存储内容到新来源，再读已发布档案。旧默认值固定取自 `ae15595881ee407774c9ceb03a9c978082dbd98a` 的 W35 清单（Git blob `9ec34260d074125efe4d8c2439690a80c35348bb`），脚本校验 LF 规范化后的 SHA256。全清单 44 项，排除 5 个只有桌面的模块。复核该提交实际源码的浏览器门控，仅执行服务需要 dev。新 4 项独立映射为基座模型连接常开、模型扩展与会话和 Agent 运行环境跟随旧助手。比较的是启用选择。不代表每个延迟模块已启动或获得授权。

- C0 stable 入口 SHA256 `f6b385640d9fadb0a5fb921da9c4add544de06bed75445a2a82ac0221aad2163`。旧 dev 另从同一提交 `git archive` 导出，临时工作区中八个 npm 包均指向该提交的 packages，Vite 7.3.6 设 `VITE_TANO_CHANNEL=dev` 单独构建，入口 `513b53b620c54570a9e612fdb71a12ba63bc889e55da24a0970319690c470e2a`。新 dev 运行 `node scripts/bench/composition-desktop-build.mjs --plain --revision=a3`，入口 `c37fb94ff30cea6f510fe9049cc4f313c4f71a6d30f411a2c5e5f9aaf836ee22`。
- 执行 `node scripts/bench/composition-upgrade.mjs artifacts/adr5-c6/old-dev artifacts/adr5-c6/plain-a3` 退出 0，同频道 **215/215**。把第一参数改为 C0 stable 生产资产目录，退出 1，跨频道 **210/215**。所有场景均进入编辑器，无重复引导，旧偏好键原样保留，禁用样本仍有禁用标记。稳定版未开放的 `tano.execution` 在新版开发频道全部变为启用。当前迁移用新频道计算旧快照，未能还原旧频道。未验证该项导致实际命令调用。**跨频道无损升级未通过。**
- 表中数字为已发布快照的实际值，1 为开，0 为关。两种旧频道迁移后的实际值逐项相同。旧 dev 的预期与实测相同，旧 stable 唯一不同的预期是执行服务五列均为 0。

| 模块 | 已有会话 | 空偏好 | 手动开关 | 禁用中文输入 | 停用旧文件夹首页 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `tano.workspace` | 1 | 1 | 1 | 1 | 1 |
| `tano.editor.markdown` | 1 | 1 | 1 | 1 | 1 |
| `tano.editor.chinese-input` | 1 | 1 | 1 | 0 | 1 |
| `tano.plans` | 1 | 1 | 0 | 1 | 1 |
| `tano.graph` | 1 | 1 | 1 | 1 | 1 |
| `tano.models` | 1 | 1 | 1 | 1 | 1 |
| `tano.models-extensions` | 1 | 1 | 0 | 1 | 1 |
| `tano.session` | 1 | 1 | 0 | 1 | 1 |
| `tano.agent-harness` | 1 | 1 | 0 | 1 | 1 |
| `tano.assistant` | 1 | 1 | 0 | 1 | 1 |
| `tano.templates` | 1 | 1 | 0 | 1 | 1 |
| `tano.plugins` | 1 | 1 | 1 | 1 | 1 |
| `tano.data-tables` | 1 | 1 | 1 | 1 | 1 |
| `tano.folder-home` | 1 | 1 | 1 | 1 | 0 |
| `tano.attachments` | 1 | 1 | 1 | 1 | 1 |
| `tano.objects` | 1 | 1 | 1 | 1 | 1 |
| `tano.execution` | 1 | 1 | 1 | 1 | 1 |
| `tano.suggestions` | 1 | 1 | 1 | 1 | 1 |
| `tano.import` | 1 | 1 | 1 | 1 | 1 |
| `presentation-preview` | 1 | 1 | 1 | 1 | 1 |
| `word-preview` | 1 | 1 | 1 | 1 | 1 |
| `import-source-markdown` | 1 | 1 | 1 | 1 | 1 |
| `import-source-evernote` | 1 | 1 | 1 | 1 | 1 |
| `import-source-documents` | 1 | 1 | 1 | 1 | 1 |
| `import-source-accounts` | 1 | 1 | 1 | 1 | 1 |
| `import-source-siyuan` | 1 | 1 | 1 | 1 | 1 |
| `excalidraw` | 0 | 0 | 0 | 0 | 0 |
| `typeset` | 0 | 0 | 0 | 0 | 0 |
| `mind-map` | 0 | 0 | 0 | 0 | 0 |
| `periodic-notes` | 0 | 0 | 0 | 0 | 0 |
| `charts` | 0 | 0 | 0 | 0 | 0 |
| `zotero-citations` | 0 | 0 | 0 | 0 | 0 |
| `agent.chat` | 0 | 0 | 0 | 0 | 0 |
| `kanban` | 0 | 0 | 0 | 0 | 0 |
| `task-insights` | 0 | 0 | 0 | 0 | 0 |
| `github-importer` | 0 | 0 | 0 | 0 | 0 |
| `daily-report` | 0 | 0 | 0 | 0 | 0 |
| `theme-paper` | 0 | 0 | 0 | 0 | 0 |
| `theme-tide` | 0 | 0 | 0 | 0 | 0 |
| `theme-contrast` | 0 | 0 | 0 | 0 | 0 |
| `theme-layouts` | 0 | 0 | 0 | 0 | 0 |
| `material-icon-theme` | 0 | 0 | 0 | 0 | 0 |
| `vscode-icons` | 0 | 0 | 0 | 0 | 0 |

## A3 执行服务确认修复

本节覆盖前节跨频道失败的最终状态。旧版可保存单项偏好，未可靠保存旧频道。新客户端若检测到旧用户且执行服务开关不明确，首次启动先显示一次确认页，不加载执行服务且不发布新档案。焦点在“保持停用”。只有用户通过真实界面选择“继续启用执行服务”才将该项写成开。此前明确设置为开或关时直接保留，不恢复凭据或运行任务授权。保存前重新核对旧偏好和快照。初始化失败时进入启动恢复，避免退回会打开执行服务的开发版默认值。原生启动可先展示确认页，无须在隐藏窗口等待用户。

2026-12-18 Windows 11，沿用上文两个旧版生产入口和命令，替换目标为 `node scripts/bench/composition-desktop-build.mjs --plain --revision=a3-review` 生成的 `artifacts/adr5-c6/plain-a3-review`。入口 SHA256 `2a3f1dfd7f129c39ffcef55a26c40c6fd0ea3bcdd16b93c15bab55fea659be7c`。桌面切换恢复文案的后补翻译未包含在此构建。

| 旧版来源 | 同一组 5 个旧会话 | 另测显式开和关 | 升级后执行服务 |
| --- | ---: | ---: | --- |
| 0.22.1 dev | 215/215 | 86/86 | 前五组点选继续启用，另两组按旧偏好，无需提示 |
| 0.22.1 stable | 215/215 | 不适用 | 前五组点选保持停用 |

两次命令均退出 0。前五组其余 42 项与上表相同，新增显式开、关两个样本等同已有会话，仅按各自旧开关设置执行服务。Playwright 根据已核验的旧入口模拟用户选择，产品不自行推断旧频道。所有需确认的样本都检查默认焦点，并用网页脚本点击启用按钮验证合成事件无法提交。两组空偏好均在选择前刷新，重新显示确认页。迁移后打开编辑器，未再次出现引导。此项为浏览器实测，不推断 WebView2 跨版本升级、真实断电或原生撤权的结果。

`npm run typecheck -w @tano/client`、`npm run i18n:check`、`npm run boundary:check`、`npm run structure:check` 通过，`npm test -- apps/client/src/start.test.ts packages/workbench/src/composition packages/workbench/src/i18n` 10 个文件 53 项通过。

## 升级确认修复后的全量浏览器组合

运行 `npx playwright test apps/client/src/distro/composition.browser.spec.mjs --workers=1 --output=artifacts/adr5-c6/browser-final-results`。Windows 11，2026-12-18，基线仍为 ae15595 加开发工作树，Vite 开发服务器，关闭 HMR。一次运行 **46/46** 通过，退出 0，6.6 分钟。包含 5 种语言首次引导，32 种组合的启动和重启，手动停用提供方及依赖恢复，未完成的 Worker 启动保护，Agent 不能代用户批准提议，清空套件，桌面专用套件的导入导出，多套件首页恢复，逐模块停启后演示文件保持不变，文件夹 Worker 的布局授权撤销，以及空白产品审阅种子不授予模型权限。此组与上一节两次生产构建迁移检查分开统计。

日志 `artifacts/adr5-c6/browser-final.log` SHA256 `c60c24429689df85c0b07645ac89f8c76e664b7f18b5ad363761a39be4f66854`。运行中和结束时抽核脚本及相关代码 SHA256 前 12 位一致，分别为 `composition.browser.spec.mjs 340672089a1c`、`composable.ts e6182ca13001`、`upgrade-review.ts b8da1c9eeff2`、`composition/session.ts b8e5e0a77b96`。后续安装集锁内验证改动不在此轮范围。
