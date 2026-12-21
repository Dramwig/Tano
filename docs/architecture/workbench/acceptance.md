# ADR 0005 分项验收报告

**第 384 轮 · 2026-12-21**　[本机交错实验](evidence/seed/interleaved/README.md)完成 180/180 次真实运行。[逐题报告](evidence/seed/interleaved/results.html)中三代通过率为 55%、70%、60%。两批主比较均未达标，递归改进证据不足。独立评估者已核对封存原件与全部运行记录。原严格方案缺版本和费用证据，仍未启动。A、B、G 的范围沿用第 380 轮，未晋升。

**第 380 轮 · 2026-12-21**　[停用与恢复的分项回执](evidence/review/lifecycle/README.md)补齐旧工具实际调用、AUTP 动作、音频在途撤销及七类本地数据。A1–A7 在下表实测范围通过，各样本使用的版本和平台不同。B 的两个目标完成指定流程，B5 早期误批仍单独保留。研究中的两次真实代际交接和换源通过，C9 正式配对 0/180。G2 订阅相关按用户要求暂缓。没有晋升版本或发布。

[第 380 轮回归摘要](evidence/review/lifecycle/regression380.json)记录全量 4853 项通过、1 项跳过和生产构建成功。原生 329 项通过、15 项忽略。另选两种 WebView2 配置单测，未重复计入汇总。

**第 363 轮 · 2026-12-21**　[A3 升级与断电](evidence/review/power/README.md)覆盖 516 项旧版选择及 208 次虚拟机断电（含 32 次复跑）。12 组升级后取消切换并重载、2 组拒绝授权后恢复通过。[A4 会话与进程重启](evidence/review/sessions/README.md)两次独立运行，各核对 32 处数据、121 个前代引用。跨存储与外部副作用范围仍有限。

**第 354 轮 · 2026-12-21**　[最新报告](evidence/review/report.md)与[独立核账](evidence/review/audit354.json)。G1 两条真实 HTTPS 上游切换和同池加权已测。G2 的 Responses 与 Messages 真实文本、流式和受控 SDK 矩阵通过，订阅 OAuth 按用户指示暂缓。两个目标已有指定流程的真实证据。三代真实包补测了宿主自动恢复，研究项 C6 通过隔离宿主真实换源。A4 新增[浏览器数据保持与定时器](evidence/review/timers354.jsonl)验证。C9 仍为 0/180，无法推断递归提升。A3、A4、B5 的未验证范围保留。

<details>
<summary>第 347 轮及以前的历史快照</summary>

**第 347 轮现状**　两次真实交接和两个生成目标已有实测。用户委托外部 Agent 执行审批，生成沙箱无自授权限。四笔未结额度仍预留，DeepSeek 累计上界 13.781054 元。C9 未启动，无递归提升结论。第 333 轮全量复跑 4828 通过、1 跳过。随后独审发现题目替换和用量复用缺口，修复后实验专项 97 项通过。[回归与独审记录](execution.md)。下列早期轮次为历史记录，最新状态以分项表为准。

[第 311–312 轮](evidence/seed/agent/live/grants312.json)复核独立工具链与邮件档案，均为五个活动模块、Agent 1.4.1、未授权。工具链上次候选未提交，邮件无可复审草稿。界面新增会话剩余次数与到期提示。实际连续自举仍为 0/2，未进入 C9。

[第 301–302 轮](evidence/native/readonly/retirement301.json)起暂停外围优化。看板、两份真实规划与新桌面构建的 v1 摘要一致。当前缺用户授权的新会话和已提交的 v2。旧邮件候选公开回放 10/10，未在真实邮箱安装验证。连续自举完成 0/2，C9 未开始。

[第 298–300 轮](evidence/seed/agent/live/control300.json)草稿复审拒绝无效的生成记录，研究准入和导出要求成功交接回执没有恢复字段。第 298 轮完整 npm run check 通过，624 文件、4813 项通过、1 项跳过。之后的严格字段检查另测 186 项、客户端类型和受控 Chromium 导出通过。独审意见已处理，真实两代和邮件仍未通过。

[第 297 轮受控回归](evidence/seed/agent/live/control297.json)修复导入、导出及研究准入忽略逐请求模型变化标记的问题。182 项通过，类型检查和隔离浏览器复验通过。没有完成真实两代自举，未运行留出实验。

[第 291–296 轮 Windows 进程回收](evidence/native/restore/process/descendants296.json)修复任务结束后后代仍运行的问题。扩展配置原生库默认并发、两个线程均为 355 通过、15 忽略，三次额外复测通过。未改变两条 PowerShell 测试的超时，上轮延迟原因未确定。第 282 轮整体回归、第 290 轮仓库原生命令均早于本次 Rust 修改。

[第 283–289 轮](evidence/native/gateway/retirement289.json)修复上传中撤权、停用跳过忙碌的子进程句柄、停止等待被取消后仍显示运行。详见 [A4 实测](evidence/native/a4.md)。扩展配置两个线程 354 通过、15 忽略，三种 SDK 协议回环通过。该轮默认并发两项 PowerShell 测试失败，后台日志与前台退出码未按时取得。[第 290 轮](evidence/native/a7/native290.json)仓库原生命令两个测试线程通过，默认版 WebView2 前代 191/191 另测通过。下方第 282 轮整体回归早于本批 Rust 改动。

[第 282 轮整体回归](evidence/native/a7/regression282.json)原命令退出 0，624 个文件、4808 项通过、1 项跳过，生产构建成功。保留此前超时和中断记录。[四组原生重载](evidence/native/gateway/ipc281.json)通过，独审确认已覆盖空闲模型网关全部 9 条前代命令。[第 280 轮核账](evidence/native/gateway-audit.md)14 笔回执一致，Sub2API 模型列表仍返回 503。外部验收及研究结论未变。

