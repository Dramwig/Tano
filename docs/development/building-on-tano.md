# 在 Tano 上构建（Building on Tano）

> SPDX-License-Identifier: Apache-2.0

Tano 是一个通用工作台底座（L0 微内核 + L1 通用外壳 + 可选 L2 领域模块组 + L3 发行版）。第三方仓库只需安装已发布的 `@tano.page/*` npm 包（以及可选的 Rust `tano-host` / `tano-native` crate），即可构建无文件工作区或带文件工作区的自定义桌面 / Web 工作台，无需 fork SDK 或依赖同页文档业务代码。

## 一、四层包边界与选择

| 层级 | 包 / Crate | 说明 | 什么时候需要 |
| --- | --- | --- | --- |
| L0 内核 | `@tano.page/kernel` | 零依赖微内核：模块生命周期、能力表、等待态、热替换、沙箱执行器、恢复 | 所有发行版必选 |
| L0 协议 | `@tano.page/protocol` | 通用协议、Plugin V2 清单、`@tano.page/protocol/distro` 发行版契约 | 所有发行版必选 |
| L1 底座 | `@tano.page/workbench`、`tano-host`（Rust） | 窗口、布局、标签、命令、设置、通知、主题、AUTP、贡献注册表、发行版合成器、最小桌面宿主 | 构建工作台外壳必选 |
| L2 文件工作区 | `@tano.page/workspace`、`tano-native`（`storage` feature） | 可选文件工作区（File-Native 契约、条件写入、三方合并、`.tano/` 信任） | 需要本地文件夹工作区时按需引入 |
| L3 同页发行版 | `@tano.page/distro-docs` | 同页文档工作台业务模块与出厂清单（含 `@deprecated` 兼容代理） | 仅在扩展同页文档产品（如 `Tano-cloud`）时引入 |

## 二、底座 API 版本与契约稳定性（ADR 0003 D7）

从 `@tano.page/protocol/distro` 或 `@tano.page/workbench/distro` 导入：

- `WORKBENCH_API_VERSION`：当前为 **`0.1.0`**（实验期 `0.x`，经自家发行版与外部模板跑通完整周期后再冻结 `1.0.0`）。
- `isCompatibleWorkbenchApi(requiredRange, current?)`：校验发行版清单声明的 `workbenchApi` 范围（支持精确版本 `"0.1.0"` 与 caret `"^0.1.0"`）。
- 签名快照与回归门禁：
  - 内核 ABI：`packages/kernel/api/public.api.txt`（`npm run kernel:api:update`）
  - 底座与发行版公开接口：`packages/workbench/api/distro.api.txt`（`npm run distro:api:check` / `npm run distro:api:update`），变更说明见 [distro-api.md](../architecture/workbench/distro-api.md)。

## 三、公开贡献点参考（`@tano.page/workbench/distro`）

通过 `useWorkbenchContributions(pinia).register(groupId, contributions)` 登记贡献，卸载模块时调用返回的注销函数自动清理：

| 贡献点 | 对应能力 | 用途 |
| --- | --- | --- |
| `resources` | `workbench.resources` | 登记资源 URI scheme（如 `file:`、`view:`、`hello:`）与解析器 |
| `buffers` | `workbench.buffers` | 登记多提供方缓冲（`list` / `isDirty` / `flush` / `describeConflict`），统一参与关闭/退出/级联停用预检 |
| `tabViews` | `workbench.factory.tab-views` | 注册标签页视图与默认 `home` 根视图 |
| `sidebarItems` / `headerItems` / `topbarItems` | 对应 `workbench.factory.*` | 侧栏视图、顶栏操作项与面包屑 |
| `viewToolbarItems` / `viewStatusItems` / `viewActionItems` | `workbench.view-toolbar` / `view-status` / `view-actions` | 按资源 scheme 或视图匹配的面板工具栏、状态与动作菜单 |
| `commands` / `commandSources` | `workbench.factory.commands` / `command-sources` | 静态或动态命令面板条目与快捷键 |
| `agentTools` | `workbench.agent-tools` | 贡献 Agent 工具（支持 D10 `before-execute` `bail` 策略拦截） |
| `settingsPages` / `settingSections` / `settings` | 对应 `workbench.factory.*` | 声明式设置页、分区与设置项 |
| `regions` / `services` / `uiTreeProviders` | 对应 `workbench.factory.*` | 命名 UI 插槽区域、可按需解析的领域服务与 AUTP 语义树子树 |

> 模块在卸载后其 `registry.service(id)` 会返回 `undefined`；消费方必须按需解析并在缺席时优雅降级，不得跨卸载缓存句柄。

## 四、发行版清单与分层覆盖（`DistroManifest` / `DistroOverlay`）

根清单与覆盖层契约定义在 `@tano.page/protocol/distro`，组合与诊断函数位于 `@tano.page/workbench/distro`：

- **`DistroManifest` 公共字段（D6）**：
  - 基础字段：`manifestVersion: 1`、`id`、`name`、`version`、`shell`、`modules`
  - 产品与宿主元数据：`product`（名称/图标/关于链接/更新通道/默认语言）、`workbenchApi`（如 `"^0.1.0"`）、`rootView`（无工作区时的根视图 URI，如 `"view:hello"`）、`defaultLayout`、`features`、`native`（`{ hostOnly?: boolean, features?: string[] }`）
- **分层覆盖与来源诊断（D11）**：
  - 使用 `composeDistro(base, overlays)` 按 `base -> product -> dev -> user` 合成最终清单并追踪字段级来源 `provenance`。
  - 使用 `describeWorkbenchDistro(...)`（只读脱敏）或命令行 `npm run distro:dump -- --distro minimal` 检查最终生效清单、等待原因与恢复指引。
  - 模块依赖顺序由 `requires` / `provides` 拓扑自动决定，不再依赖手写 `order`。

## 五、从 `create-tano-app` 模板快速开始

仓库内提供完全独立的第三方模板 [examples/create-tano-app](../../examples/create-tano-app/README.md)，仅依赖 `@tano.page/kernel`、`@tano.page/protocol`、`@tano.page/workbench`（零 `@tano.page/workspace` 与 `@tano.page/distro-docs` 依赖）：

```powershell
# 1. 复制 examples/create-tano-app 到新仓库
npm install
npm run typecheck
npm run build
npm run dev
```

若需要最小桌面宿主（仅窗口、托盘、看门狗、打印、凭据存储与模块化 IPC，不含文件工作区/Git/邮件/SSH），可直接链接 `tano-host` crate，参考 [examples/workbench-host-minimal](../../examples/workbench-host-minimal/README.md)；前端通过 `@tano.page/workbench/platform` 的 `getNativeHostCapabilities()` / `nativeInvokeOptional()` 查询已链接能力，未链接命令自动表现为能力缺席而不报错。

### 本地验证隔离第三方构建

在 Tano 仓库根目录运行以下命令，可把模板复制到仓库外临时目录，仅安装导出的 `@tano.page/*` tarball 并执行 `tsc --noEmit` 与 `vite build`：

```powershell
npm run core:registry:prepare
npm run template:smoke
```
