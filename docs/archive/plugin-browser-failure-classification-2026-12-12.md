# 插件浏览器失败分类（2026-12-12，基线已修正）

## 结论与复跑范围

**原全量剩余 35 项中，21 项为既有问题，14 项为本轮测试回归。** 回归修复提交 `ac1dd67` 只修改两个浏览器测试的内核注入方式和报告。干净工作树上这 14 项由全部失败变为全部通过。

此前使用的 `993f912^`（`c08b366`）已包含本轮 F0、M1 等改动，撤销以它认定既有问题的结论。以本轮开始前的 **`5330c77`** 为基线，比较终点固定为修复前的 dev HEAD `65b8f7c`。表内沿用原报告编号，位置写作 `tests/e2e/workbench/<文件名>-browser.spec.mjs:行:列`，对应修复前版本。

| 版本与范围 | 通过 | 失败 | 说明 |
|---|---:|---:|---|
| 原始 dev 工作树 `766c647` 全量 | 295 | 59 | 含原有未提交修改 |
| a、b 修复后 dev 工作树全量 | 319 | 35 | 以此轮失败标题为本次范围 |
| `5330c77` 独立 worktree，上述 35 项 | 14 | 21 | npm ci 后单 worker 运行，另用 3 workers 复核，失败集合相同 |
| `65b8f7c` 干净提交，d 类 | 0 | 14 | 13 项在会话测试第 16 行失败，1 项在沙箱测试第 21 行失败 |
| `ac1dd67` 干净提交，d 类 | 14 | 0 | 单 worker，未跳过或删除用例 |

原编号 22（列表末行 ArrowDown）、23（源码建议模式阅读位置）及 59（多重重做快捷键）在第二轮全量中通过，未纳入 35 项，也未按新基线归类。d 类修复后未重跑全部 354 项。

## c 类既有问题（21 项）

以下用例在 `5330c77` 和修复前 dev 都失败。

| 原编号 | 用例位置 | 用例 |
|---:|---|---|
| 24 | `auxiliary-workbench:213:1` | the glass settings modal keeps the same wallpaper framing when its zoom finishes |
| 25 | `auxiliary-workbench:1052:1` | settings edits update the actual main and auxiliary editors immediately |
| 39 | `locale:6:78` | uses localized starter prompts with zh-CN UI and responses while preserving the document |
| 40 | `locale:6:78` | uses localized starter prompts with en-US UI and responses while preserving the document |
| 41 | `locale:6:78` | uses localized starter prompts with zh-TW UI and responses while preserving the document |
| 42 | `locale:6:78` | uses localized starter prompts with ja-JP UI and responses while preserving the document |
| 43 | `locale:6:78` | uses localized starter prompts with es-ES UI and responses while preserving the document |
| 44 | `locale:6:78` | uses localized starter prompts with de-DE UI and responses while preserving the document |
| 45 | `locale:62:1` | switches desktop pages live, preserves document content and remembers the language |
| 47 | `settings-previews:22:1` | theme presets only bounce when the user switches presets |
| 48 | `settings-previews:59:1` | saves, reapplies and deletes a custom theme without changing the active appearance on deletion |
| 49 | `settings-previews:130:42` | settings explain visual behavior with hover animations (zh-CN) |
| 50 | `settings-previews:130:42` | settings explain visual behavior with hover animations (en-US) |
| 51 | `settings-previews:207:1` | the page title preview stays close to its row when the settings window gets narrower |
| 52 | `settings-previews:235:1` | the spacing preview inserts literal spaces during individual keystrokes |
| 53 | `settings-previews:260:1` | the folding preview animates in both directions without rescaling headings |
| 54 | `settings-previews:314:1` | the Mermaid setting preview reserves its height and fades in the rendered diagram |
| 55 | `settings-previews:351:1` | setting previews stay informative without motion and explain disabled controls |
| 56 | `settings-window:78:4` | Home settings open as a desktop tab with a workspace open |
| 57 | `settings-window:78:4` | Home settings open as a desktop tab without a workspace |
| 58 | `settings-window:78:4` | Home settings open as a desktop tab in a narrow window without a workspace |

| 原编号 | 失败位置和建议处理人 |
|---|---|
| 24、25 | 单 worker 复核时，遮罩透明度保持 1，另一项等待“显示模式”下拉框超时。并行时两项可能更早等不到工作区。由窗口与设置维护者核查动画采样、设置入口和跨窗口同步。 |
| 39–44 | 六种语言下关闭菜单后，输入框内引用数均为 0，预期 1。由助手编辑器维护者核查引用保留行为。 |
| 45 | 切换英语后标题显示“通用”，测试期待 Interface。由设置与国际化维护者核对默认页及翻译。 |
| 47–51 | 找不到旧的“界面外观”、Interface 或“文档外观”导航项。由设置维护者核对注册表导航和预览入口。 |
| 52–55 | 间距、折叠和公式仍定位旧设置键。Mermaid 用例超时后清理观察器时报页面关闭，需单独确认首个阻塞点。由设置预览维护者处理。 |
| 56–58 | 三种窗口布局都找不到 `.settings-nav-foot`。由桌面设置维护者核对当前设备偏好的展示位置。 |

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

对上述每项分别执行两轮 `git bisect start --no-checkout 65b8f7c 5330c77`。每轮读取候选提交的原测试，核对标题和 `open(page)` 或 `prepare(page)` 调用，提取实际替换参数并应用于 esbuild 转换后的内核脚本。中间点检查失败条件，完整浏览器用例在两端和修复后运行。第二轮同时检查缺失的导出，以区分最早阻塞与持续到 dev 的故障。

| 判定条件 | 二分顺序（✓ 通过，✗ 失败） | 首次失败 |
|---|---|---|
| 原注入断言 | e7afaaf ✗ → 5a6a50a ✗ → df01c78 ✓ → e8240f1 ✗ → 72b4466 ✗ | 14/14 为 `72b4466` |
| 加上 ImportPanel 导出缺失 | e7afaaf ✗ → 5a6a50a ✗ → df01c78 ✗ → 3df0a9d ✗ → b9ff1e2 ✓ | 14/14 为 `3df0a9d` |

另用客户端 Vite 配置验证转换结果。旧锚点在 `df01c78` 仍匹配，到 `72b4466` 首次失效，之后在 `ead28e5`（M1）、`6235c9d`（G4）、`89d9a33`（G2）、`d6bcbbe`（G1）均已失效。新锚点在这些版本均匹配。

### 复跑与日志

在独立 worktree 的 `5330c77` 执行 `npm ci` 后可用下列命令选中相同的 35 项。六份测试从基线到修复前 dev 内容未变。执行 d 类专项只需保留 conversation 和 sandbox-contributions 两份文件。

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
