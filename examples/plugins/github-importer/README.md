# GitHub 议题导入

## 给用户

在「市场 → 插件 → 内置插件」启用「GitHub 议题导入」。

本地桌面或在线工作区在「服务连接与凭据」为本模块配置 https://api.github.com，使用 Authorization Bearer、GET 和 /repos/ 路径。打开「导入 GitHub 议题」，输入 owner/repository 和正整数编号，读取并核对预览，点击「确认创建 Markdown」。同名文件不会被覆盖。

浏览器演示可在工作区导入向导选择「GitHub 议题文件」，导入单个 GitHub API 议题响应（文件名以 .github-issue.json 结尾）。确认前不写入。

connections 仅用于用户发起的 GitHub 请求，密钥由宿主保管。documents.write 新建，documents.read 打开结果。停用撤下来源与预览，已导入的文档保留，重新启用需重新预览。

### 已知限制

演示不提供真实凭据代理。向导接收含 html_url、number、title、body 的单个 JSON，最多 24 KiB。连接模式正文最多 100,000 个 UTF-16 单元。均不下载评论、附件或拉取请求。外部 Markdown 应按不可信内容核对。

## 给开发者

requires 为上述权限及可选 import.pipeline（读取文件句柄）。provides 为 `tano.service.github-importer.import.source`，支持 describe 和 convert。M3 扩展入口使用文件选择器，连接预览继续在宿主表单中进行。助手 preview_issue 标记 external，@issue 仅返回预览标题与路径；保存留给用户明确确认。

接口的 JSON Schema 见 [manifest.json](manifest.json)。agent.suite 可签出沙箱副本，修改 Worker 后预检、审批并热替换。观察期失败时保留旧版。源文件改动后在仓库根目录执行以下命令。

```sh
npm run plugin:github-importer
npm run distro:digests
npx vitest run examples/plugins/github-importer/
npm run typecheck:plugins
```