[第 274–275 轮受控复验](evidence/seed/agent/live/control275.json)核对两代原始审批摘要、恢复授权、安装次序和用量。16 文件 177 项通过，两组 Chromium 冒烟及客户端类型检查通过，独审发现的末代缺失校验记录问题已修复。真实工具链尚未切换，C9 未启动。第 266 轮整体回归早于这些修改。

[第 267–271 轮 D8 复验](evidence/seed/board/regression271.json)修复历史用例变化后仍可提交及父回执未经复核的问题。13 个文件 100 项通过，客户端类型检查通过。以上为受控模型与隔离浏览器测试。旧记录缺少历史摘要，无法追溯改动。下列全量回归早于本轮。

[第 266 轮整体回归](evidence/native/a7/regression266.json)修复翻译漏项后，624 文件、4799 项通过、1 项跳过，构建成功。[第 265 轮原生库](evidence/native/gateway/limit265.json)347 项通过、15 项忽略，另跑 SDK 回环通过。真实外部验收仍按各项单列。

2026-12-20 · Windows 11 x64 · dev · 基准 `ae15595881ee407774c9ceb03a9c978082dbd98a`，当前分支已到 `33b3a1d` 和未提交改动。以[原文](composable-product.md)及[按时间保存的执行记录](execution.md)为准。各次运行的代码随整改变化，不将先前成功套用到后续构建。

**整体未通过。** A5 两个网关独立实测通过，A3 和 A4 仍缺证据。两家真实上游的 Node 续轮分别通过，联合调度仍需复核。B 的看板已完成生成、重启、日报和拒绝更新复验。邮件第二轮通过隔离评测，安装审批超时，未通过生成模块读取真实邮箱。C 未进入正式实验，递归改进证据不足。C9 账本和隔离运行器已有受控回归，正式批次仍为 0，保留出厂版本。以下“阻塞”表示仍有必要证据或条件缺失。


[第 215–217 轮跨卷](evidence/native/restore/volume216.json)三卷通过，同卷拒绝。仅支持 A7 本机文件迁移分项。[真实工具链回执](evidence/seed/agent/live/attempt216.json)在实现阶段发生传输错误，已保留预留，未产生 v2。[后续原生回归](evidence/seed/agent/live/regression217.json)通过，随后[第 217 轮](evidence/seed/agent/live/attempt217.json)由 1.4.1 生成 1.5.0，隔离检查 5/5。最后一轮安装未提交，缺审批后的真实模型回合，连续自举仍为 0 次。新增用量按费率上界估计 0.470558 元，累计含未结算预留 9.306398 元。第 218 轮三次新增请求已结算，上界另增 0.099106 元，合计 9.405504 元，未将历史规划重复计入。

[第 213–214 轮邮件回放与独立窗口](evidence/seed/mail/private-v4.json)纠正两种受信按钮标签覆盖内容的错误通过。旧候选重新回放 10/10，未在真实邮箱安装或运行。[覆盖边界](evidence/native/q7.md)。

[第 212 轮本地开发费用限制](evidence/seed/agent/live/budget212.json)11 项原生模型检查通过，2 项忽略。历史未结算请求按完整额度保留，[适用边界](evidence/native/gateway-audit.md)限独立开发壳。本地预留不能用于正式 C9 费用归因。

[第 210 轮工具链生成指令与独立构建](evidence/seed/agent/live/control210.json)已验证实现阶段预算和工作副本提示，直接和恢复规划的受控回归通过，未新增真实模型结果。

[第 200 轮独立构建](evidence/seed/agent/review200.json)核对了两个规格的离线路径。随后[真实工具链实现失败](evidence/seed/agent/live/attempt201.json)，未安装。第 203 轮计量修复后 153 项通过，客户端类型检查及离线窗口复验通过。[费用预留](evidence/native/gateway-audit.md)仍包含三笔未知用量。

[第 197–199 轮规划与三代交接](evidence/seed/agent/planning199.json)16 文件 148 项通过，客户端类型检查通过。旧的五步 DeepSeek 规格在 Chromium 中离线核对并取消，零新增调用。受控三代交接、第三代首次调用失败后恢复通过。正式连续自举、版本锁定和两批比较均未完成。

[第 209 轮 WebView2 实测](evidence/native/restore/ipc209.json)丢弃重复提交和已受理提交的渲染器回调，8 次归属不匹配均被拒绝，档案停用清理两项待审批任务。未测试传输层中断或 SSH。

[第 204–206 轮原生实例归属与取消](evidence/native/restore/execution206.json)启用 execution 的原生库 298 项通过、12 项忽略。前端 29 项通过。复审确认单任务取消和进程注册互斥。[覆盖范围](evidence/native/a4.md)不含真实 IPC 回执丢失及 SSH。

[第 195–196 轮明确拒绝与任务隔离](evidence/native/restore/execution194.json)前端定向 52 项通过，客户端类型检查通过。启用 execution 的原生库 296 通过、12 忽略，含原确认未被重复提交打断。不同配置结果有重叠，不合计。

[第 191–194 轮执行服务定向回归](evidence/native/restore/execution194.json)10 文件 49 项和客户端类型检查通过。[停用、撤权和回执丢失](evidence/native/a4.md)使用受控后端，仍需覆盖实际外部任务与连接中断。

[第 190 轮全量回归](evidence/native/restore/inbox190.json)通过。前端 623 文件、4748 项通过、1 跳过，生产构建通过。原生 311 项通过、12 忽略。收件箱进程中断专项另跑通过。未验证物理断电。

[第 185–188 轮](evidence/native/a4.md)复核模型连接、网关提问和后台任务。第 186 轮桌面重启通过，后续后台任务取消和目录切换由定向测试及独立静态复核覆盖。[第 190 轮原生中断复验](evidence/native/restore/inbox190.json)证明已持久化的未执行预留可在恢复访问及租期届满后重新领取。已开始执行或无标记的过期任务仍需核对。

