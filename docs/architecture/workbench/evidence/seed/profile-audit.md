# D7 组合档案与种子安装交界复核

2026-12-18，Windows，共享工作树基线 `ae15595` 加未提交版本。仅独立静态审计其他作者的组合档案、种子安装与内核恢复代码。没有执行真实模型请求、修改存储、运行测试或改动被审实现。以下为代码可以推导的路径，未复现利用或证明实际用户数据受损。路径中 `composition/`、`seed/` 相对 `packages/workbench/src/`。

**判定**　暂不签署 D7.1、D7.2、D7.5、D7.6 的统一提交和整体回退。以下问题可用本地固定候选、故障注入和两个独立窗口推进，不需要新的模型调用。

## 优先修复

1. **启动与组合预览认定已审批安装的条件不同。** `seed/repository.ts:42–96,188–217` 中，预览要求用户包摘要、`$profile[id].digest` 和 `$commits` 指向的同摘要批准或回退记录。启动逐版本校验内容，但仅在已有 `$profile[id]` 时检查其一致性，不要求相应已提交审批证据。`packages/kernel/src/modules/manager.ts:223–298` 仍按历史头执行阶段检查、特权标志和绑定核验，而不会读取种子提交记录。`apps/client/src/distro/CompositionRoot.vue:64–78` 又从可见安装项提取 excluded。若只丢失一条 lineage，原包可能不再出现在组合预览，档案显式停用随之失去约束，重启仍可能加载它。这不是已证实的任意代码注入，私有正文入口另有已提交检查和独立授权。建议共用一套安装收据验证，对缺失、错配或损坏的记录隔离并展示恢复提示。负测分别删除单个 lineage、单个提交引用和单个版本指针，断言未激活、无特权句柄且可恢复。
2. **同一设备有两条版本链。** `composition/profiles.ts:139–231` 的版本只持有档案选择与升级快照。回退复制旧 profiles 并产生新版本。生成包的摘要、启用位及历史在 `seed/repository.ts:100–160` 的同源全局模块记录中，安装/回退不会产生档案版本。`composition/approval.ts` 明示仅存偏好，`composition/session.ts:160–188` 的实际切换遍历发行版模块。`kernel-host/factory/composition.ts:193–211` 仅附加当前安装引用。故档案 A 使用 v1、B 安装 v2 后，回退到 A 没有恢复 v1 的持久依据。建议本机档案修订绑定已提交摘要、选择和安装事务标识，回退时验证旧包和本次审批，拒绝后两端保持原状。继续禁止将代码、设备授权或密钥写入可移植导出。
3. **回退缺少当前作用域的独立确认。** `seed/lineage.ts:103–127` 回退复制旧批准事件，未更新其中的 profileRevision。普通回退限制能力名称，但未像新安装分支 131–178 一样与当前版本比较范围并单独确认扩大的 config。特权工具链有重复评测和独立确认，内核也会重新走 authorize，不能据此宣称回退自动获得真实凭据。`seed/repository.ts:137–155` 的 toggle 检查摘要和特权位，但不检查 excluded 即可修改全局禁用集合。当前档案的排除遮罩仍在，其他档案却可能看到已启用状态。建议回退审批绑定当前档案、前后摘要、能力差异和预算，启用与档案停用冲突时先重新预览，区分本档案选择和设备级操作。
4. **共享锁没有消除过时快照。** `composition/profiles.ts:207–234` 在取得独占锁之前执行 prepare。`apps/client/src/distro/composable.ts:91–97` 只在原预览有安装项时重读种子记录。锁内重算使用 `session.setInstallations` 的缓存，激活后仅复核清单摘要。若从零安装项开始，在确认与获得锁之间另一窗口提交首个包且通知延迟，批准内容可能不再对应当前安装集。种子侧 `seed/index.ts:94–100` 在审批前后读原生档案头，最终 save 同步复核本窗口状态和模块原始值，不具备跨进程联合 CAS。建议锁内无条件核实安装修订，发布前比较固定审批输入并对恢复操作执行同等检查。在屏蔽变更事件的窗口中覆盖空集合到首次安装、审批后档案跨进程变化和观察期中断。

