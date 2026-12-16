# P7 A 组迁移报告

## 迁移前审计

基线为本地 dev 的 13acb13。原工作区有未提交的日报建目录修复、检查器与文档更新，独立工作树不携带这些改动。以下记录在修改四个示例前写入。

四者均为 Plugin V2 1.0.0，缺 engines.tano、platforms、activationEvents、服务与助手声明，清单未进入发行版。README 均以手动导入为主。仓库代码沿用 Apache-2.0。第三方许可按锁文件安装包复核，不引入外部看板实现。

| 模块 | 权限与能力 | 界面 | 测试、文档与许可 |
| --- | --- | --- | --- |
| kanban | objects.read/write 与 ui 有实际用途。读 event.checkable，按 hash 更新，但忽略旧 task、status 和审阅锁，只写 completed 与私有 kanbanLane。plans.agenda 只读且限日期，无法替代全量任务读写。 | Vue 侧栏支持拖放和键盘，颜色固定为浅色，紧凑设置未消费，无沙箱语义树。 | 无单测和独立类型检查。文档明确排除旧任务。缺 Vue 3.5.43 及其运行时 MIT 声明。 |
| task-insights | objects.read、ui 足够。统计按 event 分页，状态与旧看板耦合，重复打包图表引擎。 | React 自绘 Canvas，颜色固定，无语义树。需要可选图表缺席时仍能筛选。 | 有分页、并发和包测试。README、验收与许可清单绑定 Chart.js 和颜色库，保留 React、React DOM、Scheduler 的 MIT 文本。 |
| github-importer | connections 限 api.github.com，documents.write 创建，documents.read 打开。无 import.source。需防止服务替调用者使用私有凭据。 | 宿主表单已有预览确认，缺浏览器演示限制说明，仓库名允许点路径。 | 有模拟连接与创建失败测试，测试深层导入 SDK。缺类型检查与来源契约说明。无第三方运行依赖。 |
| daily-report | objects.read、documents.read/write 用于查询和新建。仅有独立授权的自动化，前台为空，父目录未保证。 | 无本地提示或可调用的前台入口。 | 有分页与唯一文件名单测，缺类型检查、异常分页和前台覆盖。README 仅说明在线运行。无第三方运行依赖。 |

## 交付结果

四个 ID 保持不变，版本升至 1.1.0，最低 Tano 版本为 0.20.0。均为 `origin: factory`、`domain: sandboxed`、`optional: true`、`enabledByDefault: false`。SDK 已覆盖对象、文档、服务连接、隔离视图和自动化，均不需要受信执行域或新宿主特性。市场沿用发行版清单派生的开关。按本分支清单实际条目计数，沙箱模块从 15 增至 19。摘要文件另外收录 agent.suite 种子，不能用其键数作为市场数量。

| 模块与规范 JSON 字节数 | requires、权限及理由 | provides 与助手 | 停用与恢复 |
| --- | --- | --- | --- |
| [看板](../../examples/plugins/kanban/README.md) · 112,564 | objects.read 查询和复核，objects.write 创建和按 hash 更新，ui 渲染 Vue 侧栏 | tano.service.kanban.lane。create_task、move_task 为 write，@board 提供卡片摘要 | 撤下侧栏和订阅。重启从工作区对象及偏好重建。 |
| [统计](../../examples/plugins/task-insights/README.md) · 303,691 | objects.read 分页查询，ui 渲染 React 视图。可选 tano.service.charts.render | tano.service.task-insights.distribution。task_summary 为 read，@progress 提供计数 | 清理定时器、订阅和视图。重新启用复位筛选。图表服务缺席时刷新只保留数字、筛选和表格。 |
| [GitHub](../../examples/plugins/github-importer/README.md) · 12,136 | connections 通过 api.github.com 读取议题，documents.write 创建，documents.read 打开。可选 import.pipeline 读取文件句柄 | tano.service.github-importer.import.source。preview_issue 为 external，@issue 提供预览标题与目标路径 | 撤回来源和预览。文档保留，重启须重新预览，凭据仍由宿主管理。 |
| [日报](../../examples/plugins/daily-report/README.md) · 15,547 | objects.read、documents.read 查询引用，documents.write 供在线后台新建文件 | tano.service.daily-report.format。generate_report 为 read，@daily 提供草稿 | 前台停用后撤下预览，再启用重读。已有文件和所有者单独授权的后台任务不随前台开关删除或停用。 |

### 变更位置与设计取舍

