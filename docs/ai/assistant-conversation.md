<!-- // SPDX-License-Identifier: Apache-2.0 -->
# 可改写的助手对话界面

在支持沙箱的主窗口启用 `agentKernel` 后，助手标题栏提供对话界面选择器。初次打开时使用出厂 Vue 面板。「启用可改写的对话界面」通过内核审批安装 `agent.chat@1.0.0`。选择「出厂界面」可以立即返回；「恢复出厂对话界面」确认后卸载沙箱，保留历史版本。辅助窗口与移动端使用出厂面板。

## 模块与版本

协议入口为 `@tano/protocol/assistant-conversation`，版本常量为 `CONVERSATION_VIEW_PROTOCOL = 1`。模块 ABI 与无界面 `agent.suite` 的自举契约均为 1。Core 的 Workbench 包通过 `@tano/workbench/agent-chat` 导出 `factoryAgentChat`。随出厂发行版提供的 `agent.chat` 源码包含 manifest、Worker 和三份 UI 文件。

用 `kernel_checkout({id:"agent.chat"})` 签出当前版本，尚未启用时得到出厂源码。使用 `kernel_read_module_source` 列举文件和哈希，读取和编辑目标文件，更新 manifest 的 version，然后预检、安装。工作副本安装后的来源为 user。可在 `kernel_capabilities` 中查看当前提供者的能力说明和配置约束。

## 快照与更新

Worker 通过 `kernel.capability("assistant.session").snapshot()` 取得初始投影。它包含会话 id、标题、locale、readOnly、run、draft、starters、viewState 和最新消息。run 表示运行阶段、是否可停止与排队条数。draft 包含文本和引用对象。宿主保存真实消息、草稿和队列。滚动位置与展开项可由视图以最多 4096 个 UTF-8 字节的 JSON 保存。超出上限的值会被拒绝，保留上一份已接受的状态。

消息以 id 标识，角色为 user 或 assistant。每条消息的 parts 可以包含以下内容。

| kind | 内容 |
| --- | --- |
| text | 纯文本、宿主 Markdown 渲染并净化的 HTML、truncated 标志 |
| tool | 调用标识、宿主标签、运行状态和摘要 |
| proposal | 提案标识、类别、标题、状态、摘要、差异片段及可用操作。扩展卡片标为 custom，完整内容由宿主展示 |
| question | 请求标识、问题、选项、多选标志和回答状态 |
| image | 有大小上限的栅格缩略图 data URL 与替代文字 |
| notice | 级别与文本 |

默认窗口为最近 50 条；字节预算优先。用最早消息的 id 调用 `loadEarlier(beforeId)` 取得上一页。文本被截断时，`readPart(messageId, partIndex, offset)` 返回 text 和下一段偏移，next 为 null 表示结尾。偏移量以 JavaScript 字符串的 UTF-16 码元计数。当前连接的检查结果、可用额度和助手错误也可作为 notice 出现在投影中。

长草稿的首段包含最多 2048 个码元和一个 `continuation`。使用 `readDraft(continuation, offset)` 逐段读取，直至 `next` 为 null。草稿或会话变化会使旧标识失效。视图写入较长草稿时，选择一个本次传输专用的标识，按顺序调用 `writeDraftChunk(transfer, offset, text)`，每段最多 2048 个码元。最后调用 `finishDraft(transfer, "setDraft" | "send", mentions)` 一次提交。传输上限为 512000 个码元。宿主核对原草稿与会话，冲突会返回 `draft_changed`。候选期这两个写方法也按暂存规则处理。

订阅 `conversation.snapshot` 和 `conversation.patch` 事件。快照用于初始化、切换会话和重新同步；补丁按 id 增加、替换或删除消息，也可以替换 run 或 draft。补丁带 sessionId 和递增 revision。版本跳跃时重新请求快照，忽略过期版本。流式变化合并至每秒最多十次。Worker 通道上限为 64 KiB；UI 通道上限为 16 KiB，出厂 Worker 将较大内容拆包，并在 UI 端重组。类型守卫与可序列化 JSON Schema 均从协议入口导出。

UI 在仅允许脚本的不透明来源 iframe 中运行。异步 Clipboard API 写权限未委派。实现复制按钮时，可以在用户点击事件内选中助手的 text 部件纯文本，执行浏览器支持的文本复制操作。

## 意图

| 调用 | 作用 |
| --- | --- |
| `send(text, mentions)`、`stop()` | 发送或停止生成，运行时使用宿主队列。mentions 为引用 id 数组 |
| `setDraft(text, mentions)`、`setViewState(json)` | 更新宿主草稿或不透明视图状态 |
| `searchMentions(query)`、`openReference(id)` | 搜索至多 20 项，取得 id、标题、路径和类型。通过宿主打开当前工作区引用 |
| `applyProposal(id)`、`undoProposal(id)` | 请求采纳或撤销当前会话提案 |
| `rejectProposal(id)`、`openProposal(id)` | 拒绝提案或在可信宿主中打开完整卡片 |
| `answerQuestion(id, answers)` | 回答当前等待中的请求，每题携带 questionId 与答案 |
| `newSession()` | 经宿主开启新会话 |
| `loadEarlier(beforeId)`、`readPart(messageId, partIndex, offset)` | 请求历史消息与长文本 |

发送每分钟最多六次，回答每分钟最多二十次。达到上限返回 `{ok:false,reason:"rate_limited"}`。用户来源的采纳和撤销会在 iframe 外显示摘要与差异。用户拒绝时返回 `{ok:false,reason:"declined"}`。宿主最多等待确认 120 秒，超时自动关闭并返回 approval_timeout。出厂来源通过既有提案审阅和条件写入流程执行。CloudExtension v1 的 `proposalCard` 继续使用 Vue 组件。

## 候选隔离与探针

模块需声明 `assistant.session` 和带 `config: {}` 或 `{title}` 的 `assistant.conversation`，提供 UI 文件。声明 root 或 workbench.views 会使对话绑定预检失败。候选阶段所有读取只投影固定的样例会话。候选写入返回 `{ok:false,reason:"staged"}`。

探针在观察窗口之后发送样例快照，检查界面中可见的用户消息与助手文本。收到 `conversation.probe` 事件时，Worker 须依次对 `assistant.session` 调用 `setDraft`、`send`、`applyProposal` 和 `answerQuestion`。宿主核对实际暂存调用。任一步失败，原视图继续工作。通过后同一调用者句柄转为 active，宿主开始推送真实会话。

语音、附件、斜杠和工作流命令、连接与模型设置、灯箱、行内助手、收件箱等完整功能可在出厂面板使用。
