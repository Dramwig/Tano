# Tano 文档

[English](../../README.md) | 简体中文 | [繁體中文](../zh-tw/README.md) | [日本語](../ja/README.md) | [Español](../es/README.md) | [Deutsch](../de/README.md) | [项目 README](../readme/README_ZH.md)

Tano 是一个以真实文件为内容源、让人与 Agent 在同一页工作的 File-Native Workspace。可以从[本地开发](local-development.md)开始运行桌面应用或浏览器演示，再按领域阅读下面的文档。

## 基础入门指南（多语言对称）

| 指南 | 主题 |
| --- | --- |
| [本地开发](local-development.md) | 环境要求、启动与检查 |
| [架构](architecture.md) | 存储分层与工作区身份 |
| [Agent 工作流](agent-workflow.md) | 本地 MCP 与条件写入 |
| [备份与恢复](backup-recovery.md) | 备份内容与恢复机制 |
| [构建与发布](releases.md) | 桌面安装包与签名更新 |
| [许可与范围](license.md) | Apache-2.0 许可与第三方说明 |

## 架构与存储（`architecture/`）

| 文档 | 主题 |
| --- | --- |
| [Workspace Contract v1](../../architecture/workspace-contract.md) | File、Object、View、稳定身份、来源和冲突规则 |
| [产品方向：File-Native Workspace](../../architecture/product-strategy.md) | 产品定位、竞争边界、当前状态和交付顺序 |
| [ADR 0003：通用工作台底座](../../architecture/workbench-platform.md) | 分层、可选工作区与发行版契约 |
| [ADR 0004：独立执行服务与 Agent 运行时](../../architecture/execution/execution-service.md) | 四类隔离执行后端、任务状态机、三级风险审批、条件写入产物回流与对象溯源 |
| [ADR 0005：强自举与可组合产品](../../architecture/workbench/composable-product.md) | 可生成边界与种子（含最小模型连接）、通用原生原语、stage → 审批 → 用户层统一路径、选择压力、套件与档案、双重验收（已接受） |
| [ADR 0006：终态与上位原则](../../architecture/vision/regenerable-substrate.md) | 可再生的个人软件基底：取舍顺序、四类东西、五项终态检验、无模型可用、设计原则（已接受） |
| [ADR 0007：意图型贡献点与可替换外壳](../../architecture/workbench/replaceable-shell.md) | 底座拆为信任机制、中性协议与可替换外壳；`1.0` 之前完成贡献点意图化（已接受） |
| [W3.5 执行计划](../../development/workbench-module-composition.md) | 动态模块依赖、能力事件与发行版组合的逐项实施和验收 |
| [Cloud Extension API (EN)](../../architecture/cloud-extension.md) | 可选云端扩展契约与双仓库边界 |
| [Git 与版本历史](../../architecture/git.md) | 本地 Git 查看与云端历史边界 |
| [工作区同步与 Git 后端](../../architecture/git-sync.md) | 工作区同步架构与 Git 后端 |
| [Reliable Sync / Cloud](../../architecture/reliable-sync.md) | 可靠同步契约与边界 |
| [长文档渲染性能](../../architecture/long-document-performance.md) | 长 Markdown 文档渲染优化 |
| [本地工作区打开性能](../../architecture/workspace-opening-performance.md) | 工作区启动与索引性能 |

## AI 与 Agent（`ai/`）

| 文档 | 主题 |
| --- | --- |
| [Agent Gateway v1](../../ai/agent-gateway.md) | 本地 stdio MCP Gateway 协议与提案流程 |
| [Tano 助手](../../ai/assistant.md) | BYOK 连接、参考文档、修改审阅与外部提案 |
| [内置助手真实模型验收](../../ai/assistant-evaluation.md) | 固定中文材料、离线检查、耗时用量与人工评分 |
| [AI / LLM 共同工作规划](../../ai/ai-collaboration.md) | 现有实现、验收边界与后续接入路线 |
| [聊天与助手的产品边界](../../ai/chat-and-assistant.md) | 云端聊天与本地 Agent 的边界、通用扩展视图 |
| [Agent 诊断与开源 Core 贡献指南](../../ai/agent-core-contribution.md) | 脱敏诊断与开源 Core Issue/PR 规范 |

## 插件体系（`plugins/`）

插件是 Plugin V2 作者格式的沙箱域模块，不是与内核并列的另一套体系。设计功能前先读 ADR 0001/0002；执行域判断规则与常见误判见第一方模块开发提示词。

