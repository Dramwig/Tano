# 插件浏览器失败分类（2026-12-12）

## 范围与基线

在 `Tano` 仓库 `dev` 分支（HEAD `766c647`，工作树保留既有未提交改动）运行：

```text
npm run test:plugins:browser -- --reporter=line
```

结果：354 个用例，295 passed，59 failed，退出码 1。用户先前记录为 294/60，本次单 worker 复跑存在 1 个时序差异。原始输出保存在 `artifacts/plugin-browser-current.log`。

`docs/plugins/first-party-plugin-prompts.md` 的架构前提已阅读。该文件要求第一方模块从发行版清单派生，市场“内置”只呈现出厂沙箱模块启停，出厂受信模块在“设置 → 功能模块 → 模块管理”管理，编辑器输入规则属于声明式 `editor.input-rules` 能力。当前工作树存在大量用户未提交改动，未在分类前重置或覆盖。

修复后的全量复跑：354 个用例，319 passed，35 failed，退出码 1。a 类 20 个与 b 类 1 个均已消失，剩余失败属于 c 类。原始输出保存在 `artifacts/plugin-browser-final.log`。失败数量从 38 降到 35 是浏览器时序波动，c 类基线复跑仍以独立 worktree 的 85/41/44 结果为证。

## 分类原则

- **a（20）**：失败来自 `editorInputRules` 已转 stable 后，浏览器断言仍寻找旧的 `中文输入优化` 区域、旧设置行为，或把中文映射当作编辑器内部转换。测试已适配规则注册表和新设置键，同时修复了一个使第一方规则模块没有启动并注册规则的产品缺陷。
- **b（1）**：失败直接命中本轮 F0/G2 变化。该项仍使用旧的出厂插件计数，属于测试适配问题。其他本轮相关的出厂清单、市场内置分区、功能模块页和懒激活用例本次已通过。
- **c（38）**：与本轮无关的既有 UI、locale、时序、玻璃效果、助手 fixture 或编辑器行为问题。已在 `993f912^`（`c08b366`）干净 worktree 复跑，目标套件 85 个用例中 44 个失败，覆盖并重现本次 c 类失败。原始输出保存在 `C:/Users/Freesia/.codex/worktrees/tano-pre-993f912/artifacts/pre993-c.log`。

## a 类：旧中文输入断言（20）

1. `tests/e2e/editor/chinese-input-browser.spec.mjs:26:37` writes input spacing to Markdown (visual)
2. 同上 (source)
3. `:73:1` Chinese input settings are separate, off by default, searchable and saved
4. `:92:37` maps typing and committed IME input, preserving paste (visual)
5. 同上 (source)
6. `:137:37` inserts mapped punctuation without Chinese DOM mutations (visual)
7. 同上 (source)
8. `:178:37` handles a Pinyin key and its committed composition exactly once (visual)
9. 同上 (source)
10. `:214:36` recognizes Chinese Markdown positions (visual)
11. 同上 (source)
12. `:226:4` Chinese syntax `1。` (visual)
13. 同上 `···ts` (visual)
14. 同上 `【【页面】】` (visual)
15. `:226:4` Chinese syntax `1。` (source)
16. 同上 `···ts` (source)
17. 同上 `【【页面】】` (source)
18. `:237:1` Chinese slash opens block menu and highlight stays literal while typing
19. `:248:35` committed IME syntax (visual)
20. 同上 (source)

首要错误包括找不到 `getByRole('region', { name: '中文输入优化' })`、中文标点未转换为 Markdown ASCII（例如 `》`）、富文本节点和源码断言仍期待旧的编辑器内部转换，以及斜杠菜单定位失败。

复核后确认其中包含产品缺陷。内核沙箱出厂种子虽然已经加载到客户端内核，但工厂模块加载器默认不会在启动阶段执行 kernel-sandbox，恢复回调又把“存在持久化状态”误当成“用户已禁用”。因此 `tano.editor.chinese-input` 没有激活，声明在清单中的 `editor.input-rules` 规则也没有进入主机注册表。修复包括让工作台启动默认 kernel-sandbox、只跳过明确禁用的出厂种子，并在沙箱模块加载后把清单中的声明式规则绑定到编辑器注册表，卸载时撤销绑定。修复后中文输入套件 20/20 通过。

测试改为定位 `editor.inputRule.tano.editor.chinese-input.*` 稳定设置键，并按所有规则行操作。源码编辑器的断言保留最终 Markdown 结果，避免把 CodeMirror 在 IME 提交期间暴露的短暂 DOM mutation 当成产品接口。

## b 类：本轮模块行为导致的旧断言（1）

21. `tests/e2e/workbench/navigation-browser.spec.mjs:216` plugin explorer opens detail pages and restores independent sidebar views

失败断言为 `.plugin-explorer` 中精确查找 `已安装 2`。F0 已将出厂沙箱模块从发行版清单派生，插件浏览器的系统/出厂条目数量已经变化，测试应依据当前清单或行为断言，不写死旧数量。

## c 类：既有问题（38）

