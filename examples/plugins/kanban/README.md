# 任务看板

## 给用户

在「市场 → 插件 → 内置插件」启用「任务看板」。

从侧栏或命令「打开任务看板」进入，输入任务名称后按回车。拖放或用卡片的状态菜单换列。显示未归档任务，最多 100 张，超出时请在计划中查看。紧凑显示与默认列可在插件设置中调整。

objects.read 查询和复核任务，objects.write 创建和移动，ui 渲染侧栏。停用撤下侧栏，任务保留，重新启用后重读。

### 已知限制

侧栏切换器不会触发 onView，因此启用后随工作区启动。计划的 plans.agenda 只读且限日期，不能覆盖无日期任务或写入。审阅锁和外部冲突不会自动重试。

## 给开发者

requires 为上述 SDK 权限，无跨模块依赖。provides 为 `tano.service.kanban.lane`，传入 type 与 properties 返回 lane。使用 @tano.page/protocol 的计划判定和完成校验。读取旧 task 与可完成 event，创建 event。优先识别 status，兼容旧 kanbanLane。助手 create_task、move_task 需确认，@board 返回当前卡片摘要。AUTP 提供刷新、新建和移动。

接口的 JSON Schema 见 [manifest.json](manifest.json)。agent.suite 可签出沙箱副本，修改 Worker 后预检、审批并热替换。观察期失败时保留旧版。源文件改动后在仓库根目录执行以下命令。

```sh
npm run plugin:kanban
npm run distro:digests
npx vitest run examples/plugins/kanban/
npm run typecheck:plugins
```
