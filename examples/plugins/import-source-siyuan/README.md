# 思源笔记导入来源（社区导入来源模块样板与教程）

> SPDX-License-Identifier: Apache-2.0

本模块把思源笔记导出的 `.sy.zip` 压缩包与单个 `.sy` JSON AST 文档转换为 Tano 工作区 Markdown 与附件。它**只使用公开的 Plugin V2 能力**（零工作区写权限、零原生权限），可直接作为社区或 Agent 编写新导入来源模块的样板。

## 执行域与能力声明

- **来源与执行域**：`origin: factory`（社区复用时为 `user` / `workspace` / `community`）、`domain: sandboxed`（Worker 沙箱）。
- **权限（`permissions`）**：空数组 `[]` —— 转换过程是纯函数，不直接写工作区，任何预览取消都不会触碰工作区文件。
- **提供能力（`provides`）**：`import.source`（映射为内核能力 `tano.service.import-source-siyuan.import.source`）。
- **可选依赖（`requires` / `usesServices`）**：`{ "pluginId": "import", "service": "pipeline", "optional": true }`（调用 `tano.import` 开放给沙箱的 `import.pipeline` 能力，按分块读取大文件、解压 ZIP 条目并传递大附件句柄）。
- **卸载与降级**：停用或卸载 `tano.import` 后，本模块保持未激活（`idle`）且不报错；停用或卸载本模块只移除「思源笔记」导入来源，不影响其他来源和已导入的 Markdown 文件。

---

## 教程：如何编写一个新的 Tano 导入来源模块

### 1. 声明 `manifest.json`

只需声明 `services: [{ name: "import.source" }]`、`usesServices` 指向 `import.pipeline`（`optional: true`），以及按需激活事件 `onService:import.source`（冷启动零开销）：

```json
{
  "manifestVersion": 2,
  "apiVersion": 1,
  "id": "my-format-importer",
  "name": "我的格式导入来源",
  "version": "1.0.0",
  "description": "将 .myfmt 文件转换为工作区 Markdown。",
  "engines": { "tano": ">=0.20.0" },
  "platforms": ["web", "desktop-local", "desktop-online", "mobile"],
  "objectTypes": [],
  "relationTypes": [],
  "permissions": [],
  "networkOrigins": [],
  "nativeCommands": [],
  "commands": [],
  "views": [],
  "activationEvents": ["onService:import.source"],
  "services": [
    { "name": "import.source", "description": "注册自定义导入来源与纯转换器" }
  ],
  "usesServices": [
    { "pluginId": "import", "service": "pipeline", "optional": true }
  ]
}
```

### 2. 实现 `import.source` 的两个动作：`describe` 与 `convert`

在 `main.ts` 中调用 `tano.services.register('import.source', handler)`：

1. **`{ action: "describe" }`**
   返回 `{ sources: [{ id, label, detail?, icon?, color?, category?, inputs: { extensions?, directory?, connection? } }] }`。
2. **`{ action: "convert", sourceId, input: { sessionId, files, accountPayload?, options? } }`**
   返回 `{ documents: [{ path, sourcePath?, markdown | markdownHandle }], attachments: [{ path, sourcePath?, mimeType?, bytesBase64 | handle }], warnings: [{ name, message }] }`。

### 3. 在沙箱中处理超过 400 KiB 的大附件与大文档

沙箱的 `attachments.write` 单次上限为 400 KiB，跨执行域 RPC 单次负载上限为 64 KiB。通过 `import.pipeline` 的**会话句柄协议**，沙箱来源模块可以无损处理高达 50 MiB 的大附件：

- **ZIP / 文件夹中的已有附件（零拷贝透传）**：调用 `blob.zipList` 获取条目句柄 `entry.handle`，直接在 `attachments` 中返回 `{ path, mimeType, handle: entry.handle }`。
- **内嵌在文本/XML 中的大附件（分块暂存）**：依次调用 `blob.stageStart` → 多次 `blob.stageAppend`（每块 ≤ 32 KiB）→ `blob.stageFinish`，把得到的 `handle` 返回给管线。
- **超过 24 KiB 的 Markdown 文档**：同样通过 `blob.stageStart / stageAppend / stageFinish` 暂存并在 `documents` 中返回 `markdownHandle`。
- 预览阶段所有暂存句柄仅存在管线内存中；用户取消预览时自动释放，绝不写入工作区；用户确认后由受信管线 `tano.import` 统一落盘、重写相对链接并处理同名冲突。

### 4. 本地测试、打包与校验

```bash
# 运行纯逻辑单元测试
npx vitest run examples/plugins/import-source-siyuan

# 打包为 Plugin V2 安装包并校验摘要与清单
npm run plugin -- pack examples/plugins/import-source-siyuan
npm run plugin -- verify examples/plugins/import-source-siyuan/import-source-siyuan-1.0.0.tano-plugin.json
```

### 5. Agent 自动生成与热替换（`stage` → `swap`）

Agent 可以直接复制本目录的 `manifest.json`、`model.ts`、`main.ts` 结构，针对任意新平台格式（如 Bear、语雀、Logseq 等）生成新的沙箱模块，通过内核 `stage` → `swap` 试跑并调用 `preview_import` 验证输出；若新版本抛错，观察窗口会自动回滚到上一个已知良好版本。

## 许可说明

本模块为依据思源笔记公开 `.sy` JSON AST 结构独立编写的洁净室实现，采用 Apache-2.0 许可，不含任何 AGPL/GPL 第三方代码。
