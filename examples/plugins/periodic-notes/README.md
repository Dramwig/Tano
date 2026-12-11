# 周期笔记（`periodic-notes`）

> SPDX-License-Identifier: Apache-2.0

按日、周、月、年自动创建、导航与快速记录周期笔记，并与内置「日历与计划（`tano.plans`）」及「同页助手」协作。所有笔记均保存为工作区内的普通 Markdown 文件。

---

## 给用户

### 主要功能

1. **四种周期笔记**：支持每日、每周、每月、每年四类笔记，可分别启用，并独立配置存放文件夹、文件名格式（支持 `YYYY`、`MM`、`M`、`DD`、`D`、`ww`、`w`、`Q` 及 `[字面量]`）、周起始日（周一 ISO 周数 / 周日）以及工作区内的模板 Markdown 文件。
2. **快捷打开与防覆盖**：命令中心与快捷键提供「打开今日笔记（`Alt+Shift+D`）」「打开本周笔记」「打开本月笔记」「打开本年笔记」。存在则直接打开，不存在则按模板创建；若目标路径已存在同名但非周期笔记的文件，**保留原文件且绝不覆盖**。
3. **模板变量**：支持 `{{date}}`、`{{time}}`、`{{title}}`、`{{weekday}}`、`{{week}}`、`{{yesterday}}`、`{{tomorrow}}`、`{{date:YYYY年M月D日}}`，以及可选的 `{{agenda}}`（从内置日历读取当天日程）；未识别的变量原样保留。
4. **顶部导航条**：打开周期笔记时在文档正文顶部显示轻量导航条（`← 上一篇 · 今天 · 下一篇 →`，以及跳转到所在周、月或年）；打开普通文档时自动隐藏。
5. **快速记录**：命令「快速记录（`Alt+Shift+C`）」弹窗输入一行内容，按基线读取并追加到今日笔记的指定标题下（默认 `## 记录`，不存在则在末尾创建），可选自动附带时间戳（`- 14:32 内容`）。配置多个捕获目标（`路径 :: 标题`）时先选择目标再输入。
6. **日历与助手联动**：
   - 在日历的某一天提供「打开当天笔记」入口；停用本模块后入口自动隐藏。
   - 同页助手提供 `append_to_daily_note`（写操作，需用户确认提案）与 `open_periodic_note`（只读打开），以及 `@今日笔记` 上下文提及（遵守 8000 字节截断）。

### 权限说明

本模块运行在**沙箱域（Worker + iframe）**，遵循权限最小化原则，仅申请以下三项权限：

| 权限 | 用途 |
| --- | --- |
| `documents.read` | 查询已有周期笔记、读取当前打开文档路径与模板文件、读取 `@今日笔记` 上下文与打开目标笔记 |
| `documents.write` | 按模板创建缺失的周期笔记，以及在快速记录时携带基线 hash 调用 `documents.edit` 追加内容 |
| `ui` | 在周期笔记顶部挂载 `documentHeader` 导航条隔离视图 |

本模块不申请网络、凭据连接、本机命令、对象写入或本地存储权限。

### 卸载与降级

停用或卸载 `periodic-notes` 后：
- 所有命令、快捷键、文档顶部导航条、助手工具与 `@今日笔记` 上下文自动注销。
- 日历中的「打开当天笔记」入口自动隐藏，不产生任何报错。
- 已创建的全部日记、周记、月记、年记均保留为工作区普通 Markdown 文件，可继续正常阅读与编辑。
- 重新启用后直接根据工作区现有文件与设置恢复，无需迁移或重建数据库。

### 已知限制

1. **内置模板目录不可访问**：工作台内置模板位于 `.tano/templates/`，沙箱模块按安全边界不可访问 `.tano/`。目前通过设置指定工作区普通 Markdown 模板文件（留空使用模块自带默认模板）。
2. **沙箱 `documentHeader` 的 AUTP 可见性**：导航条按钮已按 AUTP Level 0 标注语义 HTML、ARIA 与 `data-autp-id`，且 Worker 侧已注册 `views.registerUiTreeProvider('nav', ...)`；但当前宿主 `@autp/dom` 不穿透沙箱 iframe，且 `createPluginViewUiProvider` 仅匹配 `plugin_tab` 节点，尚未展开 `documentHeader` 槽位。导航与打开操作可通过命令中心与助手工具被 Agent 调用。
3. **自动创建缺失文件夹受限**：当前 Plugin V2 SDK 的 `documents.create` 不会自动创建缺失的父目录，且未暴露 `documents.createFolder` 方法。默认配置将周期笔记存放在工作区根目录以保证开箱即用；若在设置中指定了子文件夹（如 `日记`），需先在工作区中创建对应文件夹。
4. **无外部日程服务时的 `{{agenda}}`**：若 `tano.plans` 模块被停用或卸载，`{{agenda}}` 自动降级为空文本，不影响笔记创建。

---

## 给开发者

### 模块元数据与能力契约

- **模块 ID**：`periodic-notes`
- **来源 / 执行域**：`origin: factory` / `domain: sandboxed`（默认不启用，于市场「内置插件」中开启）
- **提供能力（`provides`）**：
  - `tano.service.periodic-notes.resolve`（服务名 `resolve`）：
    - 输入：`{ period: "day" | "week" | "month" | "year", date: "YYYY-MM-DD", create?: boolean }`
    - 输出：`{ fileId: string | null, path: string, created: boolean, existed: boolean, conflict: boolean, reason?: string }`
  - `tano.service.periodic-notes.capture`（服务名 `capture`）：
    - 输入：`{ text: string, target?: string | { path?: string, heading?: string, date?: string, timestamp?: boolean } | null }`
    - 输出：`{ fileId: string, path: string, heading: string, line: string, created: boolean }`
- **可选依赖（`usesServices`）**：
  - `plans.agenda`（`{ pluginId: "plans", service: "agenda", optional: true }`）：只读查询指定日期的日程与待办，用于填充 `{{agenda}}`。

### 构建与测试

```bash
# 运行单测
npx vitest run examples/plugins/periodic-notes

# 类型检查
npm run typecheck:plugins

# 构建出厂沙箱包并同步到 workbench
npm run plugin:periodic-notes

# 校验打包产物
npm run plugin -- verify packages/workbench/src/plugins/periodic-notes/bundle.tano-plugin.json
```
