# 插件浏览器失败分类（2026-12-12，2026-12-16 复核）

## 结论与复跑范围

**原全量剩余 35 项中，c 类 21 项（24–25、39–45、47–58），d 类 14 项（26–38、46）。** 分类依据是同一用例在 `5330c77` 和修复前 dev 上的差异。两端都失败归 c，只有修复前 dev 失败归 d。下方两张逐例表保留原编号、标题和位置。

此前使用的 `993f912^`（`c08b366`）已包含本轮 F0、M1 等改动，撤销以它认定既有问题的结论。以本轮开始前的 **`5330c77`** 为基线，修复前的 dev 固定为 `65b8f7c`。位置写作 `tests/e2e/workbench/<文件名>-browser.spec.mjs:行:列`，对应修复前版本。

### 2026-12-16 独立复核

在两个干净的临时 worktree 中分别执行 `npm ci`，使用 Windows、Edge 和仓库 Playwright 配置。按文件名和完整标题核对原编号 24–58，未跳过、删除或改写用例。只复核这 35 项，未运行全量浏览器套件。

| 提交与范围 | 通过 | 失败 | 复核结果 |
|---|---:|---:|---|
| `5330c77`，35 项，3 workers | 13 | 22 | 24、25、46 在界面就绪前超时，另行复跑 |
| `5330c77`，上述 3 项，单 worker | 1 | 2 | 24 遮罩透明度为 1，25 等不到“显示模式”，46 通过。合并复核结果为 14 通过、21 失败 |
| `65b8f7c`，基线通过的 14 项，3 workers | 0 | 14 | 26–38 在会话测试第 16 行失败，46 在沙箱测试第 21 行失败，均为注入后脚本未变 |
| `b7f6f69`，35 项，单 worker | 34 | 1 | 24 在 `prepare` 第 18 行等待 `.workspace-layout` 超过 5 秒，同一服务上单独复跑通过 |
| `b7f6f69`，预热后完整复跑，单 worker | **35** | **0** | 先在独立浏览器打开工作台，等待布局出现并关闭浏览器，再在同一 Vite 服务上连续跑完 35 项，耗时 4.3 分钟，零跳过、零重试 |

14 项 d 类共用一个根因。F0 调整了内核桥接代码的排版，旧测试依赖单行文本。已合入 dev 的 `ac1dd67` 只调整两份测试的注入匹配方式和报告。c 类的翻译、助手引用、设置预览和测试修复见 `16fb9ba`、`37f4aee`、`2bb8038`。

本机证据目录为 `artifacts/browser-recheck-20261216/`。`baseline.json`、`recheck.json`、`before.json`、`dev.json`、`dev-aux.json`、`warm.json` 记录各轮 Playwright 结果，`matrix.json` 按原编号对照。`bisect-<原编号>.log` 为逐例二分记录，`vite.json` 保存各提交的转换检查。两个临时 worktree 已删除。

### 原始结果与首次修复

| 版本与范围 | 通过 | 失败 | 说明 |
|---|---:|---:|---|
| 原始 dev 工作树 `766c647` 全量 | 295 | 59 | 含原有未提交修改 |
| a、b 修复后 dev 工作树全量 | 319 | 35 | 以此轮失败标题为本次范围 |
| `5330c77` 独立 worktree，上述 35 项 | 14 | 21 | npm ci 后单 worker 运行，另用 3 workers 复核，失败集合相同 |
| `65b8f7c` 干净提交，d 类 | 0 | 14 | 13 项在会话测试第 16 行失败，1 项在沙箱测试第 21 行失败 |
| `ac1dd67` 干净提交，d 类 | 14 | 0 | 单 worker，未跳过或删除用例 |

原编号 22（列表末行 ArrowDown）、23（源码建议模式阅读位置）及 59（多重重做快捷键）在第二轮全量中通过，未纳入 35 项，也未按新基线归类。d 类修复后未重跑全部 354 项。

## c 类既有问题（21 项，2026-12-15 已修复）

