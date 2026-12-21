# 页面风格集

## 给用户

宽松卡片岛与窄版纸感两种布局，保留当前配色、图标和形态。

1. 在「插件 → 内置插件」启用「页面风格集」。默认关闭，启用只增加选项。
2. 打开「设置 → 外观」，在「布局风格」选择宽松卡片岛或窄版纸感。也可应用同名预设，只改变布局。

无需授权，无脚本、网络和文件访问。停用后仅对应选项回退到同页默认，重新启用恢复保留的选择。外观偏好保存在本机，不改工作区文件。

### 已知限制

布局继承当前配色，不设字体或材质。显示模式可选浅色、深色或跟随系统。

## 给开发者

布局和预设遵循[主题契约](../../../docs/plugins/theme-plugins.md)。原创 Apache-2.0。
requires 为 tano.appearance.theme，provides 为空。v1 纯声明包没有 activationEvents、服务或助手工具。Agent 可通过 AUTP 开关和设置选用主题，也可签出 manifest.json 修改布局间距和版本，经 stage、批准安装后生效。详见[迁移报告](../../../docs/archive/p7-b-appearance-2026-12-15.md)。

```sh
node scripts/build/build-appearance.mjs theme-layouts
npm run distro:digests
npx vitest run examples/plugins/theme-layouts
```
