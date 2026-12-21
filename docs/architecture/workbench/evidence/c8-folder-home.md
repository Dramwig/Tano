# C8 文件夹首页沙箱替换

> 2026-12-18 · Windows 11 x64 · 基于 ae15595881ee407774c9ceb03a9c978082dbd98a 的开发工作树

## D3 原语准入

原来的 `tano.folder-home` 由受信加载器注册 Vue 文件处理器。缩减发行版只装入文件工作区及原来的按需模块，打开目录标签时没有沙箱可注册嵌入式目录列表。原有 `workbench.views` 可以另开 iframe 标签页，不能占用既有目录标签，也不应复制目录数据或文件打开权限。向任意 Worker 传完整目录后再信任其返回的路径，会让布局模块同时获得文件名、组织结构和导航权限。

新增 `workbench.collections` 由受信 workbench 提供，内核不增加业务接口。它把一个声明式布局提供方绑定到宿主列表，可复用于目录、资源选择、查询结果等集合。每个配置只有一个最长 48 字符的小写槽名，申请方必须声明提供同名 `collection.<slot>`。槽位没有任意渲染回调，沙箱取得的句柄没有宿主观察方法。审批显示槽名和数据边界。受信渲染器也必须声明需要对应布局能力才可订阅。授权与激活信号绑定，卸载或替换后撤销。内核检查记录能力提供方、绑定和原有包摘要。

本次只实现 `directory` 消费端。受信工作区保留响应式列表、用户偏好读取、内部路径隐藏、图标加载和用户点击导航。原始目录项、名称、ID、路径、正文、用户偏好和点击均不通过 RPC。Worker 无网络、文件、凭据或进程授权。宿主在绑定后发一次无参数 `describe()`，限时 1500 ms，布局版本为 1。最多显示四列，名称必须第一且不可省略。只能选择预定义列、不重复的排序字段、布尔选项和两种封面策略。宿主不接收 URL、路径、脚本、CSS、命令或自定义文件行。错误、超时、未绑定或卸载均不挂载主窗口处理器。旧代回包和卸载后的点击失效。

## 产品接线与回退

- `packages/distro-docs/src/files/folder-home/` 的工厂包保留 ID，域改为 sandboxed，按知识库套件或独立选择启用。包摘要 `7e272296e914c46596c5a3e97f0263dab3117238686706d376b40ab2c7ce32df`。核对清单、摘要及 W35 的显式差异，保留历史快照。
- Worker 选择名称、修改时间、类型、大小四列，目录优先、名称自然排序，显示文档图标、按用户设置选用目录首页封面，并提供返回上级入口。工作区的 `collection.directory` 依赖可选。工作区与 Worker 先后加载均可绑定。文件树、转换事务和全局工作区设置本身仍属于文件工作区。
- 从受信域迁移时保留旧的停用意愿，新域已保存的选择优先。移动端和独立原生文件窗口原本不启动沙箱，继续由静态展示方案提供兼容。旧组件导出保留供下游使用，生产清单已移除对应的受信加载器。
- `agent.suite` 可以沿已有的 stage、批准、install 路径改写同一 ID 和能力的 Worker，无需编辑宿主。要恢复出厂包，使用 `enableFactorySeed('tano.folder-home')` 并完成审批。AUTP 仍看到真实目录标签和文件树行为，没有新增可上传文件内容的接口。

## 验证

- `npx playwright test apps/client/src/distro/composition.browser.spec.mjs --workers=1 --grep "folder view"` 成功。Chromium 真实 Worker 激活后通过工作区打开根目录，验证四列及隐藏内部文件。拒绝带路径、额外字段和不匹配槽名的三个候选且当前布局未变。测试代码提交同 ID 的用户包，经可信审批后变为单列倒序，逐行核对实际 DOM 顺序。卸载后 DOM、能力和处理器消失，旧引用无法匹配目录，重新批准工厂版本后恢复四列。此处使用测试作者编写的替换包，未计入 Agent 自主生成验收。
- `npm test -- packages/workspace/src/files/folder-home packages/workspace/src/workspace/distro/contribution.test.ts` 3 文件 6 项通过。拒绝越权布局、错误字段、超限列、伪造图标路径，覆盖过期响应、恶意替换降级、工作区撤销和原文件缓冲写入安全。另跑 19 文件 78 项通过，含 W35、发行版、组合档案、界面多语言和组件行为。
- `npm run typecheck -w @tano/client`、`npm run boundary:check`、`npm run structure:check`、`npm run distro:api:check` 通过，L2 直接跨域依赖为零。组合进程及构建范围见[组合证据](c6-composition.md)。
