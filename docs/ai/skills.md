# Tano Agent Skills (`SKILL.md`)

Tano 内置助手原生支持开放标准 **Agent Skills（`agentskills.io` / `SKILL.md`）**，通过「三层渐进式披露」在不膨胀上下文的前提下，为助手提供可复用、可跨工作区/跨工具共享的专项工作流技能包。

## 目录结构

每个技能是一个独立文件夹，包含必填的 `SKILL.md` 以及可选配套目录：

```text
<skill-name>/
├── SKILL.md       # 必填：YAML frontmatter 元数据 + 完整步骤正文
├── references/    # 可选：按需读取的参考文档、规范清单
├── assets/        # 可选：模板、样例文件
└── scripts/       # 可选：辅助脚本（桌面端可通过 shell 结合 baseDir 执行）
```

## 7 级发现优先级（同名高优先覆盖低优先）

1. `<workspace>/.tano/skills/<name>/SKILL.md` — Tano 原生工作区技能（随仓库/笔记库迁移）
2. `<workspace>/.agents/skills/<name>/SKILL.md` — 工作区开放标准目录
3. `<app_data>/skills/<name>/SKILL.md` — Tano 用户全局技能
4. `~/.agents/skills/<name>/SKILL.md` — 本机开放标准全局目录
5. `~/.codex/skills/<name>/SKILL.md` — Codex CLI 全局目录兼容
6. `~/.claude/skills/<name>/SKILL.md` — Claude Code 全局目录兼容
7. 插件自带 `manifest.assistantSkills`（v2 插件清单声明）

## `SKILL.md` Frontmatter 规范

```markdown
---
name: release-check
description: 执行发版前检查、测试核对与变更日志验证。当用户要求准备发版或核对发布清单时使用。
requiresTools:
  - visual
  - tasks_objects
---

# 发版检查步骤
1. 先运行核心测试与构建检查。
2. 需要详细清单时调用 `read_skill("release-check", "references/checklist.md")`。
```

- `name`：小写字母、数字与连字符（1~64 字符）；省略时默认取文件夹名。
- `description`：最关键字段，用于 L1 常驻索引供模型判断是否触发该技能（≤ 300 字符）。
- `requiresTools`（可选）：声明该技能依赖的 `load_tools` 能力组（支持内置组如 `visual`、`tasks_objects` 或插件子组如 `plugin:github/issues`）。激活技能时引擎会自动展开这些工具组，无需额外一轮 `load_tools`。

## 三层渐进式披露与显式调用

- **L1 索引常驻**：每轮仅将 `name` + `description` 注入系统提示词（每技能约 30 Tokens）；当没有可用技能时，不注入 `read_skill` 工具。
- **L2 按需激活**：模型命中任务意图后调用 `read_skill({ name })` 读取正文（≤ 32 KB），同时返回 `baseDir`、`resources` 列表并自动展开 `requiresTools`。
- **L3 资源与脚本**：按需调用 `read_skill({ name, resource: "references/..." })` 读取参考资料，或在桌面端通过 `shell` 结合 `baseDir` 运行 `scripts/` 脚本（沿用 Turbo-Safe 策略）。
- **`$skill-name` 显式点名**：在输入框键入 `$` 可唤出自动补全下拉菜单；消息中包含 `$skill-name` 时，首轮即自动预加载该技能正文及其 `requiresTools`。
