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