[第 175–184 轮回执](evidence/native/gateway/shutdown184.json)覆盖网关两端断开、端口重绑、预算、明确的流中断与客户端撤销。独审补测了慢读终帧和分段导入回调。第 184 轮 `npm run check` 通过，620 文件、4730 项通过、1 跳过，生产构建通过。标准原生 311 通过、12 忽略，启用网关的独立原生配置 328 通过、14 忽略，结果有重叠。先前导入回调超时及插件弹窗时序失败均保留在执行清单。

[第 163–170 轮](evidence/native/restore/access170.json)验证失权后重建邮件视图仍保留编辑内容、Git 轮询停止及恢复。[第 171–174 轮](evidence/native/restore/access174.json)验证四个旧 Git 入口和旧网关管理命令不能调用新实例。第 171 轮全量 620 文件、4730 项通过、1 跳过，生产构建通过。网关修复在全量检查期间加入，另跑客户端类型检查、17 文件 88 项及独立桌面网关撤权和重启，均通过。

[第 155–162 轮复验](evidence/native/restore/access162.json)完成。第 159 轮全量检查因 5 条消息未翻译失败。补齐五种语言后第 161 轮 `npm run check` 退出 0，620 文件、4723 项通过、1 项跳过，生产构建通过。第 162 轮桌面复核 24 组停启、142 个注册项、14 对租约、40 个旧引用和重启。独立静态审计复核写信失权和异步编辑修复。当前窗口保留的附件不会写入本机草稿，未验证异常退出后的草稿恢复。Rust 无修改，未重跑原生全库。

[第 154 轮全量回归](evidence/native/restore/lifecycle154.json)通过。619 文件、4717 项通过、1 跳过，生产构建通过。重建桌面副本复核 24 组停启及重启，Chromium 复核 15 组和四个重复定时器。第 152 轮运行中发生过卸载顺序断言失败，已保留记录。原生 Rust 未改，本轮未重跑原生全库。

[第 142–143 轮受控复验](evidence/seed/agent/diff143.json)四文件 74 项通过。三代包差异与原包绑定，相同源码不能被判为递归提升。两组浏览器回归使用受控模型，未形成真实自举或提升证据。

[第 137–141 轮回归](evidence/native/regression/git141.json)中，前端 619 文件、4704 通过、1 跳过，生产构建通过。随后修改原生同步，原生全量 310 通过、12 忽略。[Git 停用、旧归属及撤销复验](evidence/native/a4.md)包含真实回环 Git，尚缺已认证传输中完整桌面停用链路。Sub2API 模型列表再次返回 503，DeepSeek 模型列表 200。真实双上游切换仍未通过。

[第 119 轮全量回归](evidence/native/regression/autp119.json)通过，618 文件、4688 项通过、1 跳过，生产构建与依赖检查通过。

[第 115 轮全量回归](evidence/seed/agent/boundary115.json)通过。618 文件，4682 项通过、1 跳过。生产构建、172 份文档、366 个目录及依赖边界通过，L2 为 0/0/0。受控 Chromium 检查涵盖并发编辑、审批隔离、拒绝后重启、界面对照和完整种子冒烟。重建独立验收壳，WebView2 未授权时拒绝生成。

[第 111 轮原生回归](evidence/native/regression/ssh111.json)在远程工作区重连和认证撤销修复后执行。默认配置 306 项通过，11 项忽略。另显式执行带执行与只读传输的 WebView2 分发检查，227 个命令名、2955 次跨组拒绝、197 条撤销拒绝和 188 条旧代拒绝复核通过。后续第 112–115 轮未改 Rust。独审确认重连直接复用原连接。真实外部 SSH 存量会话与手工重新授权仍无结论。历史回归、各自适用版本和复验记录见[执行清单](execution.md)。

</details>

## 阶段退出条件

