# 文档发行版和宿主公开接口变更

## 0.21.0 计划新增（尚未发布）

按 [ADR 0003 D7](../workbench-platform.md) 区分三种契约。`@tano.page/workbench/distro`
导出的 `WORKBENCH_API_VERSION` 为 `0.1.0`，底座契约处于实验期。至少经过自家发行版和示例一个完整周期验证后才能冻结 1.0。
领域服务和宿主工厂随 Core 同版发布，不用底座版本推断它们是否存在。本次不改变内核 ABI、Plugin V2 作者格式或 CloudExtension v1。

### 通过贡献注册表使用领域服务

从 `@tano.page/workbench/distro` 导入 `useWorkbenchContributions`，在当前 Pinia 上按需解析
`registry.service('plans')` 和 `registry.service('assistant')`。模块卸载后解析结果为
`undefined`，调用方应隐藏相应操作，并在重载时重新解析，不能跨卸载缓存旧句柄。

| 入口 | 新增行为 |
| --- | --- |
| `plans` | `canEdit(record)` 核对来源及写权限。`setCompleted(record, completed)` 复核权限，遵循审阅锁与状态同步规则，按快照条件写入。`createPersonal(draft)` 使用个人计划存储并返回持久化记录。 |
| `assistant.assistant` | 响应式只读 `connections`、`connectionId`、`connection` 的平台和托管标志、`sessions` 和 `session.connectionId`。`selectConnection(id)` 沿用忙碌保护与持久化逻辑。 |
| 同一助手句柄 | `canTranscribeApi` 和 `transcribeAudio(request, signal)` 复用已有连接，支持取消，无需再次启动外壳控制器。 |
| `assistant.openForDocument(documentId, prompt?)` | 按文档打开，可预填草稿，不发送。加载、忙碌、应用修改或不可用时返回 false，保留草稿。`openPage` 仍接受会话 ID。 |

### 独立入口

| 包路径 | 用途 |
| --- | --- |
| `@tano.page/distro-docs/distro/runtime` | 注册工作台前选择 `nativeAssistantTransport()` 或 `demoAssistantTransport()`。`browserAgentInbox(namespace)` 由调用方按账号和主机区分命名空间，沿用 Web Locks 与版本比较写入。 |
| `@tano.page/distro-docs/distro/icons` | `modelIcon` 与 `connectionBrandIcons`。 |
| `@tano.page/distro-docs/distro/testing` | `createAssistantFixture(pinia)` 仅供测试。按实例设置连接、会话、忙碌状态和草稿，通过 `sessionId`、`draft` 和公开助手句柄断言。 |
| `@tano.page/workbench/distro/plugin-host` | `createNativePluginServices()`、`createNativePluginConnections()` 只在本地桌面适配器注入。在线工作区不能继承本机权限。 |
| `@tano.page/workbench/distro/plugin-trial` | `createPluginTrialWorker(source, { onCall, onLog, onError, signal })` 创建独立试跑沙箱。`activate()` 只激活一次，`invokeCommand(id, payload)` 调命令，`dispatch('message' 或 'action', name, payload)` 分派视图事件。调用方在 `onCall(method, params)` 模拟效果，在 finally 中 `dispose()`。 |

### 维护和迁移

`npm run distro:api:check` 对比[签名快照](../../../packages/workbench/api/distro.api.txt)，覆盖上述服务和各子路径。审阅契约变更并更新本页后，用 `npm run distro:api:update` 同步快照。
W4 将文档发行版和工作区拆包。原宿主的 `workspace.files` 保留过滤后的 Markdown 列表与读取接口，受信工作区模块用 `workspace.file-navigation` 提供文件导航，避免重复注册。

Cloud 的 D6 迁移仍余 19 处。若本批 API 随 Core 0.21.0 发布且消费方在 0.21.x 完成迁移，保留整个 0.22.x 后，最早可于 0.23.0 删除旧入口。发布时间或迁移推迟时，删除窗口相应顺延。
