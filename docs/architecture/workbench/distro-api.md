# 文档发行版和宿主公开接口变更

## 发行版模块曝光

发行版通过可选的 [DistroModuleEntry](../../../packages/workbench/src/kernel-host/factory/distro-manifest-schema.ts) 字段 exposure 和 hostModule 指定模块展示位置。marketplace 用于市场发现，builtin 用于内置组件，companion 用于宿主下的子适配器，experimental 用于实验区。hostModule 必须引用本发行版中的另一个模块或外壳。省略曝光字段时，非系统 Plugin V2 沙箱模块进入市场，其余模块归入内置组件。产品与开发覆盖层可调整这两个字段。

distroEntryExposure 读取归一化曝光等级。市场、内置沙箱组件、伴随组件和实验模块各有 listDistro 查询，伴随组件支持按宿主过滤。曝光字段仅影响发现和展示。

## ADR 0005 组合预览与设备档案（开发中）

底座保留实验性 0.x 契约。新增接口从 `@tano.page/workbench/distro/composition` 导入。套件、激活提示和可移植选择的纯数据类型也由 `@tano.page/protocol/distro` 提供。以下示例演示消费方如何在已有清单上增加套件。示例没有发布新发行版，也不影响同页或云端的当前默认值。

```ts
import { composeDistro, type DistroManifest } from '@tano.page/workbench/distro';
import { previewComposition } from '@tano.page/workbench/distro/composition';

function previewCloudTeam(base: DistroManifest) {
  const { manifest } = composeDistro(base, [{
    overlayVersion: 1, id: 'cloud.team', extends: base.id, layer: 'product',
    operations: [],
    suites: [{ op: 'add', entry: {
      id: 'cloud.writing', name: '团队写作', description: '在同一工作区内编辑文档',
      modules: ['tano.workspace', 'tano.editor.markdown'],
    } }],
  }]);
  return previewComposition(manifest, {
    version: 1, distroId: manifest.id, suites: ['cloud.writing'], modules: {},
  }, { platform: 'web' });
}
```

- 产品层可对 `suites` 做 `add`、`remove` 和 `replace`，可用 `seedModules` 追加受保护的恢复副本。套件不得引用种子。发布各通道套件前，先移除通道不可用的成员，桌面专属成员放在 `platformModules.desktop`。用户层只写 `enabledByDefault`，不能改写模块的功能开关、摘要、执行域或提示。
- `previewComposition` 从产品清单计算预览。调用方传入必需的 `baseModules`、宿主能力、当前启用意图、实际状态、受影响会话与权限说明。手动开关覆盖套件并集，移除手动键即可恢复跟随。升级快照在主动采用套件前保留。返回的 `resolved` 仅为依赖分析结果，运行状态由宿主提供。预览不安装模块、不审批权限。无处理方或用户主动搜索时用 `resolveActivationHints` 查找当前可用且未启用的候选。
- `parseCompositionSelection` 严格校验导入数据。`exportCompositionSelection` 只导出版本、发行版、套件、手动选择和可选首页标识。未知或本机缺席的选择保留在档案，不能传给加载器。凭据、用户授权、监听权限与会话永远独立管理。
- `createProfileStore` 通过 `ProfileBackend` 读写应用数据。浏览器演示的 `createBrowserProfileBackend` 只在同源浏览器存储内共享，依赖 Web Locks。订阅 `subscribe` 后，其他窗口收到失效事件应重新读取当前指针，按同一冲突保护规则切换。宿主必须自行处理草稿、任务与不可恢复的会话。
- 启动先 `read()`。无当前档案时以旧清单、原平台和功能开关调用 `readUpgradeSnapshot`，由原发行版提供旧会话存在标志和沙箱选项，再 `initialize(snapshot)`。空对象偏好也表示已有用户。回读摘要与格式正确后才切换指针。默认无旧状态返回 `null`。同页开发版使用 `initialize(snapshot, true)` 先提交首次选择基准，避免初次选择中断后把新会话误判为旧版。旧存储不删除，失败时继续使用旧状态。
- `preview(change, host)` 支持新建、复制、重命名、切换、更新和整档回滚。可信宿主以包含加载器身份的清单摘要绑定预览。`commit(ticket, host)` 先经 `prepare` 处理用户确认、草稿和任务，再在设备锁内核对内容和版本，由 `activate` 按依赖顺序执行，最后条件提交。返回 `cancelled`、`stale` 或 `conflict` 时不得重放票据。并发冲突可通过 `conflicts()` 和 `read(hash)` 读取双方，合并后须重新预览。激活或发布失败由 `restore` 恢复原组合，不能恢复已撤销授权。只有已提交的祖先可作为回滚目标。