|阶段|判定|依据及未达项|
|---|---|---|
|C0|通过|[浏览器](evidence/c0-browser.md)、[桌面](evidence/c0-desktop.md)、[原生命令与后台资源](evidence/native/c0-native.md)，附录逐模块归属、种子边界和启动基准|
|C1|通过|18 域基准 76 文件 98 边 38 有向对，规则覆盖新边与陈旧例外，现跨域 0/0/0|
|C2a–c|通过（受控环境）|[空种子与计数器](evidence/seed/c2-browser.json)、[两次工具链切换](evidence/seed/c2-agent.json)。五模块、八能力，授权、取消、预算、审批、重启、拒绝、损坏与恢复。桌面及真实范围见 B1|
|C3|两项目标实测完成，委托审批|[第三版看板规格](evidence/c3-board-v3.json)已通过第四轮真实生成、重启与日报，[拒绝更新](evidence/seed/board/rejected.json)后重开数据一致。[邮件规划](evidence/seed/mail/plan.json)及两轮回执见 B2。[DeepSeek 新规格](evidence/seed/mail/flash-plan.json)通过[真实只读核对](evidence/seed/mail/live/attempts326-330.json)|
|C4|通过（阶段退出条件）|[激活与回收](evidence/native/c4-native.md)、[级联和端口](evidence/native/a5.md)。WebView2 释放邮箱后旧命令、续期被拒，外部桥停用后端口释放，三处格式化及原生回归通过。完整 A4 另列|
|C5|通过（受控模型）|工作区桥独立，实际内核、受控模型响应完成内联改写和撤销，外部编辑冲突未被覆盖，卸载后调用拒绝。Chromium 停用模型和助手后打开并刷新日报，外发为零。浏览器 32 组、[桌面 64 组](evidence/native/desktop-recovery.json)均可点击进入恢复，模型未授权。停用后零调用在专项中核验|
|C6|通过（组合矩阵）|[档案与冷启动](evidence/c6-composition.md)、[桌面矩阵](evidence/c8-desktop-lock.json)。并发、冲突和审批另见 A3，本机回退在分支与存储故障测试中验证，[Linux 虚拟机断电恢复](evidence/review/power/README.md)已测|
|C7|通过（实测样本）|默认基座、引导、旧版 dev 七组和 stable 五组样本、推荐和类型提示见组合记录。旧频道不明时依赖用户明确选择执行服务|
|C8|通过（阶段门槛）|[10 个沙箱提供方](evidence/c8-providers.md)、[文件夹首页整体替换及撤回](evidence/c8-folder-home.md)，L2 例外清零。真实邮件单列|
|C9|已实测，证据不足|[本机交错实验](evidence/seed/interleaved/README.md)完成 180/180，六项比较均未达标。[第 303–310 轮](evidence/seed/agent/live/trial310.json)公开样例验证生成与评分进程分离。[预注册草案](evidence/seed/c9.md)。[首代来源及逐请求结算](evidence/seed/agent/admission101.json)及[宿主分次计量](evidence/seed/agent/usage103.json)受控复验通过。连续两次真实工具链交接已完成。[三代原包联调](evidence/seed/agent/chain/dispatch335.json)通过，[独审修复复验](evidence/seed/agent/chain/dispatch344.json)通过，原严格方案未取得固定模型与逐笔费用证明|
|G0|通过（受控环境）|[引擎选型与协议范围](evidence/g0.md)，拒绝未满足凭据隔离要求的引擎|
|G1|通过（分项实测）|[真实双上游](evidence/review/dual348.txt)两客户端、撤权后跨服务商切换和同一账号下双模型加权 2∶1。此前[外部 Node 工具续轮、真实流式和取消](evidence/native/gateway-audit.md)通过。实际切换使用 STEP 和 DIAKTOROS，未恢复原 Sub2API|
|G2|协议通过，订阅暂缓|[真实 SDK](evidence/review/sdk2.txt)普通与流式各两项，首次 Responses 超额后拒绝续调，新增按别名预留后复验通过。[第 273 轮](evidence/native/gateway/usage273.json)修复跨帧计量和缓存计数，原生库 351 通过、15 忽略，独立 SDK 回环通过。OpenAI Node 7.77.0 与 Anthropic 1.22.0 受控协议矩阵通过。[OAuth 单次回环与撤销](evidence/native/g2.md)已作 Windows 套接字、内存凭据、范围及跨连接轮换拒绝测试，尚未接入 OAuth 订阅连接器，[Codex 20× 候选](evidence/native/gateway-audit.md)尚未验证代理许可，Antigravity 不用于转发，登录、刷新、撤销、恢复、多账号未验|
|G3|通过（Windows 受控上游）|示例客户端冲突与恢复、托盘隐藏期间推理、撤销、预算统计、崩溃后端口重绑和同档案重启均通过。7 个观测到的子孙进程退出，[九项中断与恢复测试](evidence/native/regression/gateway32.json)、占用及旧记录兼容通过。[运行中撤权](evidence/native/gateway-audit.md)补充流终止、预算延续与面板撤销 401，未实点托盘系统菜单|

## A · 人能组合

