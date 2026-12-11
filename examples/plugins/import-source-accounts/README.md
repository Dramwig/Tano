# 第三方账号数据转换来源

> SPDX-License-Identifier: Apache-2.0

出厂沙箱域导入来源模块（`origin: factory`、`domain: sandboxed`、`enabledByDefault: true`），在沙箱内执行 Notion、Asana、Jira、Monday.com、Workflowy、Roam Research 等账号平台 JSON → Markdown 的纯函数转换。OAuth 1.0a/2.0、Thrift 与系统凭据保留在受信管线 `tano.import` 的原生连接边界内。

- **权限**：`[]`
- **提供能力**：`import.source`（`account-notion`、`account-asana`、`account-jira`、`account-monday`、`account-workflowy`、`account-roam`）
- **可选依赖**：`import.pipeline`
- **卸载降级**：停用后回退到管线内置纯函数或隐藏对应账号来源，不报错。
