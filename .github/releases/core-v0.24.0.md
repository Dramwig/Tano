# Tano Core 0.24.0

## 桌面统一空间

- 打开应用即可使用个人空间，未挂载文件夹时也能保存空间数据。可在同一文件树中添加或移除多个本地文件夹。
- 挂载文件夹时不再创建或更新项目内的 `.tano/`。挂载标识、文件索引和空间元数据保存在本机应用数据目录，Markdown 和附件仍留在原目录。
- 首次迁移旧项目元数据时保留源文件，跳过已存在的目标。跨挂载移动文件时保留六位十六进制文件 ID。
- 新标签页可搜索最近文档并调用已启用的助手和邮箱。窄侧栏会将放不下的视图收进更多菜单。
- 插件市场支持管理目录来源、查看版本详情。关系图谱将布局计算移至后台线程，加载时显示占位视图。

## 升级提示

- 本次调整针对桌面本地挂载，移动端、SSH 和旧式托管工作区仍沿用原有存储方式。
- 自定义发行版请同步升级前端包和原生宿主，确保 `native.storage` 提供 `init_unified_space`。部分旧的 Workbench 子路径和位置式贡献别名已移除，请改用公开导出。

## 仍为未完成状态的功能（未随本版本开启）

- strongBootstrap: Isolated seed workbench and supervised module generation (ADR 0005).
- sandboxProbe: Isolated ephemeral sandbox dry-run probe primitive (kernel.modules.probe / sandbox.probe).
- composableDistro: Device profiles, suites and first-launch composition (ADR 0005).
- modelGateway: Opt-in local desktop inference gateway (ADR 0005).
- executionService: Independent execution service and agent runtime module (ADR 0004 tano.execution).
- replaceableShell: Intent-based contribution points, shell.host capability, and replaceable shell modules (ADR 0007).
- terminalTabs: Desktop integrated PTY terminal tabs (tano.terminal).
- browserTabs: Desktop native child-webview browser tabs (tano.browser).