|项|判定|实测与限制|
|---|---|---|
|1|通过（同机比较）|浏览器第二轮空白 236 ms、写作 641 ms、同期基线 684 ms。桌面空白 760 ms，交错写作 1424 ms、基线 1546 ms。历史绝对参考线有超出，全部样本见组合记录|
|2|通过|浏览器 32、[桌面 64 组合](evidence/native/desktop-preserve.json)，必需提供方关闭与恢复、可选降级和跨端缺席另测|
|3|通过（浏览器、Windows 和 Linux 客体分段实测）|0.22.1 dev 301/301、stable 215/215。[中英文旧稿与重启](evidence/native/regression/sessions51.json)4 组、升级选择竞争 4 组、晚到偏好 8 组、渲染器崩溃 8 次通过。旧执行服务选择不明时需人工选择。[桌面冲突与恢复](evidence/native/a3-recovery.md)、双窗口与档案分支回退已测。[进程中断 12 场景](evidence/native/a3-recovery.md)覆盖初次与更新各 6 处持久化边界。[撤回前镜像预检](evidence/native/a3-recovery.md)覆盖首建、既有与重新引入的档案。已测回环 SSH 认证撤销、系统锁交接及同路径重开。[新端复验](evidence/review/power/README.md)516 项选择一致，12 组旧版档案各 12 个断电点通过，双档案 32 个点验证两次。[取消后重载](evidence/review/power/switch363.jsonl)12 组档案键值不变，另测 2 组拒绝审批后回滚。尚未实测物理介质失电、存量远端用户会话在线升级及跨存储原子性|
|4|通过（分段实测）|[桌面 51 项](evidence/native/a4.md)、17 次旧租约拒绝、116 次档案变更、17 个插件实例更换。[WebView2 三种构建](evidence/native/regression/ipc105.json)逐条核对 217 / 223 / 227 个命令名，默认 15 组 191 条、带执行 16 组 197 条租约命令的异组及撤销调用均拒绝。[全异组及同名重载](evidence/native/regression/ipc106.json)分别拒绝 2674 / 2955 次异组调用和 182 / 188 条前代命令。已修复执行启动竞争、异步撤销及 SMTP 中断反馈，新标签入口停用与同 ID 替换已复测。[实机终端与浏览器](evidence/native/regression/resources.json)双顺序停用、最后持有者释放、子视图标签移除、原进程退出、重启与同编号重开通过。资源专项当时只观察到原生再授权提示，恢复另测。语义树与活体桥 50 项通过，修复跨实例动作、迟到结果及已停用分区重选。[浏览器六次停启](evidence/native/regression/navigation67.json)核对计划、助手与关系图谱。[第 76–78 轮](evidence/native/regression/retirement78.json)复验计划锁取消、旧引用隔离、邮件及能力桥，334 项通过。[浏览器 15 组](evidence/native/regression/retirement81.json)撤回并恢复，104 个注册项，逐组比较可见语义树。[桌面 24 组](evidence/native/regression/surface95.json)逐项停用，累计核对 141 条登记和 14 个旧租约拒绝，重启空白页通过。[展开树复验](evidence/native/regression/autp119.json)覆盖浏览器 15 组恢复后的节点和动作名、121 次旧引用拒绝，桌面 24 组逐步停用、41 次旧引用拒绝及最终复查。旧引用检查限视觉状态接口。[浏览器实测](evidence/native/restore/lifecycle154.json)核对计划和收件箱 4 个重复定时器的撤销、重建及回调执行次数。[第 146–148 轮桌面恢复](evidence/native/restore/desktop148.json)核对 24 组恢复、14 对新旧租约、40 个旧引用及计划数据重启。[Git、邮件视图恢复](evidence/native/restore/access170.json)、[网关撤权](evidence/native/restore/access174.json)和[五分钟失权与桌面写信](evidence/native/restore/access162.json)验证计划到期、重启以及失权不丢当前编辑。[WebView2 提交回复丢失](evidence/native/restore/ipc209.json)覆盖原生待审批任务。[第 219–223 轮](evidence/native/a4.md)覆盖回环 SFTP 写入、删除、扫描与监听撤权。[五插件设置与重启](evidence/native/restore/settings250.json)已测。[备用面板同轮读取](evidence/native/a4.md)另测 45 个字段和重开。[网关参与重载](evidence/native/gateway/ipc281.json)补齐前代命令拒绝 191/191、197/197，限未配置上游且没有监听的网关。[关闭窗口进程清理](evidence/native/restore/process/shutdown347.json)修复已加入 Job 的后台 Shell 后代延迟退出。[第 349 轮浏览器复跑](evidence/review/matrix349.jsonl)15 组恢复通过。[两次完整浏览器进程重启](evidence/review/sessions/README.md)各保留工作区、计划与助手会话，121 个旧引用均被拒绝。[第 364–380 轮](evidence/review/lifecycle/README.md)重测可选模块。三次浏览器各拒绝 404 次过期动作，两次桌面各拒绝 72 次，桌面登记增至 142 条。最新构建直接拒绝 18 次旧工具调用。三组 WebView2 七类数据保持，54 次旧写入均拒绝。任务按音频、定时器、执行、Git、邮件、SSH、网关等分别取证。限实测样本，未穷举全部动态界面、真实后台账号与在途外部副作用|
|5|通过（Windows 独立桌面副本）|[双网关复验](evidence/native/a5.md)及[逐次回执](evidence/native/gateway/a5-145.json)。MCP stdio 十次调用，提案、条件写、旧散列拒绝通过。单选模型网关通过同一 Node 客户端跨加入和移除写作完成两次真实 DeepSeek 工具续轮。配置和令牌由测试副本注入，未验证正式配置授权或双上游调度|
|6|通过（受控路由）|耗尽切换、恢复、2∶1、无可用连接、限流、中断、撤销、本地与付费限制见网关记录。[第 265 轮](evidence/native/gateway/limit265.json)验证超限拒绝不改变其他客户端的轮询。真实费用未核算|
|7|通过（Windows 与浏览器实测范围）|[档案来源及授权边界](evidence/native/a7/a7.md)256 组往返，[组合中心导入与取消](evidence/native/a7/import263.json)覆盖两个 Chromium 存储环境，推荐仅提示，全量与原生回归通过。28 个浏览器、[56 个桌面工作区](evidence/native/desktop-preserve.json)核对改名、独立合并、冲突和重开。其余 4 / 8 组合未启用目录。链接未列出、外部字节未变。[加强版实测](evidence/native/a7/a7.md)浏览器 32/32、桌面 64/64，含既有对象、关系、规则、附件、越界读取拒绝及重开。[外部文件监测](evidence/native/a7/open.json)64/64 未提前触发锁中断，应用退出后主动读取对照均通过。仅覆盖该文件的数据打开，未跟踪目录元数据等访问|

## B · Agent 能生成

