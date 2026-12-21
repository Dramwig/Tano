# C6–C8 与 A1–A4、A7 组合独立复核

2026-12-18 07:16，Windows，工作树基于 `ae15595`。按 [ADR 0005](../../composable-product.md) 复核组合作者的应用与工作台代码、[组合样本](../c6-composition.md)、[提供方](../c8-providers.md)和[文件夹首页](../c8-folder-home.md)。未修改被审代码。本人参与原生档案、激活和助手分离，相关原生测试仅作旁证，独立意见见[原生边界复核](activation-audit.md)。共享工作树仍有并行修改，本文不认证最终发布修订。

## 本次独立复验

下列 Vitest 首轮 9 文件 29 项、次轮 6 文件 29 项通过。Playwright 首次因 43897 占用未开始用例，端口释放后原命令重试，单进程 4/4 通过，用时 36.1 秒。验证手动停用必需提供方后等待、恢复跟随套件后激活，导入桌面独有套件后标记缺席并往返，记住多套件首页再刷新，以及目录 Worker 更换、撤销和恢复。

```powershell
npm test -- packages/workbench/src/composition packages/workbench/src/kernel-host/factory/composition.test.ts packages/distro-docs/src/kernel-host/factory/suites.test.ts packages/workspace/src/files/folder-home apps/client/src/distro/GeneratedModules.test.ts scripts/check/l2-domains.test.mjs
npm test -- packages/workspace/src/workspace/distro/recommendations.test.ts packages/protocol/src/manifest-schema.test.ts packages/distro-docs/src/plans/sync/providers.test.ts packages/distro-docs/src/mail/distro/contribution.test.ts packages/distro-docs/src/assistant/distro/contribution.test.ts packages/workbench/src/kernel-host/factory/distro-manifest-schema.test.ts
npx playwright test apps/client/src/distro/composition.browser.spec.mjs --workers=1 --grep "manual provider shutdown|a desktop-only suite|folder view|multi-suite profile" --output="artifacts/composition-audit-$([guid]::NewGuid().ToString())"
```

复算 [C6 绑定后](../c6-desktop-leases.json)、[C8](../c8-desktop.json)、[C8 互斥后](../c8-desktop-lock.json) 的 samples。三份各含 0–63 且无重复，missing 和 failures 均为空。空选择到达 blank，其他到达 root。独立按位比对工作区、编辑器、harness、模型网关、邮件规则、Git 的活动状态，后两份进一步比对每组活动集合相同以及目录、网关面板各随套件出现 32 次。后两份 SHA-256 分别为 `cffa92f4a06ab71258da18536d72fbc3d2c950c4f0f9729eae699615964eb2d3`、`750e3a2a9072737b2d5fbf0a4c9cd9acd563ad4eee11df6aead8232a1eaad9b8`。这是原始样本复算，未将其计作重新启动 192 个窗口。

## 逐条结论

