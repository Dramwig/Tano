# Material 文件图标

将 [Material Icon Theme 5.40.0](https://github.com/material-extensions/vscode-material-icon-theme/tree/v5.40.0) 的默认文件与文件夹图标适配为同页独立插件，非上游官方发布。

## 给用户

1. 在「插件 → 内置插件」启用「Material 文件图标」，默认关闭。
2. 打开「设置 → 外观 → 文件与目录图标」，选择 **Material Icon Theme**。

启用不会自动切换图标。不需要脚本授权、网络权限或文件正文权限；图标随包提供，可离线使用。
停用后回退到同页线框，重新启用恢复原选择。用户自行设置的文档 emoji、上传图标继续优先。
需要包含此适配所需 Core 改动的宿主，旧版本会拒绝新增字段，不能直接安装 VS Code 的 VSIX。

### 已知限制与匹配规则

包含默认匹配规则引用的全部图标：文件名优先、最长复合扩展名、命名文件夹、展开/收起与上游浅色变体。
图标转换为透明 64×64 PNG（64 色调色板），用于常规 14–24px 图标显示。颜色保留，放大到很大尺寸时不具备 SVG 的无限缩放能力。
未移植 VS Code 的语言 ID 检测、路径级匹配、扩展设置、自定义关联、可选图标包或隐藏展开箭头行为。
同页的文件夹主页是普通文件夹，继续使用同一套文件夹图标。

具体上游版本、归档 SHA-512、图标与匹配数量、包大小和摘要记录在 [upstream.json](upstream.json)。

## 给开发者

requires 为 tano.appearance.theme，provides 为空。v1 纯声明，无 activationEvents、服务或助手工具。Agent 可通过 AUTP 选用图标，签出含 iconRefs 的清单修改标签与版本，经 stage 和批准安装后生效。PNG 由宿主按 ID 从已校验的出厂包还原，不进入工作副本。见[迁移报告](../../../docs/archive/p7-b-appearance-2026-12-15.md)。

补充同页文件关联，包含 table.json、tar.gz、.env 和 readme.markdown。其余未匹配文件显示通用图标。

### 重建

在仓库根目录执行（使用现有 `sharp` 与打包工具，不安装 VS Code 扩展依赖）：

```powershell
npm run plugin:material-icons
# 离线时使用相同归档；仍校验固定 SHA-512：
npm run plugin:material-icons -- C:/downloads/material-icon-theme-5.40.0.tgz
npm run distro:digests
npx vitest run examples/plugins/material-icon-theme
npm run plugin -- verify examples/plugins/material-icon-theme/material-icon-theme-1.1.0.tano-plugin.json
```

脚本下载固定 npm 归档、验证摘要、转换默认图标及深浅色变体，生成清单、安装包与来源记录。
不打包任何上游可执行代码。依赖版本由仓库锁文件固定；更新上游时应同时审核版本、摘要、许可和匹配变化。

## 许可

上游 Material Icon Theme：Copyright (c) 2025 Material Extensions，MIT。
完整许可见 [LICENSE](LICENSE)，也包含在安装包 `appearance.icons[0].notice` 中。
同页适配代码使用仓库 Apache-2.0 许可。品牌图标的商标权归其所有者，不代表官方关联或背书。