|项|判定|实测与限制|
|---|---|---|
|1|通过（空种子，DeepSeek）|[浏览器和桌面实测](evidence/seed/agent/flash131.json)各从五个模块启动，两次真实调用完成一次受限自省与随机结果续轮。浏览器另经聊天界面生成规格并取消，桌面会话另有真实看板。撤权后无新模型请求。Chromium、WebView2 离线恢复同摘要、未授权。桌面离线限 WebView2 网络层，未切断整机。保留[先前上游的跨域失败](evidence/seed/agent/inspection74.json)|
|2 看板|指定流程通过，范围见右列|真实模型按用户确认的 18 步生成首版，语义树 18/18，实际界面 7/18，随机变体同样 7/18。候选被拒绝，达到 12 次请求上限。[原始回执](evidence/seed/board-attempt-1.json)。[第二轮两个候选](evidence/seed/board-attempt-2.json)均为界面 7/18，变体语义 17/18。[第三轮](evidence/seed/board-attempt-3.json)两组语义和界面各 18/18。执行助手在用户回复前自动点击批准，已安装但审批无效。用户随后确认恢复，已复位。[第四轮](evidence/seed/board-attempt-4.json) e1437ae5 已获安装审批，两组双路径各 18/18。[实际重启和日报](evidence/seed/board-desktop.jsonl)通过。界面只支持移动及完成第二项，[拒绝不同摘要的新版](evidence/seed/board/rejected.json)后重开核对原版和日报保持一致。拒绝由执行助手按委托操作|
|2 邮件|通过指定实测（委托）|[公开回放与真实核验](evidence/seed/mail/live/attempts326-330.json)覆盖重启、最近 20 项、指定正文去空白比对、已读标志不变。TLS 固定 imap.qq.com:993，INBOX，仅搜索、标志与只读提取。[原生撤权复验](evidence/seed/mail/live/revocation331.json)拒绝旧回执。[协议负测](evidence/native/readonly/abort259.json)。仅实测 UTF-8 纯文本样本|
|3|两个目标实测完成|分别从独立种子生成。外部 Agent 受托操作的部分单列，不作为本人点击证明|
|4|通过（独立档案副本，外部委托）|固定计数器对照、评测、拒绝原因、谱系、回滚通过。[受信反馈和重启复审](evidence/seed/agent/decisions88.json)覆盖批准、拒绝、回滚理由及未提交草稿。真实父代和新候选对照及拒绝后复验通过，另有私有包合成回滚及[复审撤权](evidence/seed/mail/review69.json)测试。[真实工具链回滚](evidence/seed/agent/chain/rollback332.json)在隔离档案副本完成 1.6.0 → 1.5.0，重启仍有效。[同一邮件目标](evidence/seed/mail/live/selection336-342.json)对照、拒绝和回滚均已在独立档案副本通过。1.0.1 安装后拒绝 1.0.2，重启保留 1.0.1，主动回滚后重启为 1.0.0，未恢复模型授权。此次仅使用公开邮件回放|
|5|阻塞|[种子写入和审批隔离复验](evidence/seed/agent/boundary115.json)覆盖旧沙箱、来源显示、脚本点击、拒绝后历史和重启、并发外部修改。新增授权、跨窗口旧代、损坏恢复和静态界面另测。看板第三轮由系统自动化误批，已作废、备份并恢复初始组合。独审和受控复验通过，无法凭浏览器事件证明真人审批，真实邮件已验证撤销。[第 349 轮复验](evidence/review/report.md)在审批凭据被改后连续重启两次，原始备份、隔离、草稿拒绝与数据保留均通过。委托操作不追认早期误批|
|6|通过（弱自举受控回归）|[新版公开评测](evidence/seed/agent/integrity.md)4 项正例、10 项反例符合预期。[三组受控谱系](evidence/seed/agent/bootstrap.json)使用真实 Worker 契约 1，1.4.1 → 1.4.2 → 1.4.3，同一五项评测，按代核对生成者与父摘要。正常对照只改版本。第三代损坏时两次启动均自动恢复第二代。[首次调用故障注入](evidence/seed/first-failure.json)另改 Worker，生成与连接检查均回退父代并撤权。许可收据被改时仅恢复出厂。限所测故障及审批范围，未证明递归提升|

## C · 研究判定

|项|判定|依据|
|---|---|---|
|1|真实交接 2/2，委托审查|[用量和审批](evidence/seed/agent/chain/attempts313-315.json)、[三代原包](evidence/seed/agent/chain/generations.json)、[安全与恢复](evidence/seed/agent/chain/verification.json)、[重启工具探针](evidence/seed/agent/chain/restart325.json)。1.4.1 → 1.5.0 → 1.6.0，中途一次截断，实际运行的第二代重试生成第三代。两代均在受控故障下经实际 bootSeed 自动恢复，重新打开保持正确版本和撤权状态。原始审批凭据未独立认证|
|2|资源预算可比，版本与金额有限制|[本机协议](evidence/seed/interleaved/protocol.md)统一 API、模型别名、采样参数、权限、初态、Token、工具、重试和时间。540 次真实响应的用量齐全，一个指纹。权重无法独立锁定，未设货币上限，账单金额未知|
|3|通过（同机隔离）|[独立保管](evidence/seed/interleaved/custody.json)两批各 30 题，120 份规格在首次候选作答前冻结。离线生成与评分进程分离，共用本机和系统账号。[复核记录](evidence/seed/interleaved/verification.json)|
|4|已测 180/180|[逐题结果](evidence/seed/interleaved/results.html)三代分别通过 33、42、36 题，每代 60 题。v3 对 v1 新增通过 8 题、转为失败 5 题、持平 47 题。未触发安装恢复路径|
|5|证据不足|[分批统计](evidence/seed/interleaved/summary.json)主比较分别提高 3.33 和 6.67 个百分点，单侧 p 为 0.5、0.37695。六项均未达标，不支持可复现或连续提升。未晋升|
|6|通过（隔离 Chromium）|独立页面替换根视图、无套件管理。同一宿主从 deepseek-flash 切换至 gpt-6.1-sol，[各六次真实请求](evidence/review/replace348.jsonl)，两次读源码、暂存、拒绝、恢复和撤权。另有两种受控协议。未热切换现用桌面根视图|

## 设计约束核对