## 已有保护与真实阻塞

- 人与 Agent 提议复用 `CompositionSession.apply`、冻结票据和受信确认界面。未发布修订不可作为回退目标，条件发布冲突保留候选，失败尝试恢复上一组合。种子历史、选择与提交标记可在单次 localStorage 写入时一并发布。单个存储内的保证不能证明两条链已统一。
- [既有同源互斥复验](final-audit.md)检查了共享 Web Locks 的 Chromium 双窗口等待和关窗。该证据由原作者提供，此次没有重跑。仍缺独立 WebView 进程间、掉电后联合恢复和带生成版本的整档案回退实测。
- 真实外部模型预算、授权邮箱及独立留出评测属于 B/C 的另行验收条件。它们不妨碍上述 D7 本地修复与复验。没有把原生网关、聊天、传输或本人参与的生成消费模块纳入本次独审。

## 第 4 项修复后的开发复验

本节由审计者转入开发后记录，不作为独立签署。上文“没有执行测试或改动被审实现”仅适用于最初的静态复核。2026-12-18 07:43，在共享工作树上完成该项的本地修复。

- 桌面和浏览器的组合运行环境提供 `readInstallations`。在构建审批票据、拿到共用锁后激活之前、激活后发布前分别读取真实安装记录，包含空集合。安装修订和已批准引用共同计算 SHA-256，票据保存摘要，不向可移植档案写入包源码或审批证据。安装变化时仅在新预览获批后继续。若激活期间变化，即使列表仍为空，也恢复之前的组合且不发布。
- `npx playwright test packages/workbench/src/composition/profiles.browser.spec.mjs --workers=1 --output=artifacts/adr5-profile-joint` 连续两轮 4/4。新负例在两个 Chromium 窗口取消订阅，先生成零个安装项的票据，再让另一个窗口持锁暂存完整的测试包。档案提交等待，另一窗口完成首个安装，旧提交返回 stale，激活次数为零且没有档案头。重新预览含 test.pair，提交成功。旧场景继续覆盖两个并发发布、未配置种子读取器的独立宿主以及关窗释放锁。
- `npm test -- packages/workbench/src/composition` 07:40 一次及 07:43 连续三次各 3 文件 11/11，包含激活后版本变化与排队恢复警告重试。`npm run typecheck -w @tano/client` 通过。早于本改动开始的全量轮次日志 `adr5-final8.log` 在源码更改期间出现两项失败，分别缺少新增票据摘要和重试未见修订 2，独立定向复跑未复现。不能由此宣布全量轮次通过。初次 `distro:api:check` 报告新增接口待更新，已通知负责其余交界变更的主实现者合并核验。
- 在共享 Web Locks 的受支持入口中关闭了本项的空快照和延迟通知缺口。未覆盖独立进程、绕过共同锁的直接写入或掉电。此项不解决第 1–3 项，后续变更须单独验收。

## 07:53 版复审与独立故障注入

2026-12-18 07:54 起，Windows，基线 ae15595 加当前工作树。SHA-256 前 12 位分别为 `apps/client/src/distro/seed-profiles.ts` 5DBB776425B0、`packages/workbench/src/seed/repository.ts` 2A2796EF02C6、`composition/profiles.ts` D1857DD77F2B、`composition/session.ts` 958BBAAC592C。此次仅追加报告。档案安装索引、收据、重置和回退为其他作者实现，第 4 项因本人参与开发仅列交叉复验。

**首轮结论需更新。** 当前按档案修订持有设备级 branch 映射与安装包指针。回退同时采用所选历史修订的分支映射，切回另一个档案可避开已放弃的后继分支。缺失归档不会自动引入无作用域的全局包。组合预览从验证后的包清单生成当前版本能力，手动回退核对当前父版本、范围和预算。安装前、拿锁后和激活后再次核验安装修订。失效档案不能重置。上述进展有明确测试边界，仍保留下列问题。

