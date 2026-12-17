# 浏览器首屏取证明细（2026-12-16）

> SPDX-License-Identifier: Apache-2.0

[冷启动预算与各轮结果](../architecture/cold-start-budget.md)使用未插桩的生产构建。此处另取一次改动前分支 `c59f34a` 的 Chromium Performance trace，观察打开演示工作区至编辑器可见的路径。诊断时机器上另有编译任务，绝对值不参与门禁。页面时间从 navigationStart 起算，单位 ms，编辑器可见检查后采样点为 1048.2 ms。

## 主线程激活

在生产副本对外壳和受信模块的 `kernel.load` 前后插入 User Timing 标记，CDP Tracing 采集 devtools.timeline、blink.user_timing、v8、loading。激活列是主线程发起调用到返回的经过时间，包含异步调度，并非独占 CPU 时间。导入列是等待并行预取结果的剩余时间。0.0 代表在测量精度内已就绪。阶段是本轮决策，未标注时为 critical。

| 模块 | 激活开始 | 激活耗时 | 导入等待 | 阶段 | 原因 |
|---|---:|---:|---:|---|---|
| `tano.workbench` | 338.9 | 2.5 | — | critical | 挂载、恢复入口和设置 |
| `tano.editor.markdown` | 416.0 | 1.3 | 64.5 | critical | 首个文档及快捷键、输入规则注册表 |
| `tano.plans` | 420.1 | 2.2 | 2.8 | critical | 首屏侧栏、设置和日程服务 |
| `tano.graph` | 423.5 | 0.3 | 1.0 | on-demand | 按钮与命令用清单占位，图谱视图由标签唤起 |
| `tano.assistant` | 426.5 | 2.5 | 2.7 | critical | 首屏入口、内联交互和会话能力 |
| `tano.templates` | 429.0 | 0.5 | 0.0 | critical | 新建文档依赖同步模板服务，助手需要工具目录 |
| `tano.plugins` | 434.5 | 2.7 | 4.9 | critical | 工作区审批、插件入口及快捷键 |
| `tano.data-tables` | 437.2 | 0.6 | 0.0 | critical | 文件控制器、查询能力和助手工具需同步可用 |
| `tano.folder-home` | 437.8 | 0.1 | 0.0 | on-demand | 目录标签匹配即可唤起 |
| `tano.attachments` | 439.8 | 0.2 | 1.9 | on-demand | 附件标签匹配即可唤起 |
| `tano.objects` | 440.3 | 0.2 | 0.3 | critical | 当前文档对象与属性面板 |
| `tano.suggestions` | 441.2 | 0.3 | 0.7 | critical | 编辑修订模式、首屏顶栏状态 |
| `tano.import` | 441.7 | 0.3 | 0.2 | critical | 导入命令和管线能力需可用，转换器独立按需加载 |

桌面专用的 `tano.mail`、`tano.ssh`、`tano.git`、`tano.updates`、`tano.ui-tree-inspector` 均未在浏览器路径激活，故无浏览器耗时。保持 critical，分别保留邮箱未读状态、SSH 认证监听、Git 同步和助手能力、更新状态以及独立检查器窗口内容。设置、外观和工作区随外壳启动。

## 沙箱

另在 `factorySandboxPlugin`、`activateSession` 和 `markSessionRunning` 记录包准备与会话边界。下表按首次包准备计算，含导入、解析和摘要等待，和编辑器工作重叠，不能直接当作可节省的 CPU 时间。

| 模块 | 开始 | 包准备耗时 | 采样时会话 | 阶段 | 原因 |
|---|---:|---:|---|---|---|
| `presentation-preview` | 592.1 | 104.5 | 950.8 开始，尚未完成 | after-first-paint | 保留自动运行，打开预览可提前唤起 |
| `word-preview` | 696.7 | 196.3 | 950.9 开始，尚未完成 | after-first-paint | 保留自动运行，打开预览可提前唤起 |
| `import-source-markdown` | 893.1 | 38.5 | idle | on-demand | 等待 import.source 服务请求 |
| `import-source-evernote` | 931.6 | 4.3 | idle | on-demand | 等待 import.source 服务请求 |
| `import-source-documents` | 935.9 | 4.5 | idle | on-demand | 等待 import.source 服务请求 |
| `import-source-accounts` | 940.5 | 4.8 | idle | on-demand | 等待 import.source 服务请求 |
| `import-source-siyuan` | 945.4 | 4.3 | idle | on-demand | 等待 import.source 服务请求 |