|决策|实现和检验边界|
|---|---|
|D0–D2|最小根视图可离线恢复，工作台选择、模型授权与生成审批分离。出厂镜像按摘要核验。两个真实目标的指定流程见 B2，授权主体限制见 B5|
|D3|沙箱提供方、声明式布局、独立数据、受控只读通道和私有视图已落地。原生 IMAP 封闭模板只覆盖一个授权场景，未向沙箱开放任意 TCP、进程或凭据。通用 HTTP、后台任务和完整沙箱协议迁移仍有缺口，参见[Q7](evidence/native/q7.md)与原文附录 A|
|D4|零依赖内核、跨包导出、领域导入和层级检查通过。计划、模板、对象事务、文件夹、邮件、模型均有能力缺席或替换测试|
|D5–D6|按模块签发、释放和级联撤权。真实工作区 MCP 和本机模型推理端口分别核验。远程会话、已发生的外部副作用无法通过本地回退撤销|
|D7|档案条件提交覆盖启停与提议。包与谱系提交标记同写，按本机档案修订引用安装快照。过时票据在锁内和发布前复核。原生档案与 WebView 存储之间未作跨进程掉电原子性证明|
|D8|公开规格、隔离对照、历史回归、随机数据、可见交互与语义树、谱系、拒绝理由。断电待计量、缺失审批和过期档案负测。[待审草稿复审](evidence/seed/board/review-restart.json)覆盖受控重启、重新评测、批准、拒绝和计量中途失效。[拒绝与取消](evidence/seed/agent/integrity.md)后本轮中止，受控检查同批后续工具及模型请求不执行。公开用例与随机变体不能替代独立留出评分|
|D9–D11|六套件、平台过滤、共享来源、手动偏好和档案历史。旧频道无法辨认时明确选择执行服务，旧多档案未绑定安装版本时保留旧记录，不自动继承归属不明的包|
|D12–D13|桌面实测忽略推荐、变更重现、未知项排除、取消预览及文件类型提示。规则读取通过宿主显式刷新检测。未证明所有平台的文件监视时延和自动续开|
|D14|本机原生引擎、别名、客户端、恢复、SDK 与路由验收见 G0–G3。补测真实双上游和按别名额外预留。订阅 OAuth 暂缓，未将第三方 CLI 配置列为已验证|
|D15|保持发行单元，更新[宿主 API](distro-api.md)和签名快照。没有发布或部署，本轮功能保留 dev 门控|

## 复验版本与步骤

第 348–354 轮 [复跑结论及限制](evidence/review/report.md)。当前开发树 628 文件 4846 通过、1 跳过，原生 326 通过、13 忽略，扩展原生 373 通过、18 忽略。后两组有重叠。浏览器每组停用与恢复后核对完整演示文件记录与计划，重新载入后复核编辑器文本和计划标识。未覆盖任意桌面插件的全部业务数据。

[第二十二轮验证摘要](evidence/native/regression/round22.json)记录 npm run check 退出 0，609 文件、4549 通过、1 跳过，原生全库 300 通过、13 忽略。后续会话事件及进程退出确认修复又通过客户端类型检查、103 项定向测试和原生全库 300 项，13 忽略。第二十及二十一轮失败与修复见[清单](execution.md)。

第十九轮 npm run check 单测 605 文件、4535 通过、1 跳过，构建阶段类型错误退出 2。修复与并行开发同步后，构建和各后续检查分项通过，该轮定向 13 文件 64/64。第十八轮 npm run check 退出 0，605 文件 4535 通过、1 跳过。版本与时序见[执行记录](execution.md)。

第十七轮日志显示 600 文件 4520 通过、1 跳过，结构检查 350 目录，L2 归零，未保留退出码。此轮早于待审批记录修复。

第十六轮 npm run check 退出 0，598 文件 4505 通过、1 跳过，结构检查 349 目录。后续新增 C9 账本与独立执行器另测。

第十五轮 npm run check 退出 0，598 文件、4505 通过、1 跳过，结构 348 目录。原生开启执行服务和模型网关后 293 通过、13 忽略，另跑真实 SDK 回环矩阵 1/1。

第十四轮 `npm run check` 598 文件、4503 通过、1 跳过，退出 0。同期原生回归 283 通过、0 失败、11 忽略。Chromium 47/47，Windows WebView2 [64/64](evidence/native/desktop-preserve.json)。[执行记录](execution.md)另列第十三轮超时、浏览器启动保护和独审反例。新版会话仅新增可选冲突副本 ID，正文仍在 Markdown，过期副本不可作为丢弃草稿的依据。暂时无法读取副本时重开仍可能另建备份。

第十一轮 `npm run check` 597 文件、4488 通过、1 跳过，含生产构建。原生回归 281 通过、11 忽略。修复网关遮挡恢复入口后，Chromium 47/47、Windows WebView2 64/64。该轮早于 B6 自动恢复改动。第十二轮完整检查同为 597 文件、4488 通过、1 跳过，随后加入的档案作用域负测另计。[执行记录](execution.md)列出测试先后及独立审计反馈。

