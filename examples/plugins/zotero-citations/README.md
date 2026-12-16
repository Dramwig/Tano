# 文献引用（`zotero-citations`）

> SPDX-License-Identifier: Apache-2.0

为 Tano（同页）提供科研写作与文献引用闭环：支持 Zotero Web API v3 在线库与本地 BibTeX（`.bib`）/ CSL-JSON（`.json`）文献库，支持模糊搜索插入 Pandoc 引用语法（`[@citekey]` / `[@a; @b]`）、文档侧栏按出现顺序浏览引用、缺失引用警示下划线、GB/T 7714-2015（顺序编码制）与 APA 7 参考文献生成，并向同页助手及其他模块提供标准化的文献查询与格式化能力。

## 模块定位与执行域

| 维度 | 取值 | 说明 |
| --- | --- | --- |
| 模块 ID | `zotero-citations` | 登记于出厂发行版清单 `tanoWorkbenchDistroManifest` |
| 来源 `origin` | `factory` | 随应用出厂，在市场「内置插件」中按需开启 |
| 默认启用 | `false` | 不拖慢默认启动；包体按需懒加载并校验 SHA-256 摘要 |
| 执行域 `domain` | `sandboxed` | Worker + 隔离 iframe，无第三方运行时依赖，严格遵守沙箱能力边界 |

## 能力声明（`provides` / `requires`）

### `provides`

通过 Plugin V2 `services` 暴露，宿主自动映射为内核能力：

1. **`citations.lookup`**（内核能力名：`tano.service.zotero-citations.citations.lookup`）
   - 作用：按 `citekey`、`doi` 或关键词 `query` 检索当前已加载文献库的元数据（CSL-JSON）。
   - 入参：`{ citekey?: string, doi?: string, query?: string, limit?: number }`
   - 返回：`{ items: CslItem[], total: number }`
2. **`citations.format`**（内核能力名：`tano.service.zotero-citations.citations.format`）
   - 作用：纯函数格式化器，将 CSL-JSON 列表按指定样式格式化为参考文献文本（无需预先加载本地文献库）。
   - 入参：`{ items: CslItem[], style?: 'gb-t-7714-2015' | 'apa-7', sort?: 'appearance' | 'author', numbered?: boolean }`
   - 返回：`{ style: string, text: string, entries: [{ id: string, text: string }] }`

### `requires`（可选）

- **研究工作台对象类型 `research.paper`**（可选联动）：用于「为此文献创建论文对象」命令（写入 `year`、`doi`，按 DOI 去重）。当工作区未启用「研究工作台」导致 `research.paper` 不可用时，模块自动隐藏界面中的创建入口并给出非阻塞提示，不报错。

## 权限清单与理由

所有权限均遵循最小化原则：

| 权限 | 用途说明 |
| --- | --- |
| `documents.read` | 读取当前活动 Markdown 文档正文以提取 `[@citekey]`、渲染文档侧栏、标记缺失引用及提供 `@文献` 上下文 |
| `documents.write` | 通过 `editor.insert` 插入 `[@citekey]`，通过携带基线 hash 的 `documents.edit` 在 `<!-- tano:bibliography -->` 标记间写入参考文献 |
| `attachments.read` | 分块（18,000 字节/块）读取工作区中的 `.bib` / `.json` 文献文件 |
| `attachments.write` | 将视图页眉导入且 ≤ 400 KiB 的 `.bib` / `.json` 文件保存到工作区（超限时仅载入索引并提示用户自行放入工作区） |
| `objects.read` | 按 `doi` / 标题查询已有的 `research.paper` 对象以避免重复创建 |
| `objects.write` | 创建「研究工作台」的 `research.paper` 论文对象 |
| `storage` | 在 256 KiB 设备本地存储预算内缓存文献检索索引（超限时自动剥离摘要/备注或压缩为检索字段，绝不写入 `.tano/` 或工作区根目录） |
| `connections` | 经宿主凭据代理访问 `https://api.zotero.org`（Zotero Web API v3）；API Key 由用户在「服务连接与凭据」中以 Bearer 方式单独托管，永不进入沙箱 |
| `ui` | 渲染 `documentSidebar`「引用」视图与 `tab`「文献库」视图，并通过 `views.setHeader` 提供 `accept: ".bib,.json"` 文件导入按钮 |

## 卸载与降级行为

