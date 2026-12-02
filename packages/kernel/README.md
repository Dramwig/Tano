# @tano/kernel

工作台内核是 [ADR 0001](../../docs/architecture/agent-native-kernel.md) 的私有、零运行时依赖工作区包。宿主决定加载哪些受信模块。内核管理生命周期、能力、挂载和恢复。P1 中，桌面和浏览器客户端均可通过 `agentKernel` 开关将工作台作为单一出厂模块 `tano.workbench` 启动。

## 内核 API

| API | 行为 |
| --- | --- |
| `createKernel(options)`、`attachRoot(host)` | 创建实例并指定 `root` 宿主。内核为根挂载创建独立子容器。其他命名插槽登记占用关系。 |
| `load(module)`、`unload(id)` | 校验 ABI 和声明。受信域启动出厂模块，沙箱包交给宿主注入的执行器。卸载时中止作用域，并按登记逆序清理。 |
| `ModuleContext` | 通过声明读取或提供能力、挂载界面、登记清理、写入日志或上报失败。可选能力在每次查询时反映当前提供者。撤回必选能力会将使用者标记为失败。 |
| `swap(id, next, { observeMs })` | 保留旧模块，激活候选并按需迁移旧状态。候选挂载在隐藏且 `inert` 的容器中，写类能力返回 `staged`。观察通过后提交，失败时释放候选。 |
| `stage(pkg)`、`install(draftId)` | 校验包并生成内存中的草稿。经审批后运行候选，通过观察后保存已批准版本。 |
| `rollback(id)`、`exitTakeover()` | 重新审批后切换到已知良好版本，或退出当前接管并恢复上一位根挂载者。 |
| `restoreAfterBoot()` | 处理启动保护标记。正常启动时可恢复已批准的后台模块，接管窗口由用户重新批准。 |
| `inspect()` | 返回可序列化的模块状态、能力提供者、插槽归属、根接管栈、最近错误和版本摘要。 |
| `kernel.storage` | 宿主通过 `options.storage` 提供驱动。能力只暴露 `read` 和携带基线 hash 的 `writeIfMatch`。 |
| `enterRecovery(reason, signal?)` | 卸载模块并显示纯 DOM 恢复壳。宿主可通过 `recoveryCopy` 和 `restart` 提供文案和重启回调，默认重载出厂入口。 |

## 后续阶段

P2 由客户端注入沙箱执行器、应用数据仓库、启动保护、预检和审批。沙箱包提供经典 Worker 源码和可选的根界面，候选的读方法须由能力提供者显式标注。工作区模块加载、受信域提升和 Agent 自举留给后续阶段。
