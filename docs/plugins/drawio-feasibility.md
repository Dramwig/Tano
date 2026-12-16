# P4 drawio 图表可行性验证

**结论为有条件可行。** 建议以 draw.io 的 GraphEditor 组件为基础，在 Tano 现有沙箱视图内做离线编辑。优先保留可编辑的通用图形、流程图、UML、网络和少量云架构符号，按需加载。预计出厂 JSON 包 **2.6–3.1 MiB**，保留较多上游应用界面时约 **3.5–3.9 MiB**。不建议直接嵌入整站或调高宿主限额。

截至 2026-12-15，已在 Tano 的双层 iframe 中验证最小绘图、两页 XML 往返和两种图片输出。进入完整实现前还要满足三个条件。

1. 逐项确认图标和图形素材的再分发权，替换许可不符合 Tano 政策的资产。仅用简中语言表时补齐保留界面的缺词。
2. 固定离线构建清单，关闭动态加载和远程回退，验证编辑、撤销及选定图形库，含 Worker、通知和适配代码的最终包须通过 4 MiB 校验。
3. 验证没有打开标签页时的 `drawio.export`，明确支持的图形范围和大小。当前只证明视图内导出可用。若要求任意 mxfile 在后台等保真导出，现有证据不支持这一承诺。

本次只交付[任务 P4](first-party-plugin-prompts.md) 的第一步。Tano 基线为 `13acb13b1e7ad69d44f9f8edb12e38f82a48670d`，使用 [drawio v32.8.8](https://github.com/jgraph/drawio/tree/2b09b3e228467cb4b74c2318ad364d5542ec76fb)。临时探针和上游资产不随报告分发。下文区分实际运行、样包测量和后续设计。

## 许可和嵌入方式

- [上游说明](https://github.com/jgraph/drawio/blob/v32.8.8/README.md)和 [LICENSE](https://github.com/jgraph/drawio/blob/v32.8.8/LICENSE) 将源代码置于 Apache-2.0 下。自编译、本地修改和随包分发适用[第 4 条](https://www.apache.org/licenses/LICENSE-2.0#redistribution)。保留许可、归属和适用的 NOTICE，标明修改，按[仓库政策](../policy/license.md)生成 `THIRD_PARTY_NOTICES.txt`，逐一核对实际打入的第三方 JS、字体、图标及数据。上游将仓库构建标为评估版，另有商业生产服务。许可不包含官方服务、支持或商标授权，产品用“图表”及自有图标，不暗示官方背书。
- [shapes/LICENSE](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/shapes/LICENSE) 和 [stencils/LICENSE](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/stencils/LICENSE) 对图标、图形库及衍生资产用于 Atlassian 产品或其市场、插件生态另有限制，终端用户图表输出豁免。上游还列出模板和第三方权利。当前 Tano 场景未发现该用途，但不能把这些资产一概标作 Apache-2.0。测量包含它们，出厂前须按宽松许可白名单筛选，未获许可的用独立绘制的通用符号替代或移除，尤其是厂商云图标。此处没有完成逐资产放行。
- [官方 embed 协议](https://www.drawio.com/docs/reference/embed-mode/)的受支持入口为 `embed.diagrams.net`。JSON 模式由编辑器发 `init`，父页发 `load`，编辑器回 `save` 或 `autosave` 和 XML，`export` 请求返回带 data URI 的事件。这个协议可参考，在线服务不能进入离线沙箱。使用包内对象直接调用编解码与渲染函数，外层只走 `tanoView`，不监听任意来源的窗口消息。
- [drawio-obsidian](https://github.com/zapthedingbat/drawio-obsidian/tree/9b505543de0ea8d732369e3d1c8bf7d8b061594b) 的适配层为 MIT。`rollup.config.js` 和 `src/DrawioClient.ts` 展示了内联资源、接管请求与 iframe 消息桥。其动态插入脚本文本的方式不适用，MIT 也不覆盖所带 draw.io 资产。[maxGraph](https://github.com/maxGraph/maxGraph) 为 Apache-2.0，可作精简备选。[vscode-drawio](https://github.com/hediet/vscode-drawio) 为 GPL-3.0，仅参考交互。

## 体积和宿主路径

### 实测预算

下表单位为字节。以 [Ant 构建清单](https://github.com/jgraph/drawio/blob/v32.8.8/etc/build/build.xml) 的输入分组估算。未改的 `js/app.min.js` **单文件**为 12,374,356，gzip 后再转 base64 为 3,872,432，尚未计入动态请求的资源。以下裁剪样本未使用整站入口。

| 样本 | 资源合计 | gzip 9 | base64 | 测量用 JSON 包 | STORED ZIP |
| --- | ---: | ---: | ---: | ---: | ---: |
| 五类图形，含六张预览图 | 8,775,389 | 3,076,447 | 4,101,932 | 4,102,912 | 4,103,531 |
| 同上，去掉预览图 | 8,101,634 | 2,573,322 | 3,431,096 | 3,432,076 | 3,432,695 |
| GraphEditor，去掉应用层与预览图 | 5,282,337 | 1,800,843 | 2,401,124 | 2,402,104 | 2,402,723 |

**测量方法。** Node 24.12.0、esbuild 0.28.2，JS 分组 `minify + keepNames`，目标 ES2022。将下列资源依次以 LF 拼接，整体 gzip、base64。保留名称有利于 mxCodec 的构造器查找。测量样本用占位 Worker 和包裹数据的空操作脚本，调用实际协议打包和解包函数，验证容量与清单。没有执行该拼接流。可运行探针另见下节。

| 第一行样本的组成 | 字节 | 取样范围（相对上游 src/main/webapp） |
| --- | ---: | --- |
| 图编辑组件 | 3,135,786 | app 的六个前置库、client 和 grapheditor 两组输入 |
| 裁剪的应用层 | 2,819,297 | Ant 步骤 9 的本地界面等，排除云厂商客户端、远程库、同步、认证、模板浏览、起始页、配置编辑器等 |
| 侧栏与形状 JS | 393,524 + 97,964 | Sidebar 主文件及 Basic、Flowchart、UML25、Network、AWS4，对应 mxBasic、mxFlowchart、mxUML25、mxNetworks、mxAWS4 |
| 预置图形数据 | 693,954 | stencils.min.js 保留 basic、flowchart、networks、aws4 的 XML 表及解码器 |
| CSS、默认样式 | 391,624 + 6,511 | grapheditor.css、high-contrast.css、mxgraph/css/common.css、styles/default.xml |
| 图标和预览 | 1,055,644 | images、mxgraph/images、styles 直属图片共 123 项，按路径映射为 base64 JSON。sidebar-* 只取 general、basic、flowchart、uml25、network、aws4 |
| 简中 | 181,077 | resources/dia_zh.txt |

复测时从 Ant 步骤 9 取无条件 JS 输入，排除文件名前缀 `Drive|OneDrive|GitHub|GitLab|Trello|P2P|DrawioFilePolling|DrawioFileSync|Remote|UrlLibrary|EmbedFile|Storage|TemplateBrowser|StartScreen|HomeDialog|DiffSync|AuthLayout|DataSourcesLayout|ConfigEditor`，另排除 mxODPicker 和生成的 Graph-Stylesheet。各 JS 组内文件用 `\n;\n` 分隔再压缩，图标选 gif/png/svg/cur/jpg。样包沿用白板的 board 视图和命令骨架，换为 drawio ID、两项文件处理器和 export 服务，Worker 仅含 `void tano;`，视图为 `void "<base64>";`。不同清单、压缩器或文件顺序会影响字节数。

没有另带插件市场、云 SDK、远程字体文件或统计服务。应用层按文件剔除，保守计入留存文件中的不可用菜单、联网分支和 URL 字符串，仍须清理调用点、补齐依赖。第一行只余约 89 KiB，第二行余约 744 KiB。预计成品区间按后两行预留约 0.2–0.8 MiB 给适配、Worker 渲染子集、许可和资源替换，须以最终构建复测。全图库、数学排版、在线模板和全部导入格式不在估算内。

### 为什么 16 MiB 不能直接拿来装脚本

1. [ZIP 协议](../../packages/protocol/src/plugins/plugin-archive.ts)的 v2 容器为 STORED，最多 16 MiB、256 项。打包前和解包后都会经 [parsePluginPackage](../../packages/protocol/src/plugins/extensions.ts) 检查内层 JSON，限 UTF-8 **4 MiB**。实试直接放入 8.7 MB 级文本，打包前已拒绝。另一路 `assets/bin` 属于插件二进制缓存，按[缓存实现](../../packages/workbench/src/plugins/catalog/packages.ts)单件 1 MiB、总计 4 MiB，`assets.read` 由 Worker 读回 base64，还受消息大小约束。
2. [出厂 Excalidraw](../../packages/distro-docs/src/kernel-host/factory/distro-manifest.ts) 懒载带固定摘要的 JSON。现有包文件 3,731,916 字节。[专用构建脚本](../../scripts/build/build-excalidraw.mjs)内联依赖与字体，JS 预 gzip 后用 `DecompressionStream` 解包并导入 Blob 模块，中文走系统字体。drawio 可沿用，连 CSS 和资源表一起压缩以保留空间。
3. [转译桥](../../packages/workbench/src/plugins/runtime/kernel-plugin-bridge.ts)发现序列化结果超过 [SANDBOX_LIMITS](../../packages/kernel/src/sandbox/index.ts) 的 256 KiB 时，将各视图中单项大于 24 KiB 的 JS、CSS 独立外置，若仍超出预算再外置 Worker。HTML 留在包内。描述符含路径、SHA-256、字节数和 MIME，连同占位文本计入源码预算。外置内容最多 256 项、单项 4 MiB、合计 16 MiB。[执行器](../../packages/workbench/src/plugins/kernel/plugin-sandbox-executor.ts)及 [host](../../packages/workbench/src/plugins/host.ts) 从内存映射还原。这里的外置清单与 ZIP 二进制缓存分开，不能绕过入口校验。
4. 单独抽取现有 `convertPluginToKernelSandboxPackage` 函数并用仓库协议与内核解析器验证。第二行样包转译后为 **1,285 字节**，另有 `assets/views/board.js` **3,431,104 字节**。这验证了大视图路径，未经过真实安装、授权与热替换。

## 在真实视图宿主中的运行边界

[视图宿主](../../packages/workbench/src/kernel-host/kernel/view-host.ts)使用[内核 viewFrame](../../packages/kernel/src/dom/view-frame.ts)和双层不透明来源 iframe。脚本仅允许固定引导摘要和 `blob:`，无 `unsafe-eval` 或任意内联脚本。允许内联样式、data/blob 图片、data 字体，禁止 connect、额外页面、视图内 Worker、对象和表单提交。默认视图允许用户下载。UI 经 MessageChannel 与 Worker 通信，不能直接读工作区。

原版 `index.html` 不可原样启动。[App.js](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/js/diagramly/App.js#L1519) 用 `mxUtils.getAll` 取语言表，并[动态加载](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/js/diagramly/App.js#L1777) shapes、stencils、extensions。[Graph.js](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/js/grapheditor/Graph.js#L41736) 还有按文件加载并求值的路径。`offline=1` 会在 [Init.js](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/js/diagramly/Init.js#L521) 关闭多种云集成，不能单独保证离线。

**最小探针实测。** Playwright Chromium 156.0.8078.4 中调用仓库的 `viewFrame`，传入真实 `tano-view-client.js`、最小浅色主题快照和 `scriptsOnly: false`。测试页拦截并中止所有 HTTP(S)，使用原引导与 CSP。步骤如下。

1. 用前述图编辑组件、精选侧栏、形状 JS、图形数据、默认样式和简中表组成一个本地 Blob 模块，CSS 交给视图宿主。预设 `lang=zh`、`offline/local/lockdown=1`、`plugins=0`、`EXPORT_URL=null`，关闭本机存储、自动样式和语言请求，设 `mxStencilRegistry.allowEval=false`。用 `mxResources.parse` 直接注册简中。
2. 直接导入时先遇到隐式全局赋值报错，之后 mxCodec 找不到构造器会丢失图元。在视图自己的 realm 预声明 `mxForceIncludes`、`mxResourceExtension`、`Editor`、`Graph` 等，显式登记 `mxGraphModel/mxCell/mxGeometry/mxPoint/mxRectangle/mxStylesheet`，再由 `new Graph` 挂载。探针以固定 SVG 前缀代替 `Editor.guid`，将 `redrawEnumerationState` 设为空操作。正式构建须补回唯一 ID 和编号逻辑，静态移除求值、脚本注入、外链、远程字体、上传和遥测入口，缺资源显式降级。
3. 构造两页 `mxfile`，每页一个 100 × 40 中文圆角矩形。第一页为 `Graph.compress` 结果，第二页为明文。解压后与输入一致，经 mxCodec 解码，修改第一页矩形的文字，重新编码并换回第一页。再解析有两个明文模型，文字分别为“测试”和“图表”。`mxResources.get('save')` 返回“保存”。
4. `Graph.getSvg` 生成含新文字的 902 字符 SVG，data URI 经 Image 和 Canvas 得到 106 × 46 PNG，检查了 PNG data URI 签名。原始和压缩构建均通过，视图探针报告 11 个 DOM 节点及“测试”，观察期 HTTP(S) 请求、浏览器警告和错误均为 0。

这覆盖小图的程序化编辑及输出路径。未验证完整 App、手势、全部图形、富文本、主题切换、跨 WebView 或文件落盘。测试图没有外部图片或 `foreignObject`，未做像素一致性比较。正式验收应将 CSP 违规、任何外发尝试、样本丢格及未解析的样式列为失败。

**只带简中可行。** 对 `dia.txt` 和 `dia_zh.txt` 的非注释键按首个等号去重，分别为 3,834 和 3,450，简中缺 384 个英文表中的键，含 `saveFileOutOfSync`。构建时仅核对保留功能用到的键，补本地简中差异表，检查硬编码菜单和图库名。无需运行时取英文资源或下载字体。通过 `tanoView.theme()/onTheme` 同步明暗色和宿主变量。

## 文件与写入

[Excalidraw 说明](excalidraw.md)、[清单](../../examples/plugins/excalidraw/manifest.json)、[Worker](../../examples/plugins/excalidraw/main.ts) 和[画布](../../examples/plugins/excalidraw/ui/board.tsx)显示，自动接管的是 `.excalidraw.md`。裸 `.excalidraw` 经文件导入创建独立 Markdown，也可由 UI 下载。其 240 KiB、2,000 元素是该插件的场景策略。drawio 要额外登记只读附件处理器。

| 入口 | 验证和拟定行为 |
| --- | --- |
| 新建、打开 `.drawio.md` | `fileHandlers` 的 `editor` 后缀已通过样包校验。文件与文档菜单新建普通 Markdown。允许可选 frontmatter，一个语言为 `drawio` 的围栏，内部为未压缩 mxfile，每页含 mxGraphModel。只替换围栏内容，保留换行、周边文字、可选 SVG 引用、未知属性及其他页。围栏缺失或歧义时拒绝覆盖。 |
| 预览 `.drawio` | `preview` 后缀同样通过。按稳定 fileId 读取[附件快照](../../packages/distro-docs/src/plugins/runtime/attachment-reader.ts)，以 revision 和 18,000 字节步长续读，宿主上限 50 MiB。预览禁写。页眉“转换为可编辑图表”调用 `documents.create` 在同目录创建同名 `.drawio.md`，重名另选，原附件不变。 |
| 导入 SVG | 样包注册 `.drawio.svg` 被拒绝，预览仅接受单段后缀。不接管 `.svg`。对选中文件执行“从 SVG 导入图表”，按 [Editor.extractGraphModel](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/js/diagramly/Editor.js#L4195) 解析根元素 content 的明文、百分号编码或 base64，验证模型后另建文档。缺数据则提示。 |

- [压缩兼容](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/js/grapheditor/Graph.js#L6274)按页识别直接子元素或压缩文本，后者依次 base64 解码、raw DEFLATE 解压、`decodeURIComponent`。裸 mxGraphModel 可包装为单页。限制解压后大小、深度、页数、图元与像素，禁用 DTD、外部实体、外链图片和脚本，禁止把输入 SVG 直接插入 DOM。不支持的对象保留原文并提示，避免有损回写。
- 参照白板用 revision、顺序偏移和确认分块。UI 发消息上限 16 KiB，视图状态默认 128 KiB，按序列化 UTF-8 计费。[插件执行器](../../packages/workbench/src/plugins/kernel/plugin-sandbox-executor.ts) 的 Worker 消息预算为 600 KiB，区别于内核默认 64 KiB。[文档路由](../../packages/distro-docs/src/plugins/sandbox/plugin-rpc-router.ts) 限正文 512,000 个 JS 字符。建议首版按完整 Markdown 240 KiB 起步并复核 JSON 开销，超限保留只读及下载。
- 防抖后串行保存。打开或成功保存后 `documents.read` 取得原文及 hash。外部变化时无本地修改则重载，有修改则暂停并提供重载或另存。独立编辑用原基线 `documents.write(id, desired, baseHash)` 交给宿主三方合并，绝不用新读 hash 配旧内容强写。重叠冲突保留宿主冲突副本和当前画布，结果不明不自动重试。区分 `applied` 与 `saved`，读回核对模型后更新基线。附件和内容留在普通文件中，不接触 `.tano/`。

## 导出、AUTP 和模块边界

- **交互导出**使用已验证的本地 SVG 序列化与 Canvas PNG 路径。复杂文本可评估 [Editor.exportToCanvas](https://github.com/jgraph/drawio/blob/v32.8.8/src/main/webapp/js/diagramly/Editor.js#L9782)。输出前净化 SVG，禁止服务端转换回退。用户下载直接走视图。若要插入附件引用，再申请 `attachments.write`，PNG/SVG 单次 400 KiB，先成功写附件再条件更新 Markdown。
- **服务导出**声明 `services: [{ name: "export", … }]`，样包转译得到 `tano.service.drawio.export`，发行版中未发现重名。按 `onService:export` 激活。拟用 JSON Schema 约束输入 `{xml, format: "svg"|"png", pageId?}`、输出 `{mimeType, base64}`，默认第一页。[能力桥](../../packages/workbench/src/kernel-host/factory/capability-bridge.ts)的请求、响应各限 64 KiB JSON，默认 15 秒，base64 前须小于 48 KiB 并给封装留空间。超限返回结构化错误，引导本地导出，禁止截断。
- **后台缺口**在于 Worker 没有 DOM，`renderCustom` 也不保证有已挂载的 iframe，不能直接把 Graph.getSvg 搬到服务。先参照 [charts](../../examples/plugins/charts/render-service.ts) 在 Worker 验证受限 XML 解析、基础图元与连线到 SVG、OffscreenCanvas 或纯 JS PNG 编码。测中文、箭头、分组、越界与视图关闭时响应，复杂样式不支持则明确失败。若需要完整保真，单独评估通用离屏视图能力，先登记 dev，不在本任务修改宿主。
- **AUTP** 已有 [G1 接口](plugin-api.md)和[宿主 Provider](../../packages/workbench/src/ui-tree/providers/plugin-provider.ts)。不透明 iframe 内部不能靠 Level 0 自动进入 `ui.inspect`。控件仍用语义 HTML、ARIA、稳定的 `data-autp-id` 与风险标记。新建、保存、导出、转换和 SVG 导入做成命令，菜单、页眉与 AUTP 共用处理函数。首版就应在 Worker 登记 `views.registerUiTreeProvider`，以 `provideChildren/executeAction` 暴露保存状态、页、选区与动作。建议再按页提供只读图元 ID、文字及连线端点，受宿主 100 节点上限约束，按选区或分页展示。写操作服从宿主确认。尚未实测 drawio 的 `ui.inspect/query/act`。
- **登记与权限**采用 `origin: factory`、`domain: sandboxed`、`enabledByDefault: false`、`optional: true`，先验收浏览器演示和桌面。无需受信域。必需权限为 `ui`（标签、页眉）、`documents.read/write`（读取基线、创建与保存）、`attachments.read`（预览、导入），映射为对应 `tano.*` 能力。无 network、native、storage 权限，跨业务依赖均可选。命令和文件按需激活，`tab/fill` 视图用 `setHeader` 显示名称、保存状态及导出组。助手工具区分读取与纯转换 `read`、创建与保存 `write`、触发外部下载 `external`，上下文仅提供页和选区摘要。
- **卸载和替换**关闭前处理未保存修改，撤回视图、命令、服务、Provider、监听与计时器，释放 Blob URL。停用后回退 Markdown 和普通附件，重启按文件 ID 从磁盘重建。让 `agent.suite` 能修改可读的薄适配层，将固定上游资源和可编辑逻辑分开，避免整个 UI 只剩压缩串。需验证外置资源在候选包中的解析与摘要绑定，出厂镜像只读，改写在用户副本中完成。

## 下一步与停止条件

1. **先做两项小验证。** 在没有标签页时对同一张中文流程图调用两种服务导出，与视图结果对照。再用许可已核准的五类代表形状做离线编辑、撤销和重开。任何一项失败都需收窄支持范围并重新评估。
2. **通过后再建设模块。** 在 `examples/plugins/drawio/` 分离文件模型、Worker、视图和测试。增加 `plugin:drawio`、许可清单与插件类型检查，生成 JSON 包、更新 distro 摘要并懒注册，开发阶段使用 dev 开关。
3. **验收后再决定出厂。** 覆盖 Markdown 往返、压缩多页、冲突、附件转换、PNG/SVG、卸载与重载。实测最终体积、首次打开耗时、明暗与第三方主题、AUTP 操作。让 Agent 改一处可见行为，stage → swap 后再投放抛错候选验证观察期回滚。上述完整模块验收本轮均未执行。
4. **备选。** 若编辑壳或素材不满足预算、许可或 CSP，评估 maxGraph 加自有基础形状、连线和文字。需自行补文件封装与样式映射，仍要解决后台导出。若无法保障往返无损，先提供只读预览和原文恢复，明确缺失形状，暂缓编辑和转换写回。