`tano.editor.chinese-input` 为 critical 声明式预绑定。其 worker 在恢复阶段运行，本次采样前未记录到完成的 worker 激活，预绑定和挂载未单独计时。停用的种子不预绑定，失败时撤回。独立文件窗口与移动端在挂载前绑定规则。

其余出厂沙箱模块此次均未进入启动路径，保留原启用条件和原始 activationEvents。未标记的条目使用 critical 默认值，只有满足启用条件后才参与加载。

- 绘图、写作和研究扩展包括 `excalidraw`、`typeset`、`mind-map`、`periodic-notes`、`charts`、`zotero-citations`。
- 工作流及对话扩展包括 `kanban`、`task-insights`、`github-importer`、`daily-report`、`agent.chat`。
- 外观包括 `theme-paper`、`theme-tide`、`theme-contrast`、`theme-layouts`、`material-icon-theme`、`vscode-icons`。已启用外观仍走原路径以保持首帧一致。

## 首屏资源

performance.setResourceTimingBufferSize(2000) 后读取 PerformanceResourceTiming。共 295 条，包含 250 个 JS、41 个 CSS 和 4 个字体。字节列取原构建文件长度，避免把临时插桩算到发布体积。请求开始、结束取诊断副本。入口 HTML 不在 Resource Timing 清单中。

