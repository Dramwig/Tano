# Git 与版本历史

桌面本地工作区通过工作区菜单、顶栏状态入口或命令中心打开“Git 与同步”。Git 由出厂受信模块 `tano.git` 随应用提供，无需安装插件。

> **架构归属**：按 [ADR 0002](agent-kernel-full-modularization.md)，`tano.git` 是登记在发行版清单中的出厂受信模块（`origin: factory`、`domain: trusted`、`platforms: ['desktop']`、`localWorkspaceOnly: true`、`feature: 'desktopGitSync'`）。它需要原生 Git 写操作、系统认证与 `.tano/identities.json` 等工作区契约数据，因此运行在受信域，并通过以下两项内核能力对外协作：
>
> - `git.query`（只读，对沙箱开放）：提供 `status`、`diff`、`log` 查询。沙箱模块可通过 `usesServices`（经能力桥与内核审批）调用；旧版 `native.invoke('git.status' | 'git.diff' | 'git.log')` 保持兼容，内部改为经 `git.query` 路由。
> - `sync.backend`（不对沙箱开放）：提供同步后端接口（启用、停用、立即同步、状态、冲突列表）。外壳“工作区同步”入口通过可选依赖使用它，并由外壳仲裁同一工作区只允许启用一个同步后端的互斥规则。

“变更与历史”提供当前分支、暂存区/工作区状态、单文件差异和最近 30 条提交；“同步设置”管理 Git 自动同步配置。查询只读，不修改 Git 索引；同步仅在用户启用后执行。同页助手可通过 `git_status`、`git_diff`、`git_log` 只读工具读取仓库状态，并通过 `git_sync_now` 写工具发起需用户确认的同步提案；界面控件与高阶命令已接入 AUTP（启用/停用同步标注 `confirm` 风险）。

## 停用与重载

用户可在「设置 → 功能模块 → 模块管理」中停用 `tano.git`：

- 停用后立即停止 30 秒自动同步轮询及全部事件监听，隐藏“Git 与同步”面板、顶栏状态、工作区菜单入口、相关命令、AUTP 节点与助手工具，同时撤回 `git.query` 与 `sync.backend` 能力。
- 停用不会修改工作区源文件、`.git/` 目录、已有本地提交、远端配置或应用数据目录中的同步状态；工作区编辑与保存不受影响。
- 重新启用后，模块会从仓库状态与持久化同步配置自动重建分支、变更列表、后端状态与冲突记录。

旧版 Git 插件不会继续加载，也不再提供安装入口。原插件规则和缓存保留，不修改工作区源文件。网页、移动端和在线工作区不加载 `tano.git`，也不提供本机 Git。

完整使用方式与边界见 [Git 多端同步](git-sync.md)。