以下用例在 `5330c77` 和原报告的修复前 dev 都失败。本次以 `13acb13` 为起点，保留原编号、位置和标题。dev 渠道启用 `settingsRegistry`，复跑沿用该渠道，未切回旧版，也未跳过或删除用例。

**21/21 通过。** 其中 7 项只有测试过时，6 项是助手产品缺陷，8 项同时有旧断言和产品缺陷。表中的“混合”指最后一种情况。

| 原编号 | 原位置 | 用例 | 归因与改动 | 结果 |
|---:|---|---|---|---|
| 24 | `auxiliary-workbench:213:1` | the glass settings modal keeps the same wallpaper framing when its zoom finishes | 测试过时。遮罩根节点透明度为 1，改测分层淡入、缩放和壁纸取景。 | 通过 |
| 25 | `auxiliary-workbench:1052:1` | settings edits update the actual main and auxiliary editors immediately | 测试过时。先进入外观页，操作显示模式和字号数值框，再按页面 ID 验证工作区名、复制格式、快捷键及主副窗口同步。 | 通过 |
| 39 | `locale:6:78` | uses localized starter prompts with zh-CN UI and responses while preserving the document | 产品缺陷。切换开场提示丢失引用，保留并去重，验证简体中文提示、引用和响应。 | 通过 |
| 40 | `locale:6:78` | uses localized starter prompts with en-US UI and responses while preserving the document | 产品缺陷。切换开场提示丢失引用，保留并去重，验证英文提示、引用和响应。 | 通过 |
| 41 | `locale:6:78` | uses localized starter prompts with zh-TW UI and responses while preserving the document | 产品缺陷。切换开场提示丢失引用，保留并去重，验证繁体中文提示、引用和响应。 | 通过 |
| 42 | `locale:6:78` | uses localized starter prompts with ja-JP UI and responses while preserving the document | 产品缺陷。切换开场提示丢失引用，保留并去重，验证日文提示、引用和响应。 | 通过 |
| 43 | `locale:6:78` | uses localized starter prompts with es-ES UI and responses while preserving the document | 产品缺陷。切换开场提示丢失引用，保留并去重，验证西班牙文提示、引用和响应。 | 通过 |
| 44 | `locale:6:78` | uses localized starter prompts with de-DE UI and responses while preserving the document | 产品缺陷。切换开场提示丢失引用，保留并去重，验证德文提示、引用和响应。 | 通过 |
| 45 | `locale:62:1` | switches desktop pages live, preserves document content and remembers the language | 混合。默认页已变为通用且缺译。补译并检查 General、各页英文标题、溢出、重载记忆、切回中文和正文。 | 通过 |
| 47 | `settings-previews:22:1` | theme presets only bounce when the user switches presets | 测试过时。改用 appearance 和 editor 切页，保留仅切换预设时弹动和减少动效检查。 | 通过 |
| 48 | `settings-previews:59:1` | saves, reapplies and deletes a custom theme without changing the active appearance on deletion | 测试过时。按 appearance 重开外观页，保留自定义主题保存、重载、重用、删除和焦点检查。 | 通过 |
| 49 | `settings-previews:130:42` | settings explain visual behavior with hover animations (zh-CN) | 混合。改用新版导航并恢复行提示，中文验证 20 种设置预览及 14 个 Markdown 能力示例。 | 通过 |
| 50 | `settings-previews:130:42` | settings explain visual behavior with hover animations (en-US) | 混合。与 49 同一缺陷，英文验证全部示例、位置、动画、控件及文档不变。 | 通过 |
| 51 | `settings-previews:207:1` | the page title preview stays close to its row when the settings window gets narrower | 混合。标题移到 editor.showPageTitle，恢复预览并验证窄窗时的位置和间距。 | 通过 |
| 52 | `settings-previews:235:1` | the spacing preview inserts literal spaces during individual keystrokes | 混合。恢复 editor.completeTextSpacing 预览，逐键验证写入的空格与高度。 | 通过 |
| 53 | `settings-previews:260:1` | the folding preview animates in both directions without rescaling headings | 混合。恢复 editor.folding 预览，验证双向折叠、标题像素和列表裁剪。 | 通过 |
| 54 | `settings-previews:314:1` | the Mermaid setting preview reserves its height and fades in the rendered diagram | 混合。恢复 editor.previewMermaidWhileEditing 预览并修正清理，验证 SVG、104 px 占位、缩放稳定和淡入。 | 通过 |
| 55 | `settings-previews:351:1` | setting previews stay informative without motion and explain disabled controls | 混合。用 editor.revealMarkdown 禁用公式控件，验证公式和间距示例在减少动效时仍可读。 | 通过 |
| 56 | `settings-window:78:4` | Home settings open as a desktop tab with a workspace open | 测试过时。主页有工作区时，验证编辑器页随标签打开、设备标记、无工作区导航、复用及关闭返回文档。 | 通过 |
| 57 | `settings-window:78:4` | Home settings open as a desktop tab without a workspace | 测试过时。无工作区时，改查通用页语言行的本设备标记与说明，验证标签打开和关闭。 | 通过 |
| 58 | `settings-window:78:4` | Home settings open as a desktop tab in a narrow window without a workspace | 测试过时。680 px 无工作区时，展开侧栏后同样验证标签、设备作用域与工作区分组隐藏。 | 通过 |