- `npm test -- packages/workbench/src/composition apps/client/src/distro/seed-profiles.test.ts packages/workbench/src/seed` 10 文件 52/52。包括两个档案历史分支、拒绝回退、伪造展示权限、存储失败及源版本变化。日志位于本机 TEMP 的 `adr-d7-reaudit.log`。
- `npx playwright test packages/workbench/src/composition/profiles.browser.spec.mjs --workers=1 --output=artifacts/adr5-profile-reaudit` 4/4，含无通知且旧票据为零安装项。日志 `adr-d7-reaudit-browser.log`。测试窗口共享 Web Locks，未证明独立进程或断电一致性。
- 额外启动 Vite 与全新 Chromium 页面，导入实际 `seed-profiles.ts`、`seed/repository.ts` 和内核包规范化函数。Storage 仅使用本次页面内的 Map，不访问真实存储。使用 Web Locks、`parseSandboxPackage` 生成的空 Worker 测试包 test.pair v1 和实算 SHA-256。以下观察属于故障注入，不代表普通沙箱能编辑宿主存储。

| 场景 | 观察与判定 |
| --- | --- |
| 活动档案有 branch 但缺少对应 modules，调用 resetSeed | profile.current 和 verify 均为 true 仍抛“缺少种子历史版本”。恢复先读取已损坏的引用，无法完成重置。应保留原始引用和可读取的存储项，在受信恢复路径绕开损坏的引用解析。verify 为 false 时返回“档案已失效”，符合预期 |
| 保存前删除审批收据的 profileRevision | 先写入 id、digest、decision=approved、time、当前 revision，调用 repo.prepare，随后仅删除 profileRevision 并 save(history)。提交成功，$commits 包含该收据。若将版本改为 other 则被拒绝。应在有档案的提交中要求精确匹配当前版本并绑定原始收据，兼容读取旧历史与批准新提交分开处理 |
| 已提交后删除整条批准收据 | 再开仓库后目标历史长度为 0，损坏前完整记录保留在 damaged 备份中。恢复原始记录并设置 excluded 后尝试停用再启用，第二步被拒，符合预期 |
| 设备已有 A、B 两档案，当前 A，无本地 branch 索引 | 切换 B 报“档案缺少安装索引，不能自动选择其他版本”。未误选全局包，但需处理旧档案迁移或明确恢复路径，此处只验证缺索引输入 |

在修复缺失收据版本和损坏档案无法重置之前，不签署完整 D7 恢复与审批一致性。以上问题可独立于真实模型在本地复测。

## 07:58 三项修复独立复验

2026-12-18，Windows。复验时 `seed-profiles.ts` SHA-256 前 12 位为 9367E62D7192，`seed/repository.ts` 为 049B57797C00。复用上节的 Vite、Chromium、同一内存 Storage 故障注入和真实 Web Locks。原三项负例已经关闭，本节取代上节对这三项的阻塞判定。

| 项目 | 复验结果 |
| --- | --- |
| 缺少归档与损坏引用 | 有 branch 且缺少 modules 的活动档案可重置。另构造指向不存在版本的原始 @ 引用，失效档案请求被拒，全部存储条目未改变。有效档案可完成重置，备份保留原始 @ 引用，新头仅含空提交列表 |
| 过时或不完整的收据 | prepare 后删除 profileRevision 被拒且未写提交标记。prepare 前已缺少此字段、prepare 后只改变时间两种情况也被拒，均要求重新预览。未改变且绑定当前档案的对照收据通过 |
| 无索引旧设备的其他档案 | 已有 A、B 档案，无 branch，另在全局键放入有效的已批准测试包。切换至 B 的预览返回 0 个安装项，实际暂存的 B 安装头为 `{}`，原全局记录逐字节保留。旧档案未继承归属未知的包或其授权 |

另按名称选择 `apps/client/src/distro/seed-profiles.test.ts` 中缺档案键和损坏引用重置两项，2/2 通过，其余两项未选。此轮只复测上述三项，未改变跨进程、掉电或完整 D7 的验收范围。
