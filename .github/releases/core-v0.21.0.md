# Tano Core 0.21.0

- 工作台可独立运行。文件工作区和文档发行版分别由 `@tano.page/workspace`、`@tano.page/distro-docs` 提供。
- 模块按依赖顺序启动，设置中可以检查模块状态。图谱和附件预览等模块按需激活，会话恢复时会自动加载标签页所需模块。
- 发布工作台公开 API、发行版配置和应用模板。文档发行版使用者请参考 [迁移说明](https://github.com/Dramwig/Tano/blob/core-v0.21.0/docs/architecture/workbench/distro-api.md)。
- Rust 桌面宿主拆分为 `tano-host` 和 `tano-native`。八个 npm 包与两个 crate 使用同一版本和源码提交。

本次仅更新共享 Core。Cloud 产品与桌面安装包单独发布。

## 仍为未完成状态的功能（未随本版本开启）

- settingsRegistry: Declarative settings registry and reorganized settings panel information architecture.
