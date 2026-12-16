# 工作区日报

## 给用户

在「市场 → 插件 → 内置插件」启用「工作区日报」。

使用「预览工作区日报」或助手工具生成 Markdown 草稿。桌面本地、浏览器演示只提供前台预览。在线工作区所有者须在支持自动化的宿主安装并授权对应版本，在「插件 → 后台自动化」选择「生成工作区日报」，可手动运行、配置间隔（例如 1440 分钟）或配置 Webhook。启用市场开关不会新建任务。

objects.read 查询任务，documents.read 查询最近文档，documents.write 仅供后台新建。按调度时间 UTC 日期和运行 ID 命名，默认目录为「日报」。结果不确定时先核对文件，避免重复运行。

### 已知限制

列出最多 200 个可完成事件，最近 20 篇文档中排除日报目录，只提供引用，不总结正文。停用前台会撤回预览，重新启用后重读。后台授权独立，需由所有者另行停用，已有文件保留。

## 给开发者

requires 为上述权限，无跨模块依赖。provides 为 `tano.service.daily-report.format`，输入 scheduledAt、tasks（id、completed）、documents（短 ID 数组）与可选 truncated。助手 generate_report、@daily 和宿主预览使用同一只读逻辑。后台入口独立编译，使用 createParents 创建父目录，拒绝越界目录和停滞分页。

接口的 JSON Schema 见 [manifest.json](manifest.json)。agent.suite 可签出沙箱副本，修改 Worker 后预检、审批并热替换。观察期失败时保留旧版。源文件改动后在仓库根目录执行以下命令。

```sh
npm run plugin:daily-report
npm run distro:digests
npx vitest run examples/plugins/daily-report/
npm run typecheck:plugins
```
