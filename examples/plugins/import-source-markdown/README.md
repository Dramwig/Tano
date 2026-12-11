# Markdown 与知识库导入来源

> SPDX-License-Identifier: Apache-2.0

出厂沙箱域导入来源模块（`origin: factory`、`domain: sandboxed`、`enabledByDefault: true`），负责将 Markdown / 文本文件夹、Obsidian 本地仓库或 ZIP、Notion 导出 ZIP 转换为工作区 Markdown 与附件句柄。

- **权限**：`[]`（零工作区写权限）
- **提供能力**：`import.source`（`markdown-files`、`obsidian-vault`、`notion-export`）
- **可选依赖**：`import.pipeline`（读取大文件分块、列出 ZIP 条目句柄、暂存大文档）
- **卸载降级**：停用本模块仅移除上述三个文件来源；停用 `tano.import` 后本模块保持 `idle` 不报错。
