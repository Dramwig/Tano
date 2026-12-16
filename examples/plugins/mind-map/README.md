# 思维导图（`mind-map`）

> SPDX-License-Identifier: Apache-2.0

Tano 出厂沙箱模块（`origin: factory`，`domain: sandboxed`，默认不启用）。将 Markdown 标题层级与嵌套无序列表渲染为可交互思维导图，支持 `markmap` / `mindmap` 代码块、整篇文档导图预览，以及 `.mindmap.md` 文件的双向可视化编辑。

## 模块定位与能力声明

| 项目 | 说明 |
| --- | --- |
| 模块 ID | `mind-map` |
| 来源 / 执行域 | `factory` / `sandboxed`（Worker + 隔离 iframe） |
| 默认启用 | 否（用户可在市场「内置插件」中按需开启） |
| `provides` | `tano.service.mind-map.render`（Plugin V2 服务 `render`，对应 `mindmap.render`）：输入 Markdown 大纲（`{ markdown, layout?, theme?, maxDepth?, title? }`），输出独立 SVG 字符串与尺寸（`{ svg, width, height, nodeCount }`），供同页助手、导出与其他模块调用 |
| `requires` | 无跨业务模块依赖 |

### 同页助手集成

- **`assistantTools`**：
  - `render_mindmap`（`read`）：将 Markdown 大纲或会议纪要渲染为独立 SVG 字符串。
  - `inspect_mindmap`（`read`）：读取指定 `.mindmap.md` 或当前打开文档的导图结构。
  - `edit_mindmap`（`write`，经提案确认）：对 `.mindmap.md` 执行新增子节点、同级节点、修改文字、删除节点或切换布局/主题。
- **`assistantContextProviders`**：
  - `@导图`（`mindmap`）：提供当前打开导图或当前活动文档大纲的紧凑节点树上下文。

## 权限声明与理由

| 权限 | 用途说明 |
| --- | --- |
| `documents.read` | 读取当前文档与 `.mindmap.md` 内容、订阅 `documents.changed` 实现文档预览与源码编辑同步 |
| `documents.write` | 创建「未命名导图.mindmap.md」、通过基线 hash 条件写入保存 `.mindmap.md`、执行 `/思维导图` 斜杠命令插入代码块模板 |
| `storage` | 在设备本地保存上次打开的导图 ID（业务内容一律保存在工作区 `.mindmap.md`） |
| `ui` | 渲染代码块、整篇预览与导图编辑器隔离界面，并通过 `views.setHeader` 提供页眉操作 |

> **激活事件说明**：本模块声明 `onCodeBlock:markmap`、`onCodeBlock:mindmap`、`onSlashCommand:mindmap` 以及命令、视图、`.mindmap.md` 文件打开器、助手工具、上下文与服务按需激活事件，不使用 `onStartup`。启用后在未触发上述入口前保持待唤醒态（`idle`），首次渲染导图代码块或选中 `/思维导图` 时自动唤醒。

## 功能说明

### 1. 只读渲染
- **`markmap` / `mindmap` 代码块**：接管围栏代码块渲染（保留宿主 `mermaid` 不接管），支持节点折叠/展开、块内拖拽平移与缩放。
- **以导图查看当前文档**（快捷键 `Mod+Shift+M`）：在全高填充标签页中将当前文档的标题层级及标题下列表实时渲染为思维导图；订阅 `documents.changed` 并做 180 ms 防抖合并。页眉提供适应窗口、展开全部、折叠全部，并将「导出 SVG」「导出 PNG」归入「导出」分组。
- **主题适配**：节点文字、背景与分支连线均使用宿主 CSS 主题变量（`--paper`、`--text`、`--line`、`--accent`、`--syntax-*`），自动适配浅色、深色与第三方主题（如 `theme-paper`）。

### 2. 可编辑 `.mindmap.md` 文件
- **文件格式**：可选 YAML frontmatter（`layout`、`theme`，未改动字段原样保留）+ 单根节点嵌套无序列表。读入再写出保持未改动行逐字节稳定。
- **双向同步与冲突合并**：源码模式修改列表后通过 `documents.changed` 同步到导图；导图编辑经防抖后读取最新基线并携带 `baseHash` 条件写入，遇到外部并发修改时执行三方结构合并并保留双方版本，不静默覆盖。
- **快捷键**：`Tab` 新增子节点、`Enter` 新增同级节点、`F2`/`Space`/双击行内编辑（支持中文输入法合成）、`Delete`/`Backspace` 删除节点、方向键导航、`Alt+↑/↓` 调整同级顺序、`Ctrl+Z` / `Ctrl+Y` 撤销/重做、`Ctrl+0` 适应窗口、`.` 折叠/展开节点；支持拖拽节点变更父节点。
- **斜杠命令**：在富文本编辑器输入 `/思维导图` 插入 `markmap` 代码块模板。

## 卸载降级行为

- `markmap` / `mindmap` 代码块自动回退为普通代码块显示。
- `.mindmap.md` 文件仍为工作区普通 Markdown 文件，用 Markdown 编辑器打开仍是可读、可编辑的嵌套无序列表。
- 已注册命令、斜杠命令、助手工具、上下文提供者、事件订阅与 AUTP 提供者随实例停用全部清理，工作区文件不受影响，重新启用后可从磁盘无缝恢复。

## AUTP 与 Agent 可改写性

- 界面控件遵循 AUTP Level 0（语义 HTML、ARIA `role="tree"` / `treeitem`、`data-autp-id`、`data-autp-risk="destructive"`）。
- Worker 通过 `tano.views.registerUiTreeProvider` 将导图节点树与 `add_child` / `add_sibling` / `edit_node` / `delete_node` / `toggle_collapse` / `fit_view` 等语义动作接入宿主 AUTP（`ui.inspect` / `ui.query` / `ui.act`）。
- 全部源码均为零第三方运行时依赖的纯 TypeScript，打包后体积约 70 KiB，远低于内核 `SANDBOX_LIMITS.sourceBytes`（256 KiB）与 JSON 插件包上限（4 MiB），可直接由 `agent.suite` 读取、改写并走 `stage → swap / rollback`。

## 构建与测试

```sh
npm run plugin:mind-map
npm run typecheck:plugins
npx vitest run examples/plugins/mind-map
npm run plugin -- verify packages/distro-docs/src/plugins/mind-map/bundle.tano-plugin.json
```

## 已知限制

- 沙箱 iframe 内部 DOM 节点无法被宿主的 Level 0 DOM 编译器直接穿透扫描；本模块已通过 `tano.views.registerUiTreeProvider`（AUTP Level 2）向宿主暴露完整节点树与编辑动作作为替代。
- `assistantTools` 的 `render_mindmap` 受宿主单次工具返回 32 KiB 限制；超大型导图（数百节点）建议调用跨模块服务 `tano.service.mind-map.render`（64 KiB 上限）或通过 `maxDepth` 限制展开深度。