- 四个 `examples/plugins/<id>/` 下的清单、Worker、模型、测试和 README，以及看板和统计的 ui 与第三方声明。日报共享生成逻辑由 automation.ts 调用，创建缺失目录。旧版示例包 daily-report-1.0.0.tano-plugin.json 保持原样，发行版使用 1.1.0。
- `package.json` 和 `scripts/plugin/build-factory.mjs` 提供四个 plugin:<id> 入口。构建复用 buildPlugin 与 verifyPlugin，写入 `packages/workbench/src/plugins/<id>/{manifest.json,bundle.tano-plugin.json}`。typecheck:plugins 在类型检查后重建并只读比较四份产物。`packages/workbench/src/kernel-host/factory/` 中的 distro-manifest.ts 声明懒加载和固定摘要，distro-digests.json 由 npm run distro:digests 生成。
- 看板使用 @tano/protocol 的 isActionableTask、isPlanCompleted、withPlanStatus。旧 task 可读，新增为 event + checkable。迁移旧列时只在显式移动中改写 status 与 completed，保留其他字段。显示基线与重读 hash 不符时拒绝移动。侧栏切换器实测未唤醒 onView，故仅看板在用户启用后使用 onStartup。其他三个按需激活。
- 统计仅向图表服务发送标签、计数与渲染选项，SVG 通过受限 data URL 作为图片显示。使用状态按钮筛选，原先直接点击柱形的操作不再提供。根目录的 Chart.js 仍为 charts 所需。
- GitHub 来源支持 describe / convert。向导的扩展入口只能选择文件，因此接受单份不超过 24 KiB 的 .github-issue.json，不把用户的连接借给服务调用者。原连接入口仍须先预览再确认新建，读取失败不自动重试。
- 看板和统计声明 web、desktop-local、desktop-online、mobile。GitHub 和日报声明前三者。web 同时覆盖演示与在线产品，桌面本地和演示支持日报前台预览，后台仅限具备自动化服务并独立授权的在线工作区。
- 验收修改位于 `packages/workbench/src/plugins/kernel/factory-examples.test.ts`、`tests/fixtures/`、`tests/e2e/plugins/`、`tests/e2e/workbench/factory-modules-browser.spec.mjs`。同步调整共享的 `scripts/plugin/plugin-native-smoke.mjs` 调用和 `docs/plugins/plugins.md`。市场数量断言已有动态计算，本次增加按 ID 断言默认关闭。修正周期笔记用例写死的主工作树路径，并让发行版用例读取 TANO_PLUGIN_TEST_URL。

## 验收记录

- 2026-12-15，Windows。四个示例和热替换测试共 6 个文件、17 项通过。四包分别通过真实内核 stage → install 热替换。脚本在用户副本加入可见通知，随后注入延时异常，四次均在 observe 阶段失败并保留上一版，卸载后撤回。SDK、执行器与审批使用测试替身，未调用真实模型。
- npm run typecheck:plugins、npm run distro:digests:check、npm run boundary:check、npm run structure:check 均通过。按本次指定范围未跑 docs:check、全量检查或原生测试。
- 独立端口 43957 上的 Edge 浏览器演示通过全部 8 个内置分区相关用例，包括四个新模块、typeset、periodic-notes、zotero-citations 和发行版开关回归。首轮使用 1440 × 940 视口和真实市场开关，未覆盖下文的工作区副本授权场景。停用和重启前后比较文件路径、摘要及对象，未发现意外变动。
- AUTP 通过宿主 query 定位并 inspect 节点。看板卡片和统计摘要使用 Level 2 提供者，GitHub「读取并预览」及日报「刷新日报预览」使用宿主声明式节点。后两者复用宿主标题和操作，不增加自定义 ui 权限。演示覆盖看板拖放与键盘、统计 108 项分页与图表降级、议题文件预览与确认导入、日报只读刷新。浅色、深色、theme-paper 配色截图保存在本地 `artifacts/plugins/<id>/`。

## 2026-12-16 浏览器回归复核

本轮修正测试，产品的授权、任务读写与导入实现保持不变。

| 场景 | 复现与归因 | 新的验证 |
| --- | --- | --- |
| 日报后台授权 | 测试选错安装对象。首项为 `presentation-preview`。用 `daily-report` 安装时，宿主启用随发行版提供的固定包，提交后台审批前它已获前台信任。 | 用独立工作区副本 `fixture-daily-report`，按 ID 查找。未确认权限时不可保存。确认后核对任务入口和规则摘要，验证前台在保存前、保存后及撤销 Webhook 后都未获授权且未运行。 |
| 看板拖放 | 测试的落点超出视口。原用例操作新建卡片，在 1280 × 720 下落点纵坐标约 724，未触发拖动，任务仍是 `todo`。 | 滚动到两栏均可见后真实拖放，检查 `doing`、`done` 和完成标记。另建只有 `kanbanLane: doing`、无 `status` 的可勾选事件，验证初次打开与重启均在进行中且属性不变。按上箭头移动后才写入 `status: todo`，移除旧字段并保留优先级。 |
| 导航与详情 | 测试插件与出厂看板同 ID。实际详情是内置插件，按既有规则无需单独授权，不存在列表挤出。 | 在导入界面安装独立的 `fixture-kanban`，验证工作区副本先未获授权，点击「授权此版本运行」后才获授权。保留刷新、隐藏插件入口和卸载后的导航检查。内置开关辅助函数只观察授权状态。 |
| GitHub 快照 | 演示工作区初始化与取样时序冲突。差异的 15 行对应「浏览器模拟」这一个 Agent 成员及其对象文件，启用 GitHub 前就可观察到该成员。 | 等待成员出现后建立基线。无效目标预览、停用、重启、离线文件预览均核对文件路径、摘要和全部对象。确认导入后检查目标 Markdown 文件。 |

在 Windows Edge 上使用仓库默认配置运行以下命令，三个文件分别通过 21、8、2 项，共 31 项，耗时 2.9 分钟，无跳过。另用 `--repeat-each=3` 重复 GitHub 和看板两项，6 次均通过。范围限于 `codex/p7-a`，不包含集成分支。

```sh
npx playwright test -c tests/e2e/playwright.config.mjs tests/e2e/plugins/plugin-browser.spec.mjs tests/e2e/workbench/navigation-browser.spec.mjs tests/e2e/plugins/factory-import-browser.spec.mjs --output=artifacts/p7-review/full
```

## 已知限制与后续建议

未接入真实 GitHub 凭据或运行线上调度，连接与后台创建仅用模拟数据验证。未验证原生或移动端。看板最多显示 100 张卡片，统计与日报只查询可完成事件，未迁移的旧 task 不计入二者。建议后续为计划模块提供跨日期、带基线的任务能力，补齐侧栏按需唤醒，并为导入管线增加独立的交互式连接入口。