| 资源 | 字节 | 开始 | 结束 |
|---|---:|---:|---:|
| `index-x3W-wBFy.js` | 139057 | 14.5 | 24.1 |
| `TanoUISansSC-Regular-CNGbcoAV.woff2` | 1284416 | 32.3 | 39.5 |
| `start-C_Ng7qBV.js` | 144790 | 53.5 | 61.5 |
| `window-DuhUjj0E.js` | 15360 | 53.6 | 58.3 |
| `start-bC-paiMl.css` | 219601 | 53.7 | 61.8 |
| `en-US-CMqXP4FD.js` | 316138 | 66.8 | 78.0 |
| `icon-labels-en-B2REaxuN.js` | 56949 | 66.9 | 72.4 |
| `plurals-en-US-CD1PJeOe.js` | 1249 | 67.1 | 71.1 |
| `App-LE5Qgfe3.js` | 4457 | 81.3 | 92.0 |
| `App.vue_vue_type_script_setup_true_lang-DV9W7-Jh.js` | 473436 | 81.5 | 122.4 |
| `context-DGQmDhU6.js` | 683 | 81.6 | 91.7 |
| `surface-motion-EDjazJ2R.js` | 8263 | 81.6 | 94.0 |
| `runtime-dom.esm-bundler-DSDAvmRI.js` | 25090 | 81.6 | 94.0 |
| `dom-realm-lGYxH7ZL.js` | 535 | 81.7 | 92.1 |
| `motion-BTgoxSbT.js` | 13590 | 81.8 | 116.0 |
| `frontmatter-display-yeyrtdQ3.js` | 66776 | 82.0 | 123.3 |
| `workspace-CfbHEHd2.js` | 162811 | 82.0 | 127.6 |
| `lexer-BMyYCV9t.js` | 47428 | 82.1 | 123.3 |
| `syntax-BjxtUbfX.js` | 47207 | 82.1 | 127.1 |
| `editor-DnHNytGo.js` | 81796 | 82.1 | 127.9 |
| `common-CxQNs0Fq.js` | 515610 | 82.2 | 159.6 |
| `DocumentScrollbar.vue_vue_type_script_setup_true_lang-Dp5WPZgO.js` | 8460 | 82.4 | 129.1 |
| `workspace-icons-DkdpCSpA.js` | 310316 | 82.4 | 143.5 |
| `ModalBackdrop.vue_vue_type_style_index_0_lang-C4lBY_oh.js` | 520 | 82.5 | 133.5 |
| `ModalBackdrop-BqtSQI9N.css` | 324 | 82.6 | 99.0 |
| `x-CrZIRZTI.js` | 170 | 82.7 | 133.5 |
| `_plugin-vue_export-helper-C9sHZvHh.js` | 1204 | 82.7 | 134.1 |
| `ShortcutHint-Dj3SRrhX.css` | 161 | 82.8 | 99.2 |
| `ShortcutHint-mPVChe2s.js` | 857 | 82.8 | 134.0 |
| `shortcuts-12lvImZZ.js` | 14593 | 82.9 | 139.4 |
| `chevron-right-CF8Pps3u.js` | 150 | 83.0 | 139.0 |
| `setting-examples-K7ru1ANe.js` | 3229 | 83.0 | 139.6 |
| `AppTooltip-VIb0c7jz.js` | 14148 | 83.0 | 139.7 |
| `selection-context-BCUKANQw.js` | 2422 | 83.0 | 144.6 |
| `AppTooltip-Cw25RCBx.css` | 1058 | 83.1 | 102.1 |
| `kernel-plugin-bridge-DkUrOPsQ.js` | 191019 | 83.1 | 155.1 |
| `puzzle-DAV6JzYQ.js` | 1526 | 83.2 | 144.8 |
| `timer-C9dcE84l.js` | 3514 | 83.2 | 144.9 |
| `model-DIjV0yYL.js` | 987 | 83.3 | 148.5 |
| `PreviewSkeleton-C7AN_oLt.js` | 5457 | 83.3 | 148.7 |
| `PreviewSkeleton-Cuvqyh3I.css` | 9740 | 83.4 | 102.4 |
| `kernel-plugin-bridge-Dm51R56-.css` | 305 | 83.5 | 101.1 |
| `lock-keyhole-DD5_nDhN.js` | 275 | 83.5 | 148.7 |
| `ButtonVisibilityGroup-B7830Fj7.js` | 9652 | 83.5 | 149.0 |
| `check--VR8SJwq.js` | 140 | 83.6 | 154.3 |
| `list-B5TeuSZR.js` | 323 | 83.7 | 154.4 |
| `list-ordered-B9LASwhp.js` | 468 | 83.7 | 154.6 |
| `ButtonVisibilityGroup-DF51s7Go.css` | 380 | 83.8 | 103.8 |
| `copy-plus-CIUUOgY4.js` | 373 | 83.8 | 154.9 |
| `WorkspaceIcon.vue_vue_type_style_index_0_lang-DRvg13ww.js` | 119827 | 83.8 | 170.5 |
| `download-C2OBsVhk.js` | 283 | 83.9 | 160.6 |
| `upload-CLmCISSs.js` | 1677 | 83.9 | 160.6 |
| `pause-hmnIyroJ.js` | 345 | 84.0 | 160.4 |
| `wrench-D7jieuaN.js` | 2604 | 84.0 | 160.6 |
| `play-B7_BEHz1.js` | 155 | 84.1 | 164.8 |
| `arrow-right-CpMew8_C.js` | 185 | 84.2 | 164.8 |
| `arrow-left-BOAN9VvJ.js` | 185 | 84.2 | 164.9 |
| `arrow-up-CB_FsS1o.js` | 182 | 84.2 | 165.1 |
| `workflow-C4rzGV8z.js` | 1544 | 84.2 | 165.1 |
| `square-kFp1hayJ.js` | 168 | 84.3 | 170.4 |
| `circle-BmWGPMZX.js` | 146 | 84.4 | 170.6 |
| `triangle-alert-CqqhrfiV.js` | 285 | 84.4 | 170.7 |
| `plus-q3YZOZYz.js` | 174 | 84.5 | 171.0 |
| `minus-CykHhQWY.js` | 133 | 84.5 | 170.7 |
| `map-pin-FDTebQqY.js` | 516 | 84.5 | 176.6 |
| `unlink-CO1NJiFM.js` | 549 | 84.5 | 176.4 |
| `at-sign-DgmeP_fi.js` | 214 | 84.6 | 176.5 |
| `send-_naJwmm0.js` | 311 | 84.6 | 176.7 |
| `mail-D1CTY7DT.js` | 231 | 84.7 | 176.7 |
| `message-circle-CCvKJ3ma.js` | 168 | 84.7 | 176.7 |
| `thumbs-up-Bf2x4AVM.js` | 576 | 84.8 | 182.6 |
| `gauge--jfA_Edr.js` | 197 | 84.9 | 182.8 |
| `clock-3-Cvz7Rdkj.js` | 202 | 85.0 | 182.8 |
| `refresh-cw-BEPtyQPu.js` | 341 | 85.0 | 183.0 |
| `rotate-cw-Borw7WUP.js` | 221 | 85.0 | 183.0 |
| `trash-2-IxDfVBl_.js` | 378 | 85.1 | 183.2 |
| `list-filter-Cfa5dNDM.js` | 216 | 85.1 | 188.8 |
| `hammer-CYaXRdHF.js` | 392 | 85.1 | 188.9 |
| `mic-BCtQuHOC.js` | 291 | 85.2 | 189.0 |
| `bot-OQvVDxM8.js` | 349 | 85.3 | 188.9 |
| `earth-sH1z8Wf6.js` | 414 | 85.3 | 189.0 |
| `cloud-upload-fususYRg.js` | 271 | 85.3 | 189.1 |
| `git-branch-Dokka8Jd.js` | 295 | 85.4 | 195.2 |
| `package-sT3GHpb-.js` | 407 | 85.4 | 195.1 |
| `wifi-LgOySxET.js` | 301 | 85.4 | 195.4 |
| `panels-top-left-BdWFNyGR.js` | 247 | 85.6 | 195.4 |
| `monitor-CWTET7Nj.js` | 280 | 85.6 | 195.5 |
| `printer-B2RnJwF1.js` | 340 | 85.7 | 195.5 |
| `file-code-2-WmhAC9Gu.js` | 317 | 85.7 | 201.1 |
| `paperclip-DatImtl7.js` | 321 | 85.7 | 201.2 |
| `scroll-text-WwkvDqsz.js` | 369 | 85.8 | 201.2 |
| `sticky-note--lWw8dOs.js` | 784 | 85.8 | 201.2 |
| `flag-wNhC5Cz0.js` | 235 | 85.9 | 201.3 |
| `key-round-CqJ4Lhh3.js` | 375 | 86.0 | 201.4 |
| `cloud-DHTFtg-r.js` | 181 | 86.0 | 207.3 |
| `house-Bg1CsygP.js` | 310 | 86.0 | 207.3 |
| `user-round-v8koXqjk.js` | 197 | 86.0 | 207.1 |
| `terminal-DT16mQaP.js` | 212 | 86.1 | 207.4 |
| `server-DZN95gmq.js` | 359 | 86.1 | 207.4 |
| `archive-ECZbita5.js` | 274 | 86.2 | 207.4 |
| `folder-open-D3_-tmRS.js` | 312 | 86.2 | 212.9 |
| `book-open-C2u86iS_.js` | 299 | 86.2 | 212.9 |
| `WorkspaceIcon-T2krxwAE.css` | 424 | 86.3 | 106.3 |
| `file-plus-2-CduKSNlo.js` | 305 | 86.4 | 213.0 |
| `folder-plus-6so_nkOd.js` | 326 | 86.5 | 213.0 |
| `text-cursor-input-DvCGKs-y.js` | 418 | 86.5 | 213.1 |
| `eye-off-DtDquUm7.js` | 450 | 86.5 | 213.1 |
| `layout-template-BLL5uC1K.js` | 306 | 86.5 | 219.2 |
| `arrow-down-to-line-DkMNV_R1.js` | 227 | 86.6 | 219.4 |
| `corner-down-left-C4AfnhN8.js` | 214 | 86.7 | 219.7 |
| `enter-stagger-BAlCtq5Q.js` | 779 | 86.7 | 219.5 |
| `loader-circle-CYwME7Vw.js` | 164 | 86.7 | 219.7 |
| `data-tables-JRRc6BY-.js` | 10901 | 86.7 | 219.9 |
| `entry-drag-VDFGRvDs.js` | 411 | 86.8 | 226.7 |
| `animate-style-C6XafEJW.js` | 9627 | 86.8 | 227.4 |
| `PluginIcon-CnFlJVFw.css` | 295 | 86.9 | 107.9 |
| `PluginIcon-BrrnBfxy.js` | 16794 | 86.9 | 227.3 |
| `ResourceIcon-CC3NXw0n.css` | 274 | 87.0 | 107.7 |
| `git-fork-OxKwqkO1.js` | 345 | 87.0 | 227.1 |
| `ResourceIcon-BaPVxrX8.js` | 9046 | 87.0 | 227.3 |
| `external-link-Cpvqs77z.js` | 271 | 87.1 | 227.1 |
| `page-width-CHMmltZZ.js` | 11705 | 87.1 | 235.9 |
| `DocumentFileIcon.vue_vue_type_style_index_0_lang-CqMpFUh_.js` | 1538 | 87.2 | 236.0 |
| `DocumentFileIcon-Dm7Ub4Wn.css` | 110 | 87.3 | 109.1 |
| `page-width-n0-8O49k.css` | 4240 | 87.4 | 112.3 |
| `tano-logo-CG4El9OP.js` | 3326 | 87.4 | 235.6 |
| `chevron-down-v3nOMwDI.js` | 148 | 87.5 | 234.9 |
| `use-interface-font-Nf6VTvAB.js` | 32942 | 87.6 | 238.0 |
| `user-activity-mkbSgD_w.js` | 1871 | 87.7 | 236.2 |
| `arrow-up-right-DRAYPnWz.js` | 186 | 87.7 | 242.0 |
| `ellipsis-QRg3PKnY.js` | 242 | 87.8 | 242.2 |
| `client-CqA3V62D.js` | 1687 | 87.8 | 242.6 |
| `store-QDtPlCUO.js` | 3818 | 87.8 | 242.5 |
| `chevron-up-Cspw4yo1.js` | 148 | 87.9 | 242.3 |
| `scroll-fade-CJ_T0wUd.js` | 1461 | 87.9 | 242.7 |
| `square-pen-DApmirj6.js` | 340 | 88.0 | 248.4 |
| `editor-mode-BMghEB-c.js` | 938 | 88.1 | 248.2 |
| `view-tabs-BRWMGZ3N.js` | 392 | 88.2 | 248.4 |
| `toolbar-preference-BRJJjNua.js` | 276 | 88.2 | 248.7 |
| `use-editor-font-Dc3g1kOg.js` | 415 | 88.4 | 248.7 |
| `browser-B9t4wf-X.js` | 15826 | 88.4 | 249.1 |
| `blocks-BAZKlY_Q.js` | 287 | 88.5 | 254.2 |
| `storage-workspace-1zX8xnWt.js` | 1456 | 88.5 | 254.3 |
| `index-CcioAuGX.js` | 50297 | 88.5 | 254.9 |
| `index-BBgdIGeA.css` | 496 | 88.6 | 112.4 |
| `DesktopWindow.vue_vue_type_style_index_0_lang-B-hsjRJ4.js` | 4536 | 88.7 | 254.5 |
| `assistant-tools-BOsBHHKo.js` | 7719 | 88.7 | 254.3 |
| `DesktopWindow-C3-_3wgV.css` | 5493 | 88.8 | 112.9 |
| `App-Dj8jQgQX.css` | 40666 | 88.9 | 117.1 |
| `markdown-demo-Da__xWRe.js` | 86524 | 89.1 | 256.0 |
| `index-D68cPM5f.js` | 67842 | 283.7 | 291.4 |
| `trust-store-CcQ_ObTj.js` | 62715 | 283.8 | 291.2 |
| `index-va_2RJyJ.js` | 6283 | 284.0 | 290.4 |
| `registry-Cjw4bHoc.js` | 2235 | 284.0 | 290.7 |
| `input-rules-D2rdKF5w.js` | 7489 | 284.0 | 290.6 |
| `view-host-B62Kxn7e.js` | 31081 | 284.0 | 290.5 |
| `_commonjs-dynamic-modules-TDtrdbi3.js` | 239 | 284.1 | 296.5 |
| `plugin-bridge-builder-BW28jXCA.js` | 552897 | 284.1 | 315.1 |
| `___vite-browser-external_commonjs-proxy-Bxe6OaRd.js` | 179 | 284.2 | 296.3 |
| `assistant-tools-BCAF3Tal.js` | 938 | 284.2 | 296.5 |
| `assistant-tasks-0yLkCzoF.js` | 3647 | 284.2 | 297.0 |
| `welcome-starters-CbnvTbdz.js` | 11438 | 284.2 | 302.0 |
| `assistant-bridge-fYQ3SABd.js` | 62271 | 284.2 | 300.6 |
| `align-left-ChpKFuQK.js` | 215 | 284.3 | 301.7 |
| `circle-check-CS-ceT-U.js` | 193 | 284.4 | 301.8 |
| `code-xml-9KDzPcq1.js` | 228 | 284.4 | 301.9 |
| `comments-CIx3knEl.js` | 3001 | 284.5 | 306.2 |
| `store-BE_0E0Ot.js` | 13867 | 284.5 | 306.4 |
| `store-CDV8tceE.js` | 101089 | 284.5 | 309.3 |
| `background-refresh-5azYvac7.js` | 4365 | 284.6 | 306.2 |
| `text-merge-DWni6cur.js` | 1153 | 284.6 | 306.2 |
| `character-BYfa5rQ4.js` | 142 | 284.6 | 309.4 |
| `index-su4vS7JM.js` | 16060 | 284.7 | 309.6 |
| `contribution-ndMlRMkX.js` | 101055 | 341.9 | 355.5 |
| `PluginSurface-Bo_XNE_O.css` | 2896 | 342.1 | 348.7 |
| `DocumentOutline.vue_vue_type_script_setup_true_lang-LVOaEdts.js` | 6317 | 342.1 | 349.4 |
| `PluginSurface-Copi5Clc.js` | 6785 | 342.1 | 349.4 |
| `DocumentAppearance.vue_vue_type_style_index_0_lang-BXYPJDtq.js` | 13921 | 342.2 | 349.7 |
| `WorkspaceIconPicker.vue_vue_type_style_index_0_lang-DJqPUoXb.js` | 12697 | 342.3 | 349.7 |
| `WorkspaceIconPicker-CmmfZgv_.css` | 5229 | 342.4 | 354.4 |
| `document-cover-gallery-CqxolIXM.js` | 121903 | 342.6 | 378.7 |
| `DocumentAppearance-B6PR39Y8.css` | 6105 | 342.7 | 354.6 |
| `message-square-C5XnPXUm.js` | 199 | 342.7 | 372.3 |
| `image-plus-GIJ_R0-p.js` | 383 | 342.7 | 372.0 |
| `DocumentOutline-CoM4m3Zs.css` | 156 | 342.9 | 354.2 |
| `DataTableChartView-DrGuitkv.js` | 7074 | 343.0 | 375.8 |
| `DataTablePage-B2JDy8wX.js` | 92481 | 343.0 | 378.4 |
| `type-BGd0XuOJ.js` | 265 | 343.1 | 377.2 |
| `DataTableChartView-C2LRiDhg.css` | 2877 | 343.2 | 354.8 |
| `ui-labels-CMsdNYRI.js` | 310 | 343.2 | 378.6 |
| `group-CXv3YwHB.js` | 445 | 343.4 | 380.2 |
| `copy-eSNjfX9I.js` | 252 | 343.4 | 382.9 |
| `chevron-left-C_URM5cb.js` | 150 | 343.5 | 384.1 |
| `grip-vertical-RPIQIBcK.js` | 386 | 343.5 | 384.3 |
| `DocumentComments-BZxRiejz.js` | 27685 | 343.7 | 387.8 |
| `rotate-ccw-BbRPQMfI.js` | 220 | 343.8 | 387.8 |
| `CommentConversation-DMDea6Y8.js` | 15810 | 343.8 | 388.1 |
| `CommentConversation-BkWShpy8.css` | 10046 | 343.9 | 355.2 |
| `reply-3f6G7xlg.js` | 206 | 343.9 | 388.2 |
| `headless-APHY3xD6.js` | 4631 | 344.0 | 388.5 |
| `line-Cuk-oybB.js` | 690 | 344.2 | 393.0 |
| `comment-projection-DScTerjM.js` | 321409 | 344.2 | 407.7 |
| `DocumentComments-BkxGhXVW.css` | 3784 | 344.3 | 359.4 |
| `link-2-BlHRJ0jB.js` | 262 | 344.4 | 393.2 |
| `undo-2-hiVzVDr_.js` | 228 | 344.7 | 393.3 |
| `layout-grid-izqOTpWi.js` | 366 | 344.9 | 393.2 |
| `DataTablePage-C0YLPo4q.css` | 28329 | 345.0 | 360.2 |
| `DocumentStatus-B9NNKuKR.js` | 4129 | 345.2 | 393.3 |
| `circle-dot-D_YSBULh.js` | 197 | 345.3 | 397.9 |
| `DocumentStatus-DGxVKVlw.css` | 1778 | 345.4 | 359.5 |
| `circle-alert-Bk73RZcA.js` | 270 | 345.4 | 398.2 |
| `image-mAfBiPlD.js` | 290 | 345.5 | 398.2 |
| `PluginMenu-CwvYBcKK.css` | 510 | 345.6 | 359.1 |
| `DocumentPrintButton.vue_vue_type_script_setup_true_lang-Dbo7xQvG.js` | 969 | 345.6 | 398.4 |
| `PluginMenu-VDgLrAU5.js` | 1084 | 345.6 | 398.4 |
| `repeat-2-BG0Cs8Ry.js` | 293 | 345.7 | 402.9 |
| `message-square-diff-CcUtfjB6.js` | 309 | 345.8 | 403.0 |
| `move-horizontal-Ch8XP_XB.js` | 230 | 346.2 | 403.1 |
| `host-blocks-zG-uCqJs.js` | 852 | 346.4 | 403.0 |
| `index-C0yumtDD.js` | 6045 | 346.4 | 403.3 |
| `settings-Bw-P7MFL.js` | 3275 | 346.4 | 408.5 |
| `contribution-B_GL_Z4M.css` | 16822 | 346.6 | 359.7 |
| `contribution-Ba7kstCp.js` | 67121 | 347.0 | 411.8 |
| `ical-C4EOBNZw.js` | 90673 | 347.1 | 413.0 |
| `workspace-objects-C54u1gsm.js` | 369 | 347.3 | 408.5 |
| `workspace-objects-CnuEAJ6p.js` | 2848 | 347.3 | 408.6 |
| `structured-merge-DZwDPnjI.js` | 2130 | 347.5 | 412.7 |
| `calendar-DIEpdh1t.js` | 5208 | 347.5 | 413.1 |
| `plan-date-CdGfvbda.js` | 1278 | 347.6 | 413.3 |
| `settings-CFDj0umV.js` | 1322 | 347.7 | 413.3 |
| `calendar-preferences-BPRV-It-.js` | 475 | 347.7 | 418.3 |
| `contribution-BWnw_DF9.js` | 3920 | 347.8 | 418.9 |
| `contribution-C-zscG1j.js` | 73824 | 348.0 | 422.8 |
| `AssistantButterfly-MMHC7FxP.css` | 3152 | 348.1 | 360.0 |
| `AssistantButterfly-EQtPAqCF.js` | 2084 | 348.1 | 418.8 |
| `contribution-CKGuyuZO.css` | 2488 | 348.2 | 364.8 |
| `contribution-Cagf9uSO.js` | 61724 | 348.3 | 422.4 |
| `contribution-D6YI41Wh.css` | 4796 | 348.4 | 365.0 |
| `contribution-zkUXdmBw.js` | 230221 | 348.5 | 430.0 |
| `shield-alert-BFP9VQpy.js` | 373 | 348.7 | 422.6 |
| `shield-check-769ns80q.js` | 340 | 348.7 | 422.9 |
| `workspace-relations-DghOv9I2.js` | 1740 | 348.8 | 423.1 |
| `square-terminal-DyIVq4hg.js` | 262 | 348.8 | 428.6 |
| `contribution-izpfXFZ3.css` | 36447 | 348.9 | 365.7 |
| `contribution-DENYeCn_.js` | 26054 | 349.0 | 430.1 |
| `contribution-Bw3CRrcy.js` | 6882 | 349.1 | 429.4 |
| `contribution-bcvQDHRW.css` | 2186 | 349.4 | 365.2 |
| `contribution-QH6Os35B.js` | 14662 | 349.5 | 430.2 |
| `code-preview-Cu3TxtZt.js` | 908 | 349.7 | 429.0 |
| `papaparse.min-D9XzX_MY.js` | 19244 | 349.7 | 436.2 |
| `PdfPreview-BZzOJhPQ.js` | 15273 | 349.9 | 436.1 |
| `panel-left-DnhpsHE9.js` | 207 | 350.0 | 435.0 |
| `PdfPreview-CiQ0yRV3.css` | 6836 | 350.2 | 365.4 |
| `contribution-CPi801Gr.css` | 4003 | 350.4 | 365.9 |
| `contribution-DMsJwpvD.js` | 23588 | 350.6 | 436.3 |
| `graph-layout-DBwpwPa6.js` | 13536 | 350.7 | 436.2 |
| `contribution-BHU07Ken.css` | 6828 | 350.8 | 374.0 |
| `timer-DWAvo6M8.js` | 2792 | 350.8 | 435.9 |
| `contribution-Bnj4JcgV.js` | 2097 | 351.1 | 439.2 |
| `contribution-BmiB8gzq.js` | 33510 | 351.1 | 439.7 |
| `workspace-import-Dw5DL7l0.js` | 18515 | 351.2 | 439.5 |
| `SidebarPlan-CWezPWWL.js` | 43271 | 468.6 | 475.3 |
| `CalendarQuickCreateDialog-dW42SpRl.js` | 13334 | 468.7 | 475.2 |
| `PlanDateField-Bl0nM_1s.js` | 6848 | 468.9 | 474.9 |
| `PlanDateField-DJv0nr0G.css` | 4160 | 469.0 | 474.1 |
| `CalendarQuickCreateDialog-BYtZn6BV.css` | 8458 | 469.2 | 474.5 |
| `PlanProviderIcon-ECY08rWL.js` | 16627 | 469.2 | 475.3 |
| `file-up-COcLNkIF.js` | 321 | 469.4 | 480.5 |
| `icloud-HOFywwwc.js` | 4964 | 469.4 | 480.9 |
| `PlanProviderIcon-B6XZ1Hjt.css` | 540 | 469.5 | 480.3 |
| `SidebarPlan-D4OefAMP.css` | 21416 | 469.7 | 481.0 |
| `Inter-Latin-Dx4kXJAl.woff2` | 48256 | 489.4 | 540.1 |
| `TanoUISansSC-Medium-qnOg5QF3.woff2` | 1308356 | 495.7 | 543.5 |
| `TanoUISansSC-Bold-iX957gYi.woff2` | 1343900 | 578.6 | 643.0 |
| `bundle.tano-plugin-fAMz7z7A.js` | 422454 | 593.7 | 606.3 |
| `EditorTools-CHNM6szw.js` | 23259 | 614.1 | 622.2 |
| `EditorToolbar-CGf8wS0x.js` | 31727 | 614.2 | 622.4 |
| `block-icons-Dcq6H9cl.js` | 2499 | 614.4 | 621.3 |
| `quote-D_dxFhkh.js` | 410 | 614.6 | 620.7 |
| `EditorToolbar-Bx2qZBqN.css` | 8015 | 614.9 | 620.9 |
| `EditorTools-CbTotMIO.css` | 4421 | 615.1 | 622.0 |
| `MarkdownEditor-B-w0vaXg.js` | 2061 | 619.8 | 627.7 |
| `MarkdownEditor.vue_vue_type_script_setup_true_lang-CicQEDXO.js` | 2072988 | 619.9 | 678.4 |
| `source-highlight-DkUIbv_U.js` | 7534 | 620.1 | 627.8 |
| `eraser-Cv0273jL.js` | 290 | 620.4 | 627.2 |
| `search-Dn8YXxVy.js` | 1075 | 620.6 | 627.9 |
| `mouse-pointer-click-DZLkT4RE.js` | 433 | 620.8 | 627.8 |
| `folder-Jc999mft.js` | 249 | 622.3 | 630.0 |
| `MarkdownEditor-BOvhZl6_.css` | 30249 | 622.8 | 630.4 |
| `bundle.tano-plugin-CJPAPWTo.js` | 808575 | 697.0 | 714.9 |
| `bundle.tano-plugin-DlW1vW8m.js` | 8396 | 893.4 | 895.8 |
| `bundle.tano-plugin-WRjHnm4M.js` | 14255 | 931.9 | 934.7 |
| `bundle.tano-plugin-CeFOhQLV.js` | 13783 | 936.1 | 938.9 |
| `bundle.tano-plugin-BnU6-sTI.js` | 10451 | 940.7 | 943.8 |
| `bundle.tano-plugin-CCBbwctL.js` | 18619 | 945.6 | 948.2 |