| 条目 | 实证与判断 | 未闭环项目 |
| --- | --- | --- |
| C6 / D9、D11 | suites.ts 构建产品层套件，composition.ts 从产品清单按来源、升级快照和手动项解析，按必需能力迭代消除不可用依赖。profiles.ts 预览票据一次性使用，提交前复核档案、摘要与上下文，发布前暂存读回，失败调用恢复。approval.ts 要求可信点击 | 提案审批和组合变更有局部证据。下述 A3 的升级全集及运行会话恢复缺口阻止签署无损切换 |
| C7 / D10–D13 | dev 入口分支在准备工作区适配器前读取档案，空白时不准备适配器。推荐规则限定 16 KiB、50 个模块、理由 500 字符，按工作区 UUID 和内容摘要记忽略，换工作区清除旧提示，只有预览操作可提议启用。命令搜索不注册业务命令，Plugin V2 桥保留 activationHints | .eml 与 .table.json 的解析测试使用示例清单。未见真实关闭对应模块后在桌面打开两类文件、通过审批加载并继续打开原资源的完整证据。discovery.ts 的建议按钮只调用 propose，未直接重放原导航。未知资源只显示文字提示。推荐规则缺真实不同工作区的信任、忽略和更新全链验证 |
| C8 / D4 | 独立 boundary:check 为 L2 0 文件、0 边、0 域对。目录 Worker 替换与恢复实测通过，受信渲染器依然保留目录权限、排序执行和导航。计划、邮件与模型提供方有测试及产品调用点。以 ADR 最低的生产路径和至少一项替换为界，有支持证据 | 目录布局采用手写候选。不能计作自主生成、跨代改进、整套目录权限下沉或全部连接真实验证。旧移动和独立窗口保留兼容方案 |
| A1 | 按组合记录最后无插桩表逐组重新取中位数，10 组完全一致。浏览器空白 252/236 ms，写作 759/641 ms，对照 844/684 ms。桌面空白 760 ms，写作单测 1269 ms，交错 1424 对 1546 ms。同机配对满足 10% | 浏览器第一轮与桌面交错高于历史绝对参考线。样本限列出的无插桩修订。掩码 0 证明入口和未加载业务模块，未直接监测整个新用户引导期间的文件夹选择器及系统监听端口 |
| A2 | 32 组浏览器见实施记录，桌面 64 组原始样本复算通过。今日独立复跑必需提供方等待/恢复、桌面不可用套件及多首页重启。组合矩阵支持所测修订 | 未在同一最终构建重跑全部浏览器、桌面矩阵。仅凭无失败不能证明每项可选服务的降级语义 |
| A3 | 旧版脚本五个浏览器情景、并发与取消、过期预览、冲突保留和失败恢复有证据。profiles.ts 正确限制回滚为已提交祖先 | 见下方三个问题。当前不能断言 0.22.1 全部平台的实际启用集合相同、真实断电后恢复或活跃任务无损 |
| A4 | composition.browser.spec.mjs 对当轮 active 或 deferred 且非插件宿主的项逐个停启，核对贡献点和文档字节。另有 [A5 级联证据](a5.md) | 该循环未逐个覆盖未选中的模块、桌面专属项及每一个独立设置、AUTP、工具、后台任务、旧 IPC、旧引用和重启后持久业务数据。不能将贡献点清空推及上述全部维度 |
| A7 | parseCompositionSelection 只允许版本、发行版、套件、模块布尔值和受限首页标识。导出从选择重新构造。未知模块和缺席套件保留，工作区推荐不自动授权。桌面套件往返实测通过。文档、目录、包边界检查通过 | 未单独重跑全套 npm run check。全量结果应由协调者合并同修订的命令和原生证据。跨平台文件冲突、符号链接、已有用户数据全部组合仍无穷举证明 |

## A3 需补证或修复

1. **旧集合对比不充分。** apps/client/src/distro/composable.ts 把当前 tanoWorkbenchDistroManifest 当成 legacy，再为拆分出的助手项和邮件规则作映射。scripts/bench/composition-upgrade.mjs 从旧应用产生真实存储，迁入后只断言选取的键和旧偏好，未导出旧窗口逐模块实际状态并对映射后的全部新状态作双向差集。套件测试的期望也从当前清单推导。建议冻结旧版平台、功能开关、有效启用集和迁移映射，另测桌面空偏好、显式停用、已有会话与沙箱历史组合。
2. **恢复范围小于“切换前状态”。** composable.ts 只上报文件工作区名，beforeSwitch 判断 store.busy、flush，startSwitch 会 leaveWorkspace。若后续激活或发布失败，session.ts 尝试恢复模块，afterSwitch 仅在非原生模式主动初始化。未见该路径保存并重新打开原桌面目录、定位原标签、逐项处理 SSH、推理、同步和在途任务的逻辑。建议注入真实离开后失败，分别核对文件、标签、连接恢复或明确提示。
3. **通知取消后的收敛。** session.ts 的 synchronize 收到其他窗口已发布的变更后，若 beforeSwitch 拒绝，仅将错误写入 error。当前路径未见任务完成后自动重试同一 head 的逻辑。需验证“另一窗口已提交，本窗口草稿阻止，随后解决草稿，无后续发布”时最终版本及运行模块一致。浏览器共享存储冲突测试和原生 CAS 单测不足以单独覆盖这个情形。