| 场景 | 行为 |
| --- | --- |
| 停用或卸载本模块 | 自动清除所有编辑器缺失引用装饰、取消事件与设置监听、回收定时器；工作区中已有 Markdown 正文的 `[@citekey]` 保持为普通可读文本，已生成的 `<!-- tano:bibliography --> ... <!-- /tano:bibliography -->` 参考文献区完整保留，任何工作区文件不被改动；依赖 `citations.lookup` / `citations.format` 的其他模块通过可选依赖正常降级 |
| 重新启用 | 从设备 `storage` 索引与工作区文件 / Zotero 配置重建状态，无需重新插入文档中的引用 |

## Agent 协作（AUTP 与同页助手）

- **同页助手工具（`assistantTools`）**：
  - `search_citations`（`read`）：检索已加载文献库，返回 CSL-JSON 元数据。
  - `insert_citation`（`write`）：向当前活动编辑器或指定文档插入 `[@citekey]` / `[@a; @b]`（经宿主提案确认后执行）。
- **领域上下文提供者（`assistantContextProviders`）**：
  - `@文献`（`id: literature`）：提供当前文档已引用文献的元数据摘要与未解析 citekey 提示。
- **AUTP Level 0**：所有隔离界面控件使用语义化 HTML、ARIA 标签、`data-autp-id` 与 `data-autp-risk`；高阶动作均通过命令统一暴露。

## 许可证与参考实现核实

- 本模块全部解析器（BibTeX / CSL-JSON）与格式化器（GB/T 7714-2015、APA 7）均为零外部运行时依赖的原创 Apache-2.0 TypeScript 实现，**未打包** `zotero/citeproc-js`（CPAL-1.0 / AGPL-3.0）或任何 GPL/AGPL 代码。
- 交互与规范参考：
  - `hans/obsidian-citation-plugin`（MIT）：文献检索与引用插入交互参考。
  - `retorquere/zotero-better-bibtex`（MIT）：citekey 与 `Extra: Citation Key:` 约定参考。
  - `citation-js/citation-js`（MIT）：CSL-JSON 字段约定参考。
  - `community-archive/obsidian-zotero-integration`（GPL-3.0）：仅参考交互流程，零代码复制。
  - Zotero Web API v3 文档：<https://www.zotero.org/support/dev/web_api/v3/start>。

## 构建与校验

```sh
npm run plugin:zotero-citations
npm run plugin -- verify packages/distro-docs/src/plugins/zotero-citations/bundle.tano-plugin.json
npm run typecheck:plugins
npx vitest run examples/plugins/zotero-citations
```

## 已知限制与平台缺口

1. **本机 Zotero（Better BibTeX `http://127.0.0.1:23119`）不可用**：沙箱 `network` / `connections` 仅允许公共 HTTPS 来源（`https://`），无法访问本机环回地址。可通过 Zotero 在线库（`https://api.zotero.org`）或 Better BibTeX 自动导出到工作区 `.bib` / `.json` 文件替代。关于是否由受信模块提供只读本机 Zotero 能力的架构评估见交付报告。
2. **工作区路径到 `fileId` 的解析缺口**：Plugin SDK v1 的 `attachments.read(fileId)` 仅接受短 `fileId`，且缺少 `attachments.list()` / 路径解析接口，`attachments.write()` 返回值也不含 `fileId`。因此仅填写 `libraryPath` 设置项时，需先在文件树中点击一次该 `.bib` 文件（经 `fileHandlers` 传入 `fileId` 并自动绑定），或通过「文献库」页眉导入按钮导入。
3. **跨模块对象类型探测缺口**：实测证实 `objects.create` **允许**沙箱模块创建其他模块声明的 `research.paper` 对象（只要「研究工作台」已启用）；但 SDK v1 缺少 `objects.listTypes()` / 能力探测接口，`objects.query({ type: 'research.paper' })` 在类型未注册时仅返回空列表而不报错。因此若工作区中尚无已有论文对象，模块需在首次尝试创建失败后才能确认缺席并自动隐藏入口。
4. **`ui.pick` 单选与 200 条上限**：宿主 `ui.pick` 仅返回单个选中 ID 且上限 200 项。模块通过在选择框顶部提供「多选插入多条引用…」循环模式以及「文献库」视图的多选复选框支持 `[@a; @b]`，并在文献数超过 198 条时先弹出关键词筛选框。
5. **沙箱 iframe 内的 AUTP 可见性**：宿主 `ui.inspect` 的 DOM 编译器不会穿透跨域沙箱 `iframe`，插件视图在宿主树中作为隔离插件区域可见，但内部控件需待宿主在插件 SDK 中落地 `views.registerUiTreeProvider` 桥接后才能完整展开（所有高阶操作已通过命令中心与 `assistantTools` 直接对 Agent 开放）。