| 文档 | 主题 |
| --- | --- |
| [第一方模块开发提示词](../../plugins/first-party-plugin-prompts.md) | 模块化设计规则、反模式、现状缺口与各模块任务提示词 |
| [插件开发与工作区管理](../../plugins/plugins.md) | 跨端插件、管理员规则、SDK 与开发工具 |
| [插件 API v1 参考与迁移](../../plugins/plugin-api.md) | SDK 方法、Vue/React 模板、兼容性与迁移 |
| [插件目录与发布](../../plugins/plugin-catalog.md) | 在线投稿审核、自托管目录、版本与撤回 |
| [下一代插件系统与 AI 可塑软件蓝图](../../plugins/plugin-ecosystem-blueprint.md) | 分层信任、双层作用域、七大扩展面与 Plugin Forge |
| [主题插件与样式契约 v2](../../plugins/theme-plugins.md) | 主题变量、布局插槽与样式契约 |
| [Excalidraw 插件](../../plugins/excalidraw.md) | 内置离线白板插件与 `.excalidraw.md` 格式 |

## 产品功能与集成（`features/`）

| 文档 | 主题 |
| --- | --- |
| [数据表](../../features/data-tables.md) | 独立记录、类型字段、视图、公式、CSV 与冲突恢复 |
| [文件夹首页](../../features/folder-home.md) | README 首页、识别设置和文件树导航 |
| [建议编辑](../../features/suggesting.md) | 修订建议与审阅流程 |
| [团队持续工作](../../features/team-workflows.md) | 团队协作工作流 |
| [第三方账号导入配置](../../features/account-import.zh.md) ([EN](../../features/account-import.md)) | OAuth 应用配置、连接方式与导入范围 |
| [Outlook 邮件登录](../../features/outlook-mail-oauth.md) | 桌面 OAuth 应用注册、构建与联调 |
| [日历与 Todo 同步](../../features/planning-sync.md) | 独立连接、账号配置与文件导入 |
| [共享 JavaScript 的辅助窗口](../../features/auxiliary-windows.md) | 多窗口共享运行时架构 |
| [平台复制格式](../../features/clipboard-formats.md) | 跨平台剪贴板格式规范 |
| [界面语言](../../features/i18n.md) | 界面国际化规范 |
| [Windows 右键打开](../../features/windows-shell.md) | 安装时可选的右键菜单与独立 Markdown 文件 |
| [Office 附件预览 (EN)](../../features/office-preview.md) | 内置只读 Excel/Word/PowerPoint 预览与限制 |
| [文件图标主题 (EN)](../../features/file-icon-themes.md) | 内置与自定义文件图标主题 |
| [按钮提示 (EN)](../../features/ui-tooltips.md) | Tooltip 文案与交互规则 |

## 工程开发与发布（`development/` & `release/`）

| 文档 | 主题 |
| --- | --- |
| [功能开关](../../development/feature-gating.zh.md) ([EN](../../development/feature-gating.md)) | `dev`/`stable` 功能开关与生命周期 |
| [在 Tano 上构建](../../development/building-on-tano.md) | 公开底座 API（`0.1.0`）、贡献点、发行版清单与 `create-tano-app` 模板 |
| [分支与集成策略 (EN)](../../development/branching.md) | `--no-ff` 合并规范与分支流程 |
| [本地验证与手动 Actions (EN)](../../development/local-validation.md) | 本地验证矩阵与缓存清理规则 |
| [手机与平板开发 (EN)](../../development/mobile.md) | Android、iPhone/iPad、响应式布局与本机验证 |
| [Core 包分发 (EN)](../../release/core-distribution.md) | npm 与 Rust crate 统一版本发布与同步 |
| [Core 发布自动化 (EN)](../../release/release-automation.md) | 协调版本发布与更新日志流程 |
| [Tano Local 官方构建 (EN)](../../release/local-release.md) | Local 版构建、校验与 provenance |

## 政策与合规（`policy/`）

| 文档 | 主题 |
| --- | --- |
| [Tano Local 代码签名政策](../../policy/code-signing-policy.zh.md) ([EN](../../policy/code-signing-policy.md)) | Local 签名范围、职责及当前状态 |
| [Tano Local 隐私说明](../../policy/local-privacy.zh.md) ([EN](../../policy/local-privacy.md)) | 本地数据、联网请求及第三方连接 |
| [SignPath 申请材料 (EN)](../../policy/signpath-application.md) | 英文项目介绍、公开证据及提交检查 |
| [第三方声明 (EN)](../../policy/THIRD_PARTY_NOTICES.md) | 第三方依赖许可声明 |
