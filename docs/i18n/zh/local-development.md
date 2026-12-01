# 本地开发

第三方账号连接的 OAuth 应用、回调地址和令牌配置见[第三方账号导入](../../features/account-import.zh.md)。

Android、iOS 和平板适配的构建步骤、键盘/安全区行为及本机验收见[手机与平板开发](../../development/mobile.md)。

[English](../../development/local-development.md) | 简体中文 | [繁體中文](../zh-tw/local-development.md) | [日本語](../ja/local-development.md) | [Español](../es/local-development.md) | [Deutsch](../de/local-development.md) | [文档目录](README.md)

安装 Node.js 24.12+、npm 和 Rust stable。桌面开发还需要当前平台的 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。Windows 需要 C++ Build Tools、Windows SDK 和 WebView2；可用 `powershell -File scripts/check/check-desktop.ps1` 检查本机环境。

在仓库根目录运行：

```sh
npm ci
npm run desktop
```

Windows 也可以双击 `local-desktop.bat`。脚本会检查 Node.js 版本和桌面工具链，并在每次启动前运行 `npm install --no-audit --no-fund`；即使已有 `node_modules`，也会同步新增或变更的依赖，复用已符合锁文件的包。

此入口启动的是 Vite + Tauri 开发版。主窗口会在工作台挂载完成后显示；启动前的依赖检查和编译进度显示在终端中。Vite 重新加载页面时也会暂时隐藏主窗口，待工作台再次挂载后恢复显示。前端加载失败或超过 30 秒会显示带“重新加载”按钮的恢复界面；迟到的初始化结果不会覆盖恢复界面。

桌面开发配置会优化所有 Rust 依赖（`apps/client/src-tauri/Cargo.toml` 中的 `[profile.dev.package."*"]`），`tano` 应用本身仍不优化。若不这样做，未优化的 tauri/wry/webview2-com 与 `tano-native` 会让 Windows 上 WebView2 的原生拖拽循环降到约 9 帧/秒，导致只在 `npm run desktop` 中拖动标签页和文件树时卡顿。因此清理缓存或依赖变化后的首次编译会更久。若性能问题只出现在开发版，请先与 release 构建或 `npm run desktop -- --release` 对比，再去剖析前端代码。

两个 Windows 启动脚本都会在安装依赖前检查 Node.js 版本，仓库的 npm 配置也会拒绝不兼容的版本。如果遇到版本错误，先运行 `node -v` 和 `where.exe node` 检查当前版本及路径；使用 nvm-windows 时，安装并切换到 Node.js 24.12+，然后重新打开终端或启动脚本。

浏览器演示可运行 `npm run dev`，然后打开 `http://127.0.0.1:43841`。演示将数据保存在浏览器中，不访问真实工作区文件夹。桌面开发版优先使用 43842 端口；运行 `npm run desktop` 或双击 `local-desktop.bat` 时，若端口已占用，会自动选择空闲端口并在终端显示实际地址，两者可同时运行。浏览器演示启动前需确保 43841 端口空闲。

桌面应用标识为 `app.tano.local`。在 Windows 上，应用数据通常位于 `%APPDATA%/app.tano.local`；配置 Agent 时请使用 Tano 的 MCP 面板显示的路径。工作区 Markdown 和 `.tano/` 可移植，索引、草稿和会话状态位于应用数据中。

依赖安装后，本地编辑、搜索和草稿保存可离线使用。远程图片及显式配置的更新检查仍需网络。源码构建默认不配置更新地址。

提交修改前运行 `npm run check`、`npm run test:native` 和 `npm run mcp:smoke`。修改 Rust 代码后运行：

```sh
cargo fmt --manifest-path crates/tano-native/Cargo.toml
cargo fmt --manifest-path apps/client/src-tauri/Cargo.toml
```
