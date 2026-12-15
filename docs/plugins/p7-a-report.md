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
