# 内置浏览器：iframe 优先、原生 Webview 兜底（实施计划）

> 状态：计划（待实现）。模块：`tano.browser`（factory / trusted，feature `browserTabs` = dev）。

## 目标

内置浏览器标签页默认用 DOM `<iframe>` 渲染可嵌入的页面（本地开发服务、允许嵌入的站点），
让网页成为普通 DOM：可加描边/圆角、菜单可覆盖其上、无需同步原生 bounds、背景色分面板问题可用 CSS 解决。
不可嵌入或需要完整浏览器能力的页面，继续使用现有原生子 Webview。用户可手动切换。

非目标：剥离 `X-Frame-Options` / CSP 响应头、本地反向代理、离屏渲染。这些都不做。

## 现状（实现前先读）

- `packages/distro-docs/src/browser/types.ts`：`BrowserBackend` 接口、`BrowserSessionState`。
- `packages/distro-docs/src/browser/store.ts`：会话状态，`mountWebview` / `setBounds` / `navigate` / 历史等。
- `packages/distro-docs/src/browser/client.ts`：Tauri `browser_*` 命令封装。
- `packages/distro-docs/src/browser/components/BrowserTabView.vue`（约 1500 行）：工具栏、菜单、
  `.tano-browser-viewport` 的 `getBoundingClientRect()` → 原生 bounds，`overlayObscured` 占位逻辑。
- `crates/tano-native/src/browser/mod.rs`：原生 Webview 命令。`reqwest` 已是依赖。
- `apps/client/src-tauri/tauri.conf.json`：CSP 当前 `frame-src 'self' blob:`，iframe 加载外部页会被拦。
- 模块注册：`packages/distro-docs/src/kernel-host/factory/distro-manifest.ts` 中 `tano.browser`。

## 关键限制（必须接受并在 UI 体现）

跨域 iframe 中，宿主无法读取页面内导航后的 URL、标题，也无法调用其 `history`、查找、打印。因此 iframe 模式下：

| 能力 | iframe 模式 | 处理 |
| --- | --- | --- |
| 打开 / 地址栏导航 / 刷新 | 支持 | 改 `src`；刷新 = 重新赋值 `src`（加 nonce 防缓存不需要） |
| 后退 / 前进 | 仅限通过地址栏产生的历史 | 宿主自维护栈；页面内跳转无法感知，按钮按宿主栈状态启用 |
| 标签标题 | 初始取 host 名 | 同源（极少）时可读 `document.title`；否则用 host |
| 缩放 | 支持 | CSS `zoom`（Chromium/WebView2、WebKit 均支持）或 transform |
| 页面查找 / 打印 / 清除数据 | 不支持 | 菜单项禁用，并提示「切换为完整浏览器模式」 |
| Agent 工具 `browser_*` | 保持可用 | `browser_navigate` 等走 store，与渲染方式无关 |

## 设计

### 1. 渲染方式是会话属性

`BrowserSessionState` 新增 `renderMode: 'iframe' | 'native'` 与 `renderModeSource: 'auto' | 'user'`。
URL 变化时（auto 情况下）重新决策；用户手动切换后在该会话内保持（`user`）。

决策函数放在新的纯模块 `browser/render-mode.ts`（可单测）：

1. `tano-browser://blank` / 起始页：不涉及，维持现状。
2. `http://localhost:*`、`http://127.0.0.1:*`、`[::1]`：`iframe`。
3. 其他 http(s)：调用嗅探结果；`frameable === true` → `iframe`，否则 `native`。
4. 嗅探失败 / 超时（1.5s）：`native`。
5. 结果按 origin 缓存在 store（内存，不持久化到工作区）。

### 2. 嗅探（Rust）

在 `crates/tano-native/src/browser/` 新增 `frame_probe.rs`，命令 `browser_probe_frameable { url } -> { frameable: bool, reason: string }`：

- 只允许 `http`/`https`；先 `HEAD`，405/501 时退化为 `GET` 只读响应头后丢弃 body；跟随重定向（上限 5）；超时 1500ms。
- `X-Frame-Options` 为 `DENY` 或 `SAMEORIGIN` → 不可嵌入。
- CSP `frame-ancestors` 存在且不含 `*` → 不可嵌入（宿主 origin 不会被列入，按不可嵌入处理）。
- 两者都没有 → 可嵌入。
- 不带 Cookie，不发送用户凭据，User-Agent 用通用值。
- 单元测试覆盖头解析（纯函数 `classify_frame_headers(headers) -> FrameVerdict`）。

### 3. iframe 加载失败自动降级

嗅探只是预判。`BrowserFrameView` 挂载 iframe 后：

- 在 `load` 事件前超时（8s）或嗅探后仍出现空白错误页时，无法可靠检测（跨域）。因此以嗅探为主，
  并在工具栏显示一个常驻的「完整浏览器模式」切换按钮作为人工兜底。
