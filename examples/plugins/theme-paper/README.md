# 纸页主题

## 给用户

暖米色纸面与深棕夜色，可搭配小圆角、线框图标和纸页布局。

1. 在「插件 → 内置插件」启用「纸页主题」。默认关闭，启用只增加选项。
2. 打开「设置 → 外观」，在「主题预设」应用「纸质文稿」，也可以单独选择配色、图标或形态。

无需授权，无脚本、网络和文件访问。停用后仅对应选项回退到同页默认，重新启用恢复保留的选择。外观偏好保存在本机，不改工作区文件。

### 已知限制

字体、材质和阴影由宿主控制。图标区分代码、表格和普通文档，其余文件共用文稿图标。显示模式可选浅色、深色或跟随系统。

## 给开发者

配色、形态、图标与预设遵循[主题契约](../../../docs/plugins/theme-plugins.md)。原创 Apache-2.0。
requires 为 tano.appearance.theme，provides 为空。v1 纯声明包没有 activationEvents、服务或助手工具。Agent 可通过 AUTP 开关和设置选用主题，也可签出 manifest.json 修改颜色和版本，经 stage、批准安装后生效。详见[迁移报告](../../../docs/archive/p7-b-appearance-2026-12-15.md)。

```sh
node scripts/build/build-appearance.mjs theme-paper
npm run distro:digests
npx vitest run examples/plugins/theme-paper
```