### 归因依据

- **玻璃弹窗（24）**。`surface-motion.ts` 在分层动画下让根节点保持不透明，使玻璃模糊持续生效。测试在 60 ms 采样 `::before` 和弹窗的淡入及缩放，继续比较缩放最后一帧和结束后同一区域的像素差，差异比例仍须小于 1%。
- **助手（39–44）**。在切换到“总结”之后、打开菜单之前补断言，复现引用已经从 1 变为 0。旧逻辑替换整个草稿，双向同步把消失的标记视为主动删除。现在内置与扩展开场提示都会保留已附加的引用并去重。各语言仍检查重复选择、关闭菜单后恰有一个引用、本地化响应和原文不变。
- **国际化（45）**。五份语言目录各补 43 条注册表及模块设置文案，覆盖导航、分区、选项和说明。另同步基线缺少的 11 条直接调用文案。自动补全的一串中英搜索词移至 `keywords`，不再当作说明展示。AST 审计收集注册表及工作台模块 `settings.ts` 中含汉字的 `label`、`defaultLabel`、`title`、`description`、`placeholder` 字面量。工具 `settings_search` 和 `settings_set` 的参数说明供模型解析调用，不展示在设置页，故不提取 `assistant-tools.ts` 的对象元数据，仍检查其中的显式翻译调用。多语言目录测试核对键集和占位符。
- **预览（49–55）**。旧测试把示例 ID 当成行键。仅改为注册表行键后，Mermaid 能找到行，仍等不到图表。新版 `SettingsSectionForm` 漏绑了提示属性。现在用定义的 `legacySearchId` 查找既有示例，Markdown 模块通过 `capabilityExample` 声明能力示例。旧 ID 仅标识示例，页面和行分别用 `data-settings-nav`、`data-settings-key` 定位。Mermaid 原先在超时关闭页面后才报清理错误，现仅在页面仍打开时断开观察器。

### 局部复跑

Windows、Edge、单 worker。下列命令使用修复后的行号，25 项全部通过（3.8 分钟）。除 c 类外，还覆盖英文启动恢复、四种语言连续切换和主窗口、辅助窗口各自分离设置。未运行全量浏览器套件。

```powershell
npm run test:plugins:browser -- --reporter=line --workers=1 tests/e2e/workbench/auxiliary-workbench-browser.spec.mjs:213 tests/e2e/workbench/auxiliary-workbench-browser.spec.mjs:1056 tests/e2e/workbench/locale-browser.spec.mjs tests/e2e/workbench/settings-previews-browser.spec.mjs tests/e2e/workbench/settings-window-browser.spec.mjs
npm test -- scripts/check/i18n-audit.test.mjs packages/workbench/src/i18n/i18n-catalog.test.ts packages/workbench/src/i18n/multilingual-catalog.test.ts packages/workbench/src/assistant/components/AssistantPanel.test.ts packages/workbench/src/assistant/composer/inline-references.test.ts packages/workbench/src/settings/components/SettingsShell.test.ts packages/workbench/src/shell/components/AppTooltip.test.ts packages/workbench/src/settings/registry/registry.test.ts packages/editor/src/primitives/surface-motion.test.ts
npm run typecheck -w @tano/client
```

