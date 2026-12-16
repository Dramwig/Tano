# 中文排版整理（`typeset`）

`typeset` 是同页（Tano）的出厂沙箱域模块（`origin: factory`、`domain: sandboxed`、`enabledByDefault: false`），按可配置规则整理 Markdown 中文排版，支持当前文档、选区与整个文件夹预览整理，并向导入管线（`tano.import`）、同页助手与其他模块暴露纯函数 `typeset.format` 能力。

## 执行域与能力声明

- **执行域**：沙箱域（`sandboxed`，Plugin V2 格式，不介入同步按键路径、不使用宿主编辑器实例或 `.tano/` 契约数据）。
- **登记方式**：已登记于 `packages/distro-docs/src/kernel-host/factory/distro-manifest.ts`（默认关闭，用户可在市场「内置插件」中按需开启）。
- **提供能力（`provides`）**：
  - `tano.service.typeset.format`（Plugin V2 `services` 中的 `format`）：纯函数，输入 `{ text, rules?, range? }`，输出 `{ text, changes: [{ from, to, rule }] }`（UTF-16 偏移）。
- **依赖能力（`requires`）**：
  - `editor.input-rules`（可选，`usesServices: [{ pluginId: "editor", service: "input-rules", optional: true }]`）：只读读取编辑器输入映射规则，避免把用户主动映射为半角的标点再次改回全角；提供者缺席时自动忽略。

## 权限说明（最小化）

| 权限 | 用途 |
| --- | --- |
| `documents.read` | 读取当前文档与选区、扫描文件夹文档列表、在检查模式下设置只读装饰 |
| `documents.write` | 在用户确认后按基线 hash 写入当前文档、替换选区、批量整理文件夹及执行助手确认后的文档整理提案 |
| `ui` | 渲染「排版批量预览」隔离标签页与页眉操作 |

不申请 `network`、`connections`、`native`、`storage`、`objects` 或 `ai.invoke` 权限。

## 规则列表（每条可单独开关）

1. **中英文与数字间距（`cjk-spacing`）**：与编辑器 `packages/editor/src/core/clipboard/text-spacing.ts` 保持一致（覆盖增补汉字、组合音标、行内格式边界、行内公式与 Wiki 链接对象边界）。
2. **中文语境全角标点（`cjk-punctuation`）**：中文语境使用全角标点，英文语境保留半角，不改动小数点、版本号、时间冒号、文件后缀与 Markdown 语法标记。
3. **去除重复标点（`dedupe-punctuation`）与全角字符间多余空格（`fullwidth-spacing`）**：合并连续重复标点（自动保留 `……`、`——`、`...`，支持配置允许重复的字符），清除全角字符与全角标点两侧多余空格。
4. **行尾空格、连续空行与末尾换行（`whitespace-cleanup`）**：去除行尾空白、压缩连续空行为单个空行、非空文件末尾保留一个与原文档一致的换行符（保留 CRLF/LF）。
5. **标题前后空行（`heading-blank-lines`）与无序列表标记统一（`unordered-list-marker`，默认关闭）**：确保 ATX 标题上下各留一个空行，可选统一 `-` / `*` / `+`。
6. **Frontmatter 键名排序（`sort-frontmatter-keys`，默认关闭）**：按字母序排列 YAML Frontmatter 顶层键名，原样保留所有值与格式。

所有规则自动跳过：Frontmatter（第 6 条除外）、围栏代码块、缩进代码块、行内代码、行内/块级公式、链接 URL 与引用定义、HTML 块与标签、Wiki 链接目标以及专有名词白名单内部。

## 命令与助手工具

- **整理当前文档**（默认快捷键 `Alt+Shift+F`，文档菜单与文件右键菜单）：通过 `ui.confirm` 展示按规则分类的修改数，确认后单次写入（≤ 100 处用 `documents.edit`，> 100 处携带基线用 `documents.write`），可一步撤销。
- **整理选区**（文档菜单）：通过 `editor.active()` 读取选区并用 `editor.replaceSelection` 一步可撤销回写。
- **整理文件夹**（仅命令中心）：通过 `ui.pick` 选择文件夹前缀，在标签页展示每个文件的修改数与可展开行级对比；确认后逐篇 `read → edit/write`，遇到外部修改、冲突或只读自动跳过并单独列出，不重试。
- **切换排版检查模式 / 修复此处排版问题**：通过 `editor.setDecorations` 标出可修复项并在状态栏提示数量，点击可单步修复（只读检查，绝不自动写入）。
- **助手工具**：`format_text`（`read`，只返回结果不写入）、`format_document`（`write`，走提案确认）。

## 卸载与降级行为

停用或卸载 `typeset` 后：
- 所有命令、菜单入口、状态栏项、编辑器装饰与批量预览视图全部自动移除；
- 工作区 Markdown 文档与 `.tano/` 数据不受任何影响；
- 依赖 `tano.service.typeset.format` 的其他模块（如导入管线或助手）通过可选依赖感知缺席并平滑降级，不报错；
- 重新启用后从声明式设置重建配置。

## 已知限制

- **不支持保存时自动整理**：宿主未提供保存前钩子，本模块严禁通过监听 `documents.changed` 自动回写来模拟，以避免写入循环和干扰撤销栈。
- **不支持输入时实时标点映射**：实时输入映射由 `tano.editor.markdown` 与 `editor.input-rules` 负责。
- **批量整理并发保护**：若在预览打开期间文档被外部修改，确认应用时将检测到基线变化并直接归入“冲突文档”跳过写入，需重新扫描后再应用。
- **AUTP 沙箱可见性**：沙箱 iframe 为不透明源，宿主 DOM 编译器无法穿透 iframe 内部 DOM；本模块在 iframe 内遵循 AUTP Level 0（语义化 HTML、`data-autp-id`、`data-autp-risk="confirm"`）的同时，通过 `tano.views.registerUiTreeProvider('batch-preview', ...)` 向宿主 AUTP 语义树暴露结构化状态与动作。

## 构建与校验

```sh
npm run plugin:typeset
npm run plugin -- verify packages/distro-docs/src/plugins/typeset/bundle.tano-plugin.json
npm run typecheck:plugins
npx vitest run examples/plugins/typeset
```