22. `tests/e2e/editor/editor-arrow-down-browser.spec.mjs:30:3` ArrowDown exits the final visual line of `- 第一项`
23. `tests/e2e/editor/editor-mode-browser.spec.mjs:8:3` suggestion mode preserves reading position on entry and exit in source
24. `tests/e2e/workbench/auxiliary-workbench-browser.spec.mjs:213` the glass settings modal keeps the same wallpaper framing when its zoom finishes
25. `tests/e2e/workbench/auxiliary-workbench-browser.spec.mjs:1052` settings edits update the actual main and auxiliary editors immediately
26. `tests/e2e/workbench/conversation-browser.spec.mjs:34:1` factory conversation shares the live draft and restores the trusted panel
27. `:72:3` scripted model edits the chat through agent.suite and preserves a draft across activation
28. `:96:3` long drafts round trip beyond the iframe packet limit and latest host references survive activation
29. `:110:3` hot replacement preserves folded tools and projects current connection notices
30. `:138:3` binding probes reject missing rendered sample and missing staged send while retaining the old UI
31. `:149:3` records the candidate wire, reads return fixtures, send is staged, model remains idle
32. `:199:3` factory send, mentions, stop, questions and direct proposal adoption use one host session
33. `:227:3` opens the original extension card in a trusted host dialog
34. `:257:3` restores the installed view at startup and keeps its version history after removal
35. `:277:3` interrupted activation boots into the trusted panel with a notice
36. `:287:3` sidebar resize and tab drag pass over the conversation frame, menus remain hittable
37. `:341:3` measures visible streaming latency, paging and switching with 300 messages
38. `:404:3` host confirms user-origin apply and preserves proposal contents when declined
39. `tests/e2e/workbench/locale-browser.spec.mjs:6:78` localized starter prompts with zh-CN UI
40. `:6:78` localized starter prompts with en-US UI
41. `:6:78` localized starter prompts with zh-TW UI
42. `:6:78` localized starter prompts with ja-JP UI
43. `:6:78` localized starter prompts with es-ES UI
44. `:6:78` localized starter prompts with de-DE UI
45. `tests/e2e/workbench/locale-browser.spec.mjs:62` switches desktop pages live, preserves document content and remembers the language
46. `tests/e2e/workbench/sandbox-contributions-browser.spec.mjs:69` keeps a contributed timer alive, replaces it in place and withdraws its entries
47. `tests/e2e/workbench/settings-previews-browser.spec.mjs:22` theme presets only bounce when the user switches presets
48. `:59` saves, reapplies and deletes a custom theme without changing the active appearance on deletion
49. `:130:42` settings explain visual behavior with hover animations (zh-CN)
50. `:130:42` settings explain visual behavior with hover animations (en-US)
51. `:207` page title preview stays close to its row when the settings window gets narrower
52. `:235` spacing preview inserts literal spaces during individual keystrokes
53. `:260` folding preview animates in both directions without rescaling headings
54. `:314` Mermaid setting preview reserves its height and fades in the rendered diagram
55. `:351` setting previews stay informative without motion and explain disabled controls
56. `tests/e2e/workbench/settings-window-browser.spec.mjs:78:4` home settings tab with a workspace open
57. `:78:4` home settings tab without a workspace
58. `:78:4` home settings tab in a narrow window without a workspace
59. `tests/e2e/workbench/shortcut-settings-browser.spec.mjs:89` shows and independently edits multiple redo keys, persists them, and routes live editor input

基线复跑 `993f912^` 的结果重现了上述 c 类问题。典型错误包括 P3 fixture board activation failed、locale starter reference 缺失、英文页面仍显示中文“通用”、旧设置页脚断言缺失、以及多项 45 秒时序超时。未跳过或删除任何用例。

c 类本轮没有直接改动产品或删改断言。低成本的 locale 页面标题问题实际牵涉设置注册表页面命名与多语言映射，不能只改一条断言掩盖行为差异。建议由 i18n/设置注册表负责人统一处理页面与分组标签翻译，再补跑 locale 全套。编辑器 ArrowDown、源码建议模式和设置预览交给编辑器/Workbench UI 负责人，conversation 的 P3 fixture 与 agent.suite 失败交给会话运行时负责人，sandbox timer 交给插件宿主负责人，shortcut 失败交给快捷键负责人。玻璃布局、跨窗口时序和辅助编辑器问题需要对应视觉/窗口专项处理。

## 缺口与处理计划

- a：更新浏览器测试到稳定的设置注册表/模块设置入口和声明式规则行为，保留输入、粘贴、IME、源码/富文本双模式覆盖。
- b：将插件浏览器数量断言改为从当前出厂清单或可见条目推导，并保留详情、启停、返回和独立视图断言。
- c：先修复低成本、明确的 UI/locale 文案断言或产品文案映射。编辑器玻璃/助手 fixture/时序问题需要专项负责人处理，不能通过跳过或删除用例让测试变绿。每类改动分开提交。

## 受限材料

目标仓库原本没有 `docs/plugins/first-party-plugin-prompts.md` 时，曾在 `Tano-cloud` 根目录尝试读取；实际文件位于本仓库 `Tano/docs/plugins/first-party-plugin-prompts.md`，已按实际位置阅读。
