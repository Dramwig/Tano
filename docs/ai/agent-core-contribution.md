# Agent 诊断与开源 Core 贡献指南

Tano Core 是标准 MIT 开源项目（[github.com/Dramwig/Tano](https://github.com/Dramwig/Tano)）。本文面向**内置同页助手**与**外部 Agent Harness**（Claude Code、Codex、Cursor、OpenClaw 等），说明遇到系统问题或扩展缺口时如何按阶梯决策、脱敏取证并提交高质量 Issue 或 Pull Request。

## 1. 四级升级判定（不轻易修改 Core）

| 层级 | 适用场景 | 推荐操作 |
| --- | --- | --- |
| **L1 · Overlay 微调** | 侧栏隐藏/排序、配色、排版、目录护眼主题、自定义首页/新标签页、`scopedCss` | 调用 `propose_workbench_overlay` / `tano_overlay_propose` |
| **L2 · Plugin Forge** | 自定义命令、斜杠命令、状态栏、文档/Frontmatter 批处理、自定义交互视图（`ui`）、助手工具与 `@` 上下文 | 调用 `forge_upsert_draft` / `tano_forge_upsert` + `forge_trial_draft` / `tano_forge_trial` |
| **L3 · Harness 协作** | 跨工作区批处理、结合外部 CLI/MCP、多粒度视觉排查 | 调用 `apps/mcp` 工具与 `inspect_workbench_visual_state` / `capture_workbench_snapshot` |
| **L4 · Core Issue / PR** | **确认的 Core Bug**、编辑器/存储/合并缺陷、插件 SDK 或 MCP 协议缺少必要的中立扩展点 | 先调用 `tano_core_diagnostics` 脱敏取证，征得用户确认后起草 Issue 或在本地 Core 分支修复并提 PR |

## 2. Tano Core 核心模块地图

| 路径 | 职责 | 典型改动 |
| --- | --- | --- |
| `packages/protocol` | 协议类型、清单/包/规则校验、对象/数据表模型、助手引擎（`assistant-engine.ts`） | 新增协议字段、校验规则、工具契约 |
| `packages/markdown` | Markdown 解析、差异比较与三方合并 | 修复外部编辑合并、冲突保留 |
| `packages/editor` | 富文本/源码编辑器、Markdown schema、选区与装饰 | 修复排版、语法块、编辑器装饰 |
| `packages/workbench` | 开源工作台 UI、插件宿主与双层沙箱（`plugins/`）、同页助手界面与活体总线（`assistant/`） | 扩展中立插件 SDK、工作台视图槽位、助手体验 |
| `apps/mcp` | `tano-mcp.cjs` 离线数据网关、离线工作台/工坊存储与活体桥客户端 | 新增 MCP 工具、离线体检与诊断能力 |
| `crates/tano-native` | 桌面 Rust 宿主：本地文件读写与监控、CLI 推理执行器、WebView 截图、Local Live Bridge | 修复文件系统/权限/CLI 执行/原生窗口能力 |

## 3. 核心架构不变量（改 Core 前必读）

- **Markdown 文件是正文唯一真相源**：绝不把正文迁入数据库或 Yjs 二进制。
- **不静默覆盖外部编辑**：写盘必须基于 `baseHash` 比较，独立编辑三方合并，重叠冲突保留副本。
- **工作区整洁**：Tano 自有便携数据仅允许放在 `.tano/`，缓存与应用状态留在应用数据目录。
- **MIT 边界清晰**：公共核心不引入云端私有业务代码，仅提供中立扩展契约。
- **禁止修改 `vendor/` 或 `node_modules/`**，不提交导出 `.tgz` 包。

## 4. 复现、脱敏取证与本地验证

1. **取证**：调用 `tano_core_diagnostics`（或 `inspect_workbench_visual_state` / `inspect_plugin_logs`）收集版本、平台、安全模式与脱敏故障摘要。
2. **脱敏红线**：Issue / PR 正文与日志中**严禁包含**用户工作区 Markdown 正文、私密文件名、本机个人绝对路径（如 `C:\Users\...`）或任何 API Key / Token。
3. **针对性本地验证**：
   - TypeScript / 前端单元测试：`npx vitest run <目标测试文件>`
   - 客户端类型检查：`npx vue-tsc --noEmit -p apps/client/tsconfig.json`
   - MCP 打包验证：`npm run mcp:build`
   - Rust 改动必跑格式化与检查：`cargo fmt --manifest-path crates/tano-native/Cargo.toml` 及 `cargo test --manifest-path crates/tano-native/Cargo.toml --lib -- <过滤名>`
   - 文档链接校验：`npm run docs:check`
4. **提交规范**：使用 Conventional Commits（参见 [CONTRIBUTING.md](../../CONTRIBUTING.md)），合并分支保持 `--no-ff`，提交到 GitHub 前必须由用户审阅 diff 并显式确认。

## 5. 标准 Issue / PR 模板

```markdown
### 问题或扩展需求
（一句话说明现象或缺少的 Core / SDK 能力）

### 为什么无法通过 L1 Overlay / L2 Plugin 解决
（简述已核对的边界）

### 脱敏环境信息（来自 `tano_core_diagnostics`）
- Core / MCP 版本：
- 平台与架构：
- 安全模式 / 活体桥状态：

### 复现步骤与预期结果
1. ...
2. ...

### 本地验证（PR 必填）
- 执行命令与通过结果：
```