相关 Vitest 共 9 个文件，101/101 通过。客户端类型检查未通过，起点 `13acb13` 和修复后均只有两处相同错误。输入规则测试 `documents/editor/input-rules/input-rules.test.ts:220` 在 `never` 类型上访问 `comma`（TS2339），计划测试 `plans/distro/periodic-bridge.test.ts:281` 的 `basePkg.source` 可能为 `undefined`（TS18048）。这两项不属于本轮浏览器修复，未改动。

## d 类本轮回归（14 项，均已修复）

| 原编号 | 用例位置 | 用例 | dev 回归引入 |
|---:|---|---|---|
| 26 | `conversation:34:1` | factory conversation shares the live draft and restores the trusted panel | `72b4466` |
| 27 | `conversation:72:3` | scripted model edits the chat through agent.suite and preserves a draft across activation | `72b4466` |
| 28 | `conversation:96:3` | long drafts round trip beyond the iframe packet limit and latest host references survive activation | `72b4466` |
| 29 | `conversation:110:3` | hot replacement preserves folded tools and projects current connection notices | `72b4466` |
| 30 | `conversation:138:3` | binding probes reject missing rendered sample and missing staged send while retaining the old UI | `72b4466` |
| 31 | `conversation:149:3` | records the candidate wire: reads return fixtures, send is staged, model remains idle | `72b4466` |
| 32 | `conversation:199:3` | factory send, mentions, stop, questions and direct proposal adoption use one host session | `72b4466` |
| 33 | `conversation:227:3` | opens the original extension card in a trusted host dialog | `72b4466` |
| 34 | `conversation:257:3` | restores the installed view at startup and keeps its version history after removal | `72b4466` |
| 35 | `conversation:277:3` | interrupted activation boots into the trusted panel with a notice | `72b4466` |
| 36 | `conversation:287:3` | sidebar resize and tab drag pass over the conversation frame, menus remain hittable | `72b4466` |
| 37 | `conversation:341:3` | measures visible streaming latency, paging and switching with 300 messages | `72b4466` |
| 38 | `conversation:404:3` | host confirms user-origin apply and preserves proposal contents when declined | `72b4466` |
| 46 | `sandbox-contributions:69:1` | keeps a contributed timer alive, replaces it in place and withdraws its entries | `72b4466` |

### 两次故障的边界

- **早期启动失败**。对第 26、46 项直接运行 Playwright 做 `git bisect`，首次失败均为 `3df0a9d`，前一提交 `b9ff1e2` 通过。该提交删除了 `workbench-async-components.ts` 的 `ImportPanel` 导出，`WorkbenchModals.vue` 仍引用它。`e8240f1` 将消费端改为读取 `import-panel` 区域，历史问题在 dev 已修复。
- **dev 的注入断言失败**。F0 的 `72b4466` 扩展内核桥接接口后，`client-kernel.ts` 的解构跨行。两份测试仍精确替换单行字符串 `const { inspect, inspectSummary,`，替换前后脚本相同，导致会话和计时器尚未执行就失败。`ac1dd67` 使用可匹配换行和空白的正则，保留替换生效断言与全部业务检查。无需修改产品代码。

### 逐例二分证据

2026-12-16 在 `5330c77..b7f6f69` 对 26–38、46 各执行一次 `git bisect start --no-checkout b7f6f69 5330c77`。当前 dev 已包含 `ac1dd67`，直接运行当前测试无法把已修复的端点标为失败。因此固定使用 `65b8f7c` 的原替换表达式，逐例核对标题和入口，检查该表达式能否修改候选提交经客户端 Vite 转换的 `client-kernel.ts`。相同提交复用转换结果。这里的 ✗ 仅表示原注入断言失败，完整浏览器结果另列。

