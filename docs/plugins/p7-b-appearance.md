# P7 B 组外观模块迁移报告

## 改动前审计（2026-12-15，13acb13）

六项都是 1.0.0、manifestVersion 1、appearance v2，只有导入入口，市场没有出厂开关。只有声明数据，无代码、权限、服务、助手工具或自绘界面。均缺 engines.tano 和 platforms。v1 的 JSON Schema 禁止 activationEvents，启用时由宿主读取数据即可。README 均未区分用户与开发者。无出厂启停、Agent 热替换与三模式对比度证据。

| 模块 | 贡献与界面问题 | 测试、文档与许可 |
| --- | --- | --- |
| theme-paper | 纸页配色、形态、两套预设、图标。折叠文件夹用背景色 accent，只有 ts/js/json 特殊匹配 | 无模块单测。README 误称形态控制字体与阴影、可按工作区覆盖。原创 Apache-2.0 |
| theme-tide | 潮汐配色、形态、预设、图标。同样的文件夹对比度和匹配缺口 | 无模块单测。字体、阴影与偏好说明过时。原创 Apache-2.0 |
| theme-contrast | 明晰配色、形态、预设、图标。浅色折叠文件夹白色，可能不可见，仍只有三个扩展名 | 无模块单测。文档未说明高对比边界，形态说明过时。原创 Apache-2.0 |
| theme-layouts | 两个布局和部分预设，无独立颜色，需检查继承配色 | 无模块单测。文档把材质归入布局，需说明只改变布局。Apache-2.0 |
| material-icon-theme | 1123 个图标，默认映射直接覆盖扩展名 92/94、文件名 5/7 | 现有导入测试假定 PNG 内联。README 已指向新仓库，脚本与 upstream.json 仅记 npm 归档。LICENSE 为 Material Extensions 2025 MIT，需与归档、包内 notice 对照 |
| vscode-icons | 1309 个图标，直接覆盖扩展名 89/94、文件名 3/7 | 导入、共存测试假定位图内联。清单把同页适配误标为 MIT。上游代码 MIT，图标改作 CC BY-SA 4.0，品牌另保留权利，已排除单独 GPL 的 xposed |

口径为 file-icons/default-theme.ts 的键精确匹配，未把通用图标或短后缀回退算作命中。两套大包原有测试还直接引用跨包源码。出厂加载路径只取 pkg.manifest，需验证外置位图的还原。工作台内核仅预装 kernel-sandbox 源码种子，现有声明式 appearance 校验与工作台实际渲染之间也需要验证。

## 交付与实测

在「插件 → 内置插件」启用后，到「设置 → 外观」选择。六项均为 `origin: factory`、`domain: sandboxed`、可选、默认关闭，支持桌面本地、桌面在线、Web 和移动端，声明 Core ≥ 0.20.0。复用既有外观契约，无新功能开关。纯数据由宿主校验、渲染，不需要受信域、脚本、UI、网络、文件或存储权限。无授权弹窗，用户改版仍经过内核审批。

| 模块 | 版本 | 包大小（字节） | 浅色 | 深色 | 系统浅 / 深 | Agent 试改 |
| --- | --- | ---: | ---: | ---: | --- | --- |
| theme-paper | 1.1.0 | 4,084 | 11.543 | 12.899 | 11.543 / 12.899 | 纸面色 |
| theme-tide | 1.1.0 | 4,005 | 12.312 | 14.543 | 12.312 / 14.543 | 纸面色 |
| theme-contrast | 1.1.0 | 3,982 | 18.883 | 21.000 | 18.883 / 21.000 | 纸面色 |
| theme-layouts | 1.0.0 | 726 | 12.261 | 11.462 | 12.261 / 11.462 | 窄版宽度 760 → 824 px |
| material-icon-theme | 1.1.0 | 2,231,933 | 12.261 | 11.462 | 12.261 / 11.462 | iconRefs 选项名 |
| vscode-icons | 1.1.0 | 2,241,420 | 12.261 | 11.462 | 12.261 / 11.462 | iconRefs 选项名 |

大小按 SHA-256 使用的规范 JSON 算，不含落盘结尾换行。布局只补元数据和分发，沿用原版本。对比度按浏览器实际解析的 `--text` 与 `--paper` 的 sRGB 相对亮度计算，比值均高于 4.5。跟随系统时实时模拟浅、深切换。布局和图标继承宿主默认配色，不对任意混搭、壁纸或语法色作保证。

### 能力、开关与恢复