- `createCompositionSession` 接收清单、平台环境、基座清单、档案存储与构建标识。宿主装配 `bind` 生命周期并在退出时解除绑定。Agent 只能经 `workbench.composition.propose` 提议，用户确认后才允许切换。沙箱的安装与授权仍由内核独立处理。可用 `sandboxViewId(moduleId, viewId)` 将沙箱视图转为可移植首页标识，宿主只解析实际已注册的首页。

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

## 种子安装记录与档案

`readSeedInstallations` 只返回经校验的本机安装摘要、启停选择和审批事件。宿主把只含 id、版本、摘要与已启用标记的副本传给 `CompositionSession.setInstallations`，不向发行版清单传入包或授予权限。组合预览的 `installations` 将当前种子选择与档案偏好分别列出，摘要变化会使旧预览失效。工作台自省使用 `generated` 来源和 `installed` 状态，不能据此推断模块正在运行。

用户层按已批准的 id 保存可移植意图。启用、停用和回滚均进入受信种子界面，按当前摘要复核。导入档案只会更改偏好，其他设备没有对应安装时继续显示缺席。档案回滚不恢复密钥、授权、监听或后台会话。

客户端为同一设备的档案修订保存本机安装版本索引。新建档案从空安装集合开始，复制或切换档案时引用已批准的版本，首次改写才分离副本。普通数据保留，独立种子与组合客户端不自动互认授权。`readInstallations` 绑定当前和目标的本机安装摘要，进入锁和发布前均重新检查。涉及已安装版本变化时通过 `confirmInstallations` 单独显示摘要及能力，取消后保持原状。`stageInstallations` 只能准备目标修订，完成档案条件发布后才可选中。缺少必要历史时停止并提示，不能改用其他档案下的包。待处理的其他窗口变更可用 `retryRefresh` 重试。

## ADR 0007 意图型贡献点与可替换外壳（`0.x` 迁移进行中，`1.0` 前完成；ADR 0007 已接受）

按 [ADR 0007](replaceable-shell.md) S2，公开贡献点在 `WORKBENCH_API_VERSION` 冻结为 `1.0` 之前迁为意图型（只描述模块提供了什么，不描述放在外壳的哪里）。纯协议常量与可选提示类型由 `@tano.page/protocol/contributions` 与 `@tano.page/protocol/shell-host` 提供：

| 意图型贡献点 / 能力 | 取代的旧位置型别名（`@deprecated`） | 说明 |
| --- | --- | --- |
| `views`（`workbench.views`） | `tabViews`（`workbench.factory.tab-views`） | 去掉标签页假设；支持可选 `hints` |
| `navigation`（`workbench.navigation`） | `sidebarItems`、`headerItems` | 导航入口；外壳决定摆放方式，可选 `hints.role` |
| `status`（`workbench.status`） | `topbarItems` | 全局状态项 |
| `viewActionItems`（`workbench.view-actions`） | `viewToolbarItems`、`documentToolItems` | 视图动作（吸收工具栏） |
| `shell.workbench.regions`（外壳私有） | `regions`（`workbench.factory.regions`） | 仅属出厂外壳 `tano.shell.workbench`，不进入公开 `1.0` 契约 |
| `shell.host` | 新增 | 单窗口唯一生效的外壳能力，由出厂外壳或替代外壳提供 |

过渡期内 `WorkbenchContributionRegistry` 与工厂能力加载器对新旧贡献点双向兼容；旧位置型别名计划在 `WORKBENCH_API_VERSION` 升至 `1.0` 时移出公开契约。