| 检查范围 | 结果 |
|---|---|
| 14 次二分的共同路径 | `ac1dd67` ✗ → `c08b366` ✗ → `5b85c5e` ✗ → `72b4466` ✗ → `3df0a9d` ✓ → `df01c78` ✓ |
| 首次失效 | 14/14 均为 F0 `72b4466`，父提交 `df01c78` 的原注入仍有效 |
| 后续重点提交 | M1 `ead28e5`、G4 `6235c9d`、G1 `d6bcbbe`、G2 `89d9a33` 均已失效 |
| 修复后的表达式 | 上述候选、重点提交及两个端点均能注入。现有单一根因修复 `ac1dd67` 保留全部业务断言 |

#### 修复前区间的两轮二分

对上述每项分别执行两轮 `git bisect start --no-checkout 65b8f7c 5330c77`。每轮读取候选提交的原测试，核对标题和 `open(page)` 或 `prepare(page)` 调用，提取实际替换参数并应用于 esbuild 转换后的内核脚本。中间点检查失败条件，完整浏览器用例在两端和修复后运行。第二轮同时检查缺失的导出，以区分最早阻塞与持续到 dev 的故障。

| 判定条件 | 二分顺序（✓ 通过，✗ 失败） | 首次失败 |
|---|---|---|
| 原注入断言 | e7afaaf ✗ → 5a6a50a ✗ → df01c78 ✓ → e8240f1 ✗ → 72b4466 ✗ | 14/14 为 `72b4466` |
| 加上 ImportPanel 导出缺失 | e7afaaf ✗ → 5a6a50a ✗ → df01c78 ✗ → 3df0a9d ✗ → b9ff1e2 ✓ | 14/14 为 `3df0a9d` |

另用客户端 Vite 配置验证转换结果。旧锚点在 `df01c78` 仍匹配，到 `72b4466` 首次失效，之后在 `ead28e5`（M1）、`6235c9d`（G4）、`89d9a33`（G2）、`d6bcbbe`（G1）均已失效。新锚点在这些版本均匹配。

### 复跑与日志

在独立 worktree 的 `5330c77` 执行 `npm ci` 后可用下列命令选中相同的 35 项。六份测试从基线到修复前 dev 内容未变。执行 d 类专项只需保留 conversation 和 sandbox-contributions 两份文件。在 `b7f6f69` 上将 auxiliary-workbench 的行号 1052 改为 1056、locale 的行号 62 改为 63，其余选择器不变。

```powershell
npm run test:plugins:browser -- --reporter=line tests/e2e/workbench/auxiliary-workbench-browser.spec.mjs:213 tests/e2e/workbench/auxiliary-workbench-browser.spec.mjs:1052 tests/e2e/workbench/conversation-browser.spec.mjs tests/e2e/workbench/locale-browser.spec.mjs:6 tests/e2e/workbench/locale-browser.spec.mjs:62 tests/e2e/workbench/sandbox-contributions-browser.spec.mjs tests/e2e/workbench/settings-previews-browser.spec.mjs tests/e2e/workbench/settings-window-browser.spec.mjs:78
```

本机原始全量日志为 `artifacts/plugin-browser-current.log` 和 `artifacts/plugin-browser-final.log`。复核材料保存在主仓库 `artifacts/browser-5330c77/`，其中 `base.log` 为三 worker 复核，`aux.log` 为辅助窗口单 worker 复核，`before.log` 和 `after.log` 为干净提交对照，`bisect-<原行号>.log` 为各用例二分记录，`vite.json` 为转换检查。临时 worktree 已删除。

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

失败断言为 `.plugin-explorer` 中精确查找 `已安装 2`。F0 已将出厂沙箱模块从发行版清单派生，插件浏览器的系统/出厂条目数量已经变化，`8154b25` 将断言改为检查“已安装”及数字，保留详情页、安装、授权、导航和卸载检查。
