# 文档与表格导入来源

> SPDX-License-Identifier: Apache-2.0

出厂沙箱域导入来源模块（`origin: factory`、`domain: sandboxed`、`enabledByDefault: true`），提供 HTML、Word（DOCX）、CSV/TSV 及 Trello/Roam JSON 文件到 Markdown 的纯转换能力。

- **权限**：`[]`
- **提供能力**：`import.source`（`html-documents`、`word-documents`、`tables-spreadsheets`、`json-boards`）
- **可选依赖**：`import.pipeline`（读取大文件分块与只读 DOCX HTML 提取）
- **卸载降级**：停用本模块仅移除上述文件转换来源，不影响其他来源与工作区文档。
