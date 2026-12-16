# 任务统计

## 给用户

在「市场 → 插件 → 内置插件」启用「任务统计」。

打开「任务统计」，按名称或描述搜索，勾选是否包含归档，再应用筛选。使用状态按钮筛选明细。启用「图表代码块」后刷新可查看柱形图。

objects.read 分页查询，ui 绘制隔离页面。停用后撤回视图和事件订阅，不改任务。重新启用时复位筛选。

### 已知限制

统计可完成的 event，旧 task 迁移后才计入。最多读取 1,000 项或 40 页，每种状态预览 20 项。图表服务缺席或返回异常时保留数字与表格。

## 给开发者

requires 为上述权限和可选 `tano.service.charts.render`。只传状态计数与标签，SVG 以图片显示。provides 为纯函数 `tano.service.task-insights.distribution`，传 counts 三元组返回柱形图 spec。助手 task_summary 与 @progress 提供只读统计，AUTP 支持刷新和筛选。React 许可见 [第三方声明](THIRD_PARTY_NOTICES.txt)。

接口的 JSON Schema 见 [manifest.json](manifest.json)。agent.suite 可签出沙箱副本，修改 Worker 后预检、审批并热替换。观察期失败时保留旧版。源文件改动后在仓库根目录执行以下命令。

```sh
npm run plugin:task-insights
npm run distro:digests
npx vitest run examples/plugins/task-insights/
npm run typecheck:plugins
```
