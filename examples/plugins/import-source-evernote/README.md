# 印象笔记 ENEX 导入来源

> SPDX-License-Identifier: Apache-2.0

出厂沙箱域导入来源模块（`origin: factory`、`domain: sandboxed`、`enabledByDefault: true`），负责解析 Evernote / 印象笔记 `.enex` 导出文件，匹配 `<en-media>` 哈希并转换 ENML 正文为 Markdown。内嵌超过 400 KiB 的 `<resource>` 附件通过 `import.pipeline` 分块暂存句柄透传给受信管线落盘。

- **权限**：`[]`
- **提供能力**：`import.source`（`evernote-enex`）
- **可选依赖**：`import.pipeline`
- **卸载降级**：停用本模块仅移除 ENEX 文件来源，不影响其他来源和已导入文档。