- 不要尝试读取跨域 `contentDocument` 判断错误。

### 4. 组件拆分

`BrowserTabView.vue` 已经 1500 行，且目录有 15 个非测试文件上限（`npm run structure:check`）：

- 新建 `browser/components/BrowserFrameView.vue`：只负责 iframe（`src`、`sandbox`、缩放、刷新 nonce），对外暴露 `reload()`。
- 新建 `browser/components/BrowserNativeViewport.vue`：把现有 viewport + bounds 同步 + `overlayObscured` 占位逻辑从 `BrowserTabView.vue` 原样搬出（**纯移动单独一个 commit**）。
- `BrowserTabView.vue` 按 `session.renderMode` 二选一渲染，工具栏/菜单共享。
- 切换为 iframe 时必须让原生 Webview 隐藏（`setBounds(..., visible=false)`），不要销毁，以便切回时保留登录态；关闭标签时照常 `close`。

### 5. iframe 安全

- `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"`。
  `allow-same-origin` 是指页面自身的 origin（否则大多数站点不能用 localStorage）；
  跨域页面仍无法访问宿主。**不要**加 `allow-top-navigation`。
- `referrerpolicy="strict-origin-when-cross-origin"`，`allow` 属性仅给 `clipboard-write; fullscreen`。
- CSP：`frame-src 'self' blob: http: https:`（只改 frame-src，别动 `script-src` 等）。
- Tauri IPC：确认远程 iframe 拿不到 `__TAURI_INTERNALS__` / 无法调用命令。
  capabilities 中不得出现 `remote.urls`。写一个桌面端手动验收项：在 iframe 中加载一个
  调用 `window.__TAURI_INTERNALS__?.invoke` 的本地测试页，确认不可用。
- 弹窗 / `target=_blank`：`allow-popups` 会交给系统处理；验收时确认不会在 Tauri 主窗口内打开新的应用窗口，若会，则去掉 `allow-popups`。

### 6. 视觉

iframe 模式下 `.tano-browser-viewport` 加 `border-top` 已有，补充左侧 1px `var(--line)` 描边
（或整个主面板容器左边缘描边，与原生模式一致）。原生模式描边必须画在 viewport 祖先上，不能改变 bounds 计算。

### 7. 模块声明

- manifest `tano.browser` 的 description 改为「桌面端多标签页网页浏览视图：可嵌入页面使用 iframe，其余使用原生子 Webview」。
- 渲染方式不改变 `provides`；不新增 capability。
- 降级：没有原生 Webview 后端时（浏览器 demo 未来可启用），`render-mode` 恒返回 `iframe`。本计划不放开 `platforms: ['desktop']`，只要求代码路径不依赖 native 才能跑 iframe。
- AUTP：工具栏新增切换按钮需有 `data-autp-id="browser-render-mode-toggle"`；会话摘要 `BrowserSessionSummary` 增加可选 `renderMode` 供 `browser_list_tabs` 返回。
- 仍在 `browserTabs`（dev）之后；不新建 feature 标志。

## 实施步骤（建议分 commit）

1. `refactor(browser): extract native viewport component` —— 纯移动，行为不变。
2. `feat(native): add browser frame-embedding probe` —— Rust 命令 + 头解析单测 + 注册到 invoke handler；`cargo fmt` 三个 manifest。
3. `feat(browser): add render-mode decision and session state` —— `render-mode.ts` + store 字段 + 单测（localhost、DENY、SAMEORIGIN、frame-ancestors、超时、用户覆盖、origin 缓存）。
4. `feat(browser): render embeddable pages in iframe` —— `BrowserFrameView.vue`、TabView 分支、工具栏切换按钮、菜单禁用状态、CSP 修改、描边。
5. 文档：更新 `docs/plugins/plugin-catalog.md` 中浏览器描述（如有），本文件状态改为「已实现」。

## 验收

自动（定向，不跑全量）：

- `npx vitest run packages/distro-docs/src/browser`
- `cargo test --manifest-path crates/tano-native/Cargo.toml frame_probe`
- `npm run structure:check`、`npm run boundary:check`、`npx vue-tsc --noEmit -p packages/distro-docs`（或仓库对应的类型检查命令）

桌面手动（`npm run desktop`）：

1. 打开 `http://127.0.0.1:<port>` 本地页 → iframe 模式；打开菜单/下拉时不再出现占位图，菜单可直接盖在网页上。
2. 打开 `https://github.com` → 自动原生模式，可登录。
3. iframe 模式下点「完整浏览器模式」→ 切到原生，再切回 iframe；两边都不残留原生 Webview 覆盖层。
4. iframe 模式下后退/前进/刷新/缩放行为符合上表；查找、打印菜单禁用并有提示。
5. 灰底页面左侧与侧栏有清晰分界。
6. iframe 内测试页无法调用 Tauri IPC。
7. 关闭标签、切换标签、拆分视图时无残留 Webview、无报错。
