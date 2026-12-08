# Agent UI Tree Protocol (AUTP) v0.1

> SPDX-License-Identifier: Apache-2.0

**AUTP（Agent UI Tree Protocol）** 是一套与前端框架、宿主软件和传输层无关的开放协议标准，用于让纯文本大语言模型与外部 Agent Harness 以**非多模态、低 Token、可审计、可组合**的方式感知实时应用界面并执行节点级语义动作。

开放标准及通用参考实现由上游 [autp-protocol/autp](https://github.com/autp-protocol/autp) 维护；本文说明 Tano 的消费方式与宿主集成。Tano 精确依赖 `@autp/protocol@0.1.0-alpha.2` 和 `@autp/dom@0.1.0-alpha.2`，通用协议与 DOM 编译逻辑直接来自上游包，不再在本仓库维护副本。

## 为什么需要 AUTP

在现代 GUI Agent 演进中，现有方案存在明显断层：

- **纯视觉像素 / 坐标点击（Computer Use）**：通用但 Token 昂贵、延迟高、受 DPI/缩放影响，且纯文本模型无法使用。
- **无障碍树 / ARIA 快照（如 Playwright MCP）**：具备极佳的实时状态感知，但动作停留在底层控件（`click` / `fill`），缺乏业务语义。
- **应用意图与工具契约（如 MCP / WebMCP / App Intents）**：具备强类型业务动作，但多为扁平工具集，缺少实时界面上下文（窗口、分屏、焦点、弹窗）。

AUTP 将两者的优势融合：**树状实时语义感知 + 节点级业务动作声明 + 组合式插件扩展点**。

## 六项设计原则

1. **Semantic over Visual**：暴露应用领域语义节点（`window`、`split`、`pane`、`document_tab`、`modal`），而非脆弱的 DOM/CSS 选择器或屏幕坐标；视觉快照仅作为可选逃生舱（`visualFallback`）。
2. **Affordance-First**：每个节点直接声明当前状态下真实合法的 `actions`（含参数 JSON Schema 与风险分级），不合法的动作由宿主直接裁剪。
3. **Token-Budget Native**：支持 `depth`、`nodeId` 按需下钻、`hasMore` 懒展开，以及双格式渲染（`compact` 紧凑文本树与严格 `json`）。
4. **Optimistic Concurrency & Receipts**：快照携带单调递增 `revision` 与短生命周期句柄 `ref`（如 `n1`、`n2`）；`ui.act` 支持 `expectedRevision` 乐观锁并返回结构化 `diff` 与更新后的局部子树。
5. **Explicit Risk & Non-Bypassable Boundaries**：动作强制声明 `risk`（`read` / `reversible` / `confirm` / `destructive`），由宿主安全策略裁决；UI 协议不得绕过宿主的数据完整性与并发保护。
6. **Transport & Framework Agnostic**：协议仅定义 4 个正交方法，可无损映射到 MCP Tools、JSON-RPC 2.0、Tano Live Bridge 或进程内调用。

## 核心原语

| 方法 | 语义 | 说明 |
| --- | --- | --- |
| `ui.capabilities` | 只读 | 返回协议版本、支持的格式、`ref`/`diff`/`visualFallback`/`plugins` 能力与宿主信息。 |
| `ui.inspect` | 只读 | 获取整棵工作台树或从指定 `nodeId` 下钻，返回 `revision`、`focusedNodeId` 以及 `compact` 或 `json` 树。 |
| `ui.query` | 只读 | 按 `kind`、`labelContains`、`hasAction` 快速检索节点，避免大树逐层翻找。 |
| `ui.act` | 动作 | 在指定 `nodeId`（稳定 ID 或当前 `revision` 的短 `ref`）上执行声明过的 `action`，返回执行回执、结构化 `diff` 与受影响局部子树。 |
| `ui.capture` | 只读（可选） | **视觉逃生舱**：对标注了 `visualFallback: true`（`*visual`）的节点截取真实渲染快照（含宿主敏感信息脱敏），用于排版、对比度或 Canvas 视觉自检。 |

机器可校验的 JSON Schema 位于上游 [ui-tree.schema.json](https://github.com/autp-protocol/autp/blob/v0.1.0-alpha.2/schema/ui-tree.schema.json)，也可通过 `@autp/protocol/schema` 访问。TypeScript 参考实现由 `@autp/protocol` 导出；Tano 的 `@tano/protocol/ui-tree` 保留为透传入口。原本仓库的 `@tano/protocol/ui-tree.schema.json` 导出已移除，消费者应改用上游 Schema 入口。

## 紧凑文本树格式（`compact`）

面向 LLM 的默认输出格式，单行表达句柄、语义类型、稳定 ID、标签、状态、可用动作与标记：

```text
# AUTP/0.1 rev=42 focus=tab:doc:f01abc
[n1] app#workbench (context=workspace, theme=dark, sidebar=open) [switch_context, toggle_sidebar, open_settings]
  [n2] sidebar#sidebar (section=files) [switch_section, collapse]
  [n3] window#window:main "主窗口"
    [n4] split#split:1 (axis=horizontal, ratio=0.5) [resize]
      [n5] pane#pane:left (activeTab=tab:doc:f01abc) [focus, open_file, split_right, split_bottom]
        [n6] document_tab#tab:doc:f01abc "架构设计.md" (active=true, dirty=true, mode=wysiwyg) [activate, save, toggle_source_mode, close!confirm] *hasMore *visual
```

- 动作后缀 `!confirm` / `!destructive` 显式提示风险等级。
- `*hasMore` 表示该节点可通过 `ui.inspect({ nodeId })` 下钻展开。
- `*visual` 表示该节点支持视觉逃生舱（如衔接截图工具）。
- `*untrusted:<source>` 标注第三方插件或外部来源节点，提示模型将其标签视为不可信数据。

## 风险分级与访问控制

| 动作风险 (`risk`) | `access: read` | `access: review` | `access: write` |
| --- | --- | --- | --- |
| `read` | 允许执行 | 允许执行 | 允许执行 |
| `reversible` | 拒绝 (`access_denied`) | 允许执行 | 允许执行 |
| `confirm` | 拒绝 (`access_denied`) | 须人工确认 (`confirmation_required` / 审阅卡片) | 须人工确认 (`confirmation_required` / 审阅卡片) |
| `destructive` | 拒绝 (`access_denied`) | 须人工确认 (`confirmation_required` / 审阅卡片) | 须人工确认 (`confirmation_required` / 审阅卡片) |

## 在 Tano 中的三层落地

1. **Layer 1（协议开放）**：消费 Apache-2.0（代码）与 OWFa 1.0（规范）许可的上游 `@autp/protocol`（类型、校验、紧凑序列化、差异与风险策略）和 `@autp/dom`（HTML/ARIA 编译、浮层扫描与基础动作）。`@tano/protocol/ui-tree` 与工作台 `ui-tree/dom` 仅透传导出上游能力；协议和 DOM 回归测试继续在 Tano 中运行。
2. **Layer 2（系统软件开放）**：
   - 内置同页助手通过延迟加载工具组 `workbench_ui`（`ui_inspect`、`ui_query`、`ui_act`）操控桌面端，`confirm` 级动作生成同页助手审阅确认卡片。
   - 外部 Harness Agent 通过 Tano Live Bridge（`ui.capabilities` / `ui.inspect` / `ui.query` / `ui.act`）与 `apps/mcp`（`tano_ui_inspect` / `tano_ui_query` / `tano_ui_act`）共享同一棵实时工作台树。
3. **Layer 3（可拓展性）**：宿主树通过 `WorkbenchUiTreeHost` 的组合式 Provider 挂载点向核心视图（文档大纲、数据表视图）和 v2 插件开放扩展，插件节点自动隔离命名空间并复用宿主安全边界。

Tano 的 registry、host provider、workbench binding、领域 providers、Vue 绑定、助手工具、高亮与 Inspector 仍由本仓库维护。紧凑侧栏抽屉已由 `sidebar` 语义节点表示，因此 `live-registry.ts` 调用上游 `scanActivePortals` 时显式传入 `{ ignoreSelectors: ['aside.sidebar'] }`，避免重复挂载到弹窗层。

上游默认标签、动作描述与错误提示使用英文；页面提供的中文可访问名称和 Tano 宿主层文案继续保留。程序分支与回归测试应使用 `UiTreeError.code`，不依赖错误提示的语言。

---

## 接入最佳实践：三级渐进式采纳模型（Level 0 / 1 / 2）

为了让外部应用（Web / Electron / Tauri / 原生桌面与移动端）以极低成本成为 Agent-Ready，AUTP 推荐 **「默认零声明 + 薄语义覆写 + 按需领域下钻」** 的三层分工，同时明确淘汰两种反模式：**全手写平行影子 UI 树**（双重维护成本过高）与**框架私有运行时黑魔法劫持**（脆弱且破坏跨框架中立性）。

### Level 0：无障碍树自动编译（~85% UI 零代码接入）

**核心原则：写好标准无障碍（A11y）= 自动支持 Agent。**

- **Web / Electron / Tauri（DOM 编译器边界）**：以语义地标与活跃浮层（`<aside>`、`<main>`、`dialog[open]`、`[role="dialog|alertdialog|menu|listbox"]`）为边界，自动编译可见且可交互的 HTML/ARIA 控件（`button`、`a[href]`、`input`、`textarea`、`select`、`role="switch|checkbox|tab|option|menuitem"`），并直接持有真实元素引用用于 DevTools 高亮与 `ui.capture` 像素级裁剪。
- **跨端等价性**：AUTP 协议核心 100% 平台无关；原生桌面/移动端可采用相同的 Level 0 策略，将 OS 既有的无障碍树（macOS `AXUIElement`、Windows `UIAutomation`、Flutter / Android `SemanticsNode`）编译为 AUTP 节点。
- **四个零 JS HTML 属性微规范**（任意框架 / 纯 HTML 零依赖通用）：
  1. `data-autp-id="<stable-id>"`：声明稳定业务 ID（不受多语言或动态文案影响）。
  2. `data-autp-risk="confirm|destructive"`：直接在危险按钮/控件上声明安全确认门控。
  3. `data-autp-ignore`：跳过纯装饰或高频噪音子树。
  4. `data-autp-redact`：对敏感输入值脱敏（叠加 `input[type="password"]` 默认脱敏）。
- **稳定 ID 推导优先级（复用既有测试资产）**：
  `data-autp-id` → 已有 `data-testid` / `id` → `aria-controls` / `name` + 去除动态计数角标（如 `"收件箱 (3)"` → `"收件箱"`）后的语义哈希。
- **防 Token 爆炸与 Portal 浮层规则**：
  - **地标折叠、焦点展开**：打开的弹窗/菜单/下拉列表内联展开；其余次级地标（工具栏、底栏、折叠区）在顶层 `ui.inspect` 中仅汇报 `(controls=N) *hasMore`，等 Agent 下钻 `ui.inspect(nodeId)` 或调用 `ui.query` 时再按需扫描。
  - **Portal 自动挂接**：挂载在 `document.body` 下的打开状态语义浮层（`dialog[open]`、`[role="dialog|alertdialog|menu|listbox"]`）自动归并至弹窗层，天然兼容 Radix / Headless UI / Element Plus / Ant Design 等组件库。

### Level 1：薄语义 / 风险 / 命令覆写层（~10% 关键交互）

仅当满足以下 4 类场景之一时，才在组件就近使用框架薄封装（如 Vue 的 `v-ui-node` / `useUiNode`）或顶层骨架 Provider，其余一律交给 Level 0：

1. **高阶复合动作**：带参数或跨状态的业务动作（如 `split_right`、`resize(ratio)`、`switch_view(viewId)`、`set_filter(query)`）。
2. **安全与信任边界**：动态风险策略（如关闭含未保存草稿的标签自动升为 `confirm`）或第三方插件 `untrustedSource` 隔离。
3. **顶层主框架骨架**：持久稳定的应用级身份（`workbench`、`sidebar`、`window:*`、`pane:*`、`tab:*`、`modals`）。
4. **Action-First 命令单源复用**：已接入命令系统的按钮直接绑定 `commandId`，让 UI 按钮、命令面板、快捷键与 AUTP 共享同一份 `label / available / risk / run`，消除重复回调。

### Level 2：非 DOM / 虚拟化领域 Provider（~5%）

对于 DOM 中不存在或因虚拟滚动、折叠、沙箱隔离而无法通过无障碍树完整呈现的数据结构（如工作区文件树、长文档大纲标题、多维表 Schema、沙箱插件视图），通过 Layer 3 懒加载 `UiTreeSubtreeProvider` 暴露 `*hasMore` 按需下钻，不强塞进 DOM。