- 发行版 requires 为可选的 `tano.appearance.theme`，实际内核配置为 `{ appearance }`，由 `parsePluginAppearance` 校验。provides 为空。v1 复用的是可读取、组合和改写的 JSON 外观数据，无可调用的 services、assistantTools 或上下文提供器。未为满足可执行模块约定引入 Worker 逻辑。
- 市场分区使用延迟展开的 ARIA 语义节点。通过真实 AUTP inspect 按 `market-builtin-toggle-<id>` 读到六个 switch，键盘空格启用。禁用后只有失效槽位回退，重新启用与刷新后恢复。工作区规则优先，已完成 F0 迁移的工作区也能沿用旧用户主题的启用偏好。发行版始终加载随应用交付的版本，同 ID 自定义包的内容不自动合并。
- 浏览器测试在演示身份建立后比较全部文件路径与内容哈希。单测另外断言适配器无创建和写入。工作区资料不随停用删除。开关控制本工作区内展示的贡献，个人改版由内核保存，关闭开关不会清除历史。
- 真实 `agent.suite` 脚本验收对六项分别执行 checkout、读取 manifest.json、按 baseHash 修改版本和声明、stage、批准安装。三个配色将浅色 paper 改为 `#fcdfa1`，布局和图标改自身字段。每项均再次提交故意抛错的候选，在 observe 阶段回滚，旧值保持，停用再启用及刷新仍可恢复。测试版本 1.2.0 和 1.3.0 仅存在于浏览器测试上下文。PNG 保留在摘要校验的资源包中，签出只含元数据。

### 图标与许可

- 两个彩色包均直接覆盖 94/94 个扩展名和 7/7 个文件名，按宿主默认表逐项以大写路径验证，未命中专用图标则测试失败。两者支持文件夹展开、浅色变体和未知后缀回退。table.json 映射表格，tar.gz 映射归档。
- 三套原创线框主题各直接匹配 45/94 个扩展名、4/7 个文件名，其余使用文稿图标。测试覆盖全部默认路径、复合后缀和未知类型。折叠文件夹改用 syntax-blue，并验证侧栏对比度至少 3。
- [Material 5.40.0](https://github.com/material-extensions/vscode-material-icon-theme/tree/v5.40.0) 的仓库地址已写入脚本、来源记录和包内 notice。下载仍用提供 dist 的 npm 归档。按原 SHA-512 重建，归档与本地 LICENSE 一致，包内含 Material Extensions 的 MIT 全文。
- [vscode-icons 13.0.0](https://github.com/vscode-icons/vscode-icons/tree/866d4f48701ba71e39d309e9e519bcf2eaf1c3e2) 按固定提交及 SHA-256 重建。只分发声明与图标，保留 MIT 源码许可和 CC BY-SA 4.0 图标改作署名、修改说明及全文。品牌权利按原声明保留，继续排除 xposed。同页适配代码为 Apache-2.0。

### 文件与复验

- 六个 `examples/plugins/<id>/` 目录包含清单、README、单测和示例包。`scripts/build/build-appearance.mjs` 与两套图标脚本生成 `packages/workbench/src/plugins/<id>/` 下的预览和包。`npm run distro:digests` 生成固定摘要。客户端通知、生成脚本与许可说明已同步。
- 工作台涉及 kernel-host 的 factory 清单、boot 与 tano-workbench-module，appearance/module-overrides、use-workbench-preferences、workspace-plugins、PluginInstaller 及相关测试。市场测试按类别和实际激活事件断言，周期笔记测试从当前检出读取纸页，设置预设测试兼容两种导航名称。
- Vitest 14 个文件共 68 项通过。`distro:digests:check`、`appearance:check`、`boundary:check`、`structure:check` 通过。根据任务范围没有运行全量检查、typecheck:plugins 或 docs:check。
- Browser plugin not available。使用仓库 Playwright 和 Windows Edge，浏览器演示为 127.0.0.1 的 44877 与 43845 端口。六项新用例和八项市场、预设、插件联动用例通过，另四项明暗、布局与材质联动用例通过。默认等待时间内部分冷启动未完成，复跑通过时本地配置将断言等待上限调至 60 秒。未修改仓库的全局超时。
- 桌面 1440×940 与窄屏 390×844 证据在本地 `artifacts/plugins/<id>/`，含 market、light、dark、system、swap、document、mobile 截图，布局另有 islands。截图目录按仓库规则忽略。新用例验证 URL、标题、非空编辑器、无框架错误层及无页面异常。故障候选的 observe 错误是预期的。既有思维导图联动测试另有 Prism 语言警告。

### 已知限制与后续建议

浏览器视口不代表原生桌面、多窗口或真机验收。改写验证使用脚本驱动的实际沙箱工具，未调用外部模型。后续可扩展线框图标的文件类型区分，并独立验收自定义壁纸叠加材质后的对比度。