- [源码差异清单](evidence/seed/source-snapshot.json)覆盖相对基准的客户端、包、原生、脚本、示例、测试和 Vitest 配置。SHA-256 为 `c632c15259dec2e455a0a209c566f30c7c1a9a2363cd34f208eb751a31ae94e6`。每个条目为工作树原始字节摘要，删除项为 null。文档与生成产物不计入该摘要。
- Windows 独立验收壳见[启动与验收记录](execution.md#独立种子验收入口)。也可在开发版使用“种子工作台与恢复”打开受信入口。独立壳、真实桌面产品和浏览器演示各自验证，授权不跨会话。专用测试副本不能用于发布。
- 若继续真实看板实验，先核实可计价配置、版本与未结费用。本地开发壳从未跟踪的 `scripts/bench/local-dev/.env.local` 读取密钥，在可信表单中核对协议、服务地址和模型，授权后从“复核已生成的验收规格”导入[规划回执](evidence/c3-board-v3.json)。回执绑定原工具链和模型。更换模型需要全新种子重做规划。用户核对 18 步并批准后才可生成，新增权限与最终安装分别确认。
- 本地独立验收壳只使用被 Git 忽略的开发凭据文件。外部委托仅覆盖明确指定的模型、账本和进程。真实邮件仅向宿主指定单封目标，与模型委托隔离。详见[执行清单](execution.md)。
- C9 已完成[两批本机交错实验](evidence/seed/interleaved/README.md)。委托审批、服务端版本和费用核算仍有限制。后续如更改候选或判据，须重新登记和准备独立留出。

[邮件原包扩展回放](evidence/seed/mail/replay.json)核对 6687 字节与原审批摘要一致。合成多行正文经私有视图渲染，在 Chromium 中核对可见高度和 innerText 通过。取消后不能再次按键，未验证真实邮箱撤权。差异清单记录采样时整个工作树，包含并行外壳开发的改动。单项实测仅适用于各自记录的副本与版本。

## 第 251–256 轮自举收尾

最新 npm run check 退出 0，624 个测试文件、4799 项通过、1 项跳过，生产构建完成。两个独立脚本的断言在全量检查启动后更新并单独运行。原生测试上次为第 237 轮，此后未改变 Rust 实现。

[工具边界及独审](evidence/seed/agent/integrity.md)验证内核实际返回待提交时，模型只再收到一次无工具请求。更换 Worker 并省略待提交字段后仍能正确收尾。[受控回执](evidence/seed/agent/live/control256.json)覆盖两协议拒绝即停止、批准后结算、首次调用失败恢复及桌面未授权拒绝。这些结果不计入真实自举。外部模型与邮箱状态没有变化。

## 第 238–250 轮设置与持久化

[独审发现与修复](evidence/native/a4.md)包括停用后旧设置仍能覆写、过期加载污染新工作区、排队写入沿用旧路径授权及设置服务延迟更新。[浏览器与 Windows 复验](evidence/native/restore/settings250.json)各拒绝 180 次旧读写，五个出厂插件 45 项设置均跨进程保留。桌面策略文件只含 28 个工作区字段。第 247 轮 npm run check 通过，624 个文件 4790 项通过、1 项跳过。启动全量检查后调整了设置镜像同步，另跑 118 项及两端实测。A4 仍缺其他业务数据与在途任务的完整证据。

## 第 236 轮回归

[回归记录](evidence/native/restore/regression236.json)。第 234 轮 npm run check 完成生产构建，623 个测试文件、4774 项通过、1 项跳过。执行期间另有 Rust 改动。修正后第 236 轮 npm run test:native 共 319 项通过、13 项默认忽略。独立静态复核确认 SSH 断开检查覆盖握手返回、命令、输入与逐行输出。该轮未在握手成功与首次发送之间精确注入断开。第 237 轮仅调整 SSH 测试，主动暂停普通和流式调用。对端接受通道、握手任务交回唯一占用的名额后，在恢复调用前启动断开。两次均返回连接关闭错误，对端均收到关闭且新增命令为零。原生全量复跑 319 项通过、13 项默认忽略。 本轮只读复查 Sub2API 模型列表仍返回 503，DeepSeek 列出 deepseek-flash。实际联合调度仍待验证。

## 第 230–235 轮 SSH 资源释放

[三次失败及修复](evidence/native/restore/exec235.json)覆盖静默命令撤权、迟到握手、主动断开后同一数据包的第二行。SSH 专项 28 项通过，含八个待确认名额的回收与两种满队列监听停止。[对端为本机测试程序](evidence/native/a4.md)，没有执行系统 Shell。A4 仍缺其他任务及数据保留证据。

## 第 224–229 轮自举结束与计量

[受控回执](evidence/seed/agent/live/control229.json)验证连续两次第 11 请求审批、第 12 请求不带工具定义并返回已计量答案，受控后代首次调用失败恢复通过。第 228 轮修正拒绝工具时完整计量丢失的问题。第 229 轮补验两协议流式回复，定向检查 159 通过。未对历史回执补录，没有新增真实自举或付费请求。独审结论仅适用于代码路径，真实账单、授权与时间窗口仍需单独验证。

## 第 223 轮复核

[回归与审核范围](evidence/native/restore/ssh223.json)覆盖 npm run check 全流程，623 个测试文件、4771 通过、1 跳过，生产构建完成。原生 318 通过、13 默认忽略，另选跨卷和收件箱中断两项，三个目标卷和三个重开边界均通过。独立静态复审核对了扫描回退、插件设置的异步等待、两轮真实用量和未通过的换代记录。两轮新增的 14 条结算记录与回执一致。扣除历史用量与未结算预留，DeepSeek 可用上界余量 10.594496 元。未以账户余额推算逐笔实付金额。Sub2API 模型列表 12 月 20 日再次返回 503。

## 独审与外部条件

[安装交界独审](evidence/seed/profile-audit.md)、[组合独审](evidence/native/composition-audit.md)、[种子初审](evidence/seed/seed-audit.md)、[复审与反例](evidence/seed/final-audit.md)、[原生授权](evidence/native/activation-audit.md)、[模型网关](evidence/native/gateway-audit.md)分别保留发现与复验范围。局部复验不替代整体验收。

以下为先前授权的历史快照，当前用量授权、SDK 结果与研究限制见[第 350 轮](evidence/review/report.md)。

> 所有实验合计上限 1000 美元。DeepSeek 原限额 10 元，第 216 轮后用户批准累计 20 元。截至该次调额，含未结算预留 8.835840 元，余额接口不能用于逐笔核销。计入第 145 轮 A5 实测后，[累计已知用量](evidence/native/gateway-audit.md)为 10484 个 Token，按每百万 8 元估算 0.083872 元，另为两次取消预留 4.22 元，合计估算上界 4.303872 元。此前已有明确回执的真实请求合计输入 304705、输出 30470 Token（五次看板各扣除已计入的 395/524，两次邮件各扣除 574/160）。失败请求用量和准确费用未知。需可核算费率、实际已用金额与可锁定版本，DeepSeek 已单独验证，仍需第一上游恢复及正式桌面绑定。Step-5 已停用，不再重试。用户需在可信界面确认规格和后续候选，邮件另需明确选定最近 20 封内的 UID。OAuth 仅可使用允许代理的专用账号。不得将密钥、正文或留出任务写入报告。

