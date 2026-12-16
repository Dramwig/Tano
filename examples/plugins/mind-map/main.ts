// SPDX-License-Identifier: Apache-2.0
import type {
  PluginDocument,
  PluginJson,
  PluginUiTreeProvider,
  TanoPluginApi,
} from '@tano.page/workbench/plugin-sdk';
import {
  CHUNK_SIZE,
  DEFAULT_MINDMAP_FILENAME,
  MAX_MINDMAP_BYTES,
  addChildNode,
  addSiblingNode,
  assignDeterministicIds,
  countNodes,
  createCodeBlockTemplate,
  createDefaultMindMapMarkdown,
  deleteNode,
  findNodeWithParent,
  isMindMapFile,
  mergeMindMapDocuments,
  normalizeLayout,
  normalizeTheme,
  parseMindMapDocument,
  parseOutlineToTree,
  serializeMindMapDocument,
  setAllCollapsed,
  setFrontmatterMeta,
  toggleNodeCollapsed,
  updateNodeText,
  type MindMapLayout,
  type MindMapNode,
  type MindMapTheme,
} from './model';
import { renderMarkdownToMindMapSvg } from './svg-renderer';

function basename(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function displayTitleFromPath(path: string): string {
  return basename(path).replace(/\.mindmap\.md$/i, '').replace(/\.md$/i, '') || '思维导图';
}

function errorCodeOf(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return '';
}

function summarizeTreeForJson(node: MindMapNode, depth = 0, limit = { count: 0, max: 120 }): PluginJson {
  limit.count++;
  const children: PluginJson[] = [];
  if (depth < 8) {
    for (const child of node.children) {
      if (limit.count >= limit.max) break;
      children.push(summarizeTreeForJson(child, depth + 1, limit));
    }
  }
  return {
    id: node.id,
    text: node.text,
    ...(node.collapsed ? { collapsed: true } : {}),
    ...(children.length ? { children } : {}),
  };
}

function formatCompactOutline(node: MindMapNode, depth = 0, lines: string[] = [], maxLines = 120): string[] {
  if (lines.length >= maxLines) return lines;
  const indent = '  '.repeat(depth);
  lines.push(`${indent}- [${node.id}] ${node.text || '(空节点)'}`);
  for (const child of node.children) {
    if (lines.length >= maxLines) break;
    formatCompactOutline(child, depth + 1, lines, maxLines);
  }
  return lines;
}

function buildAutpNodes(
  root: MindMapNode,
  selectedId: string,
  editable: boolean,
  meta: { filePath?: string; layout: MindMapLayout; theme: MindMapTheme; dirty?: boolean },
) {
  const counter = { value: 0, max: 40 };
  const projectNode = (node: MindMapNode, depth: number): Record<string, unknown> | null => {
    if (counter.value >= counter.max) return null;
    counter.value++;
    const isRoot = depth === 0;
    const actions: Record<string, unknown>[] = [
      { name: 'select_node', description: `选中节点「${node.text || '空节点'}」`, risk: 'read' },
    ];
    if (node.children.length > 0) {
      actions.push({
        name: 'toggle_collapse',
        description: node.collapsed ? '展开此节点的子树' : '折叠此节点的子树',
        risk: 'read',
      });
    }
    if (editable) {
      actions.push(
        {
          name: 'add_child',
          description: `在「${node.text || '空节点'}」下新增子节点`,
          risk: 'confirm',
          paramsSchema: {
            type: 'object',
            properties: { text: { type: 'string', description: '子节点文字' } },
            additionalProperties: false,
          },
        },
        {
          name: 'add_sibling',
          description: `在「${node.text || '空节点'}」同级后新增节点`,
          risk: 'confirm',
          paramsSchema: {
            type: 'object',
            properties: { text: { type: 'string', description: '同级节点文字' } },
            additionalProperties: false,
          },
        },
        {
          name: 'edit_node',
          description: `修改节点「${node.text || '空节点'}」的文字`,
          risk: 'confirm',
          paramsSchema: {
            type: 'object',
            properties: { text: { type: 'string', description: '修改后的节点文字' } },
            required: ['text'],
            additionalProperties: false,
          },
        },
      );
      if (!isRoot) {
        actions.push({
          name: 'delete_node',
          description: `删除节点「${node.text || '空节点'}」及其子树`,
          risk: 'destructive',
        });
      }
    }

    const children: Record<string, unknown>[] = [];
    if (!node.collapsed && depth < 5) {
      for (const child of node.children) {
        const projected = projectNode(child, depth + 1);
        if (projected) children.push(projected);
      }
    }

    return {
      id: node.id,
      kind: 'mindmap_node',
      label: node.text || '(空节点)',
      state: {
        depth,
        selected: node.id === selectedId,
        collapsed: Boolean(node.collapsed),
        childCount: node.children.length,
      },
      actions,
      ...(children.length ? { children } : {}),
    };
  };

  const rootProjected = projectNode(root, 0);
  const canvasActions: Record<string, unknown>[] = [
    { name: 'fit_view', description: '适应窗口缩放导图', risk: 'read' },
    { name: 'expand_all', description: '展开全部导图节点', risk: 'read' },
    { name: 'collapse_all', description: '折叠全部导图分支', risk: 'read' },
  ];
  if (editable) {
    canvasActions.push({
      name: 'set_meta',
      description: '切换导图布局或主题',
      risk: 'confirm',
      paramsSchema: {
        type: 'object',
        properties: {
          layout: { type: 'string', enum: ['mindmap', 'logical', 'org'] },
          theme: { type: 'string', enum: ['auto', 'minimal', 'colorful'] },
        },
        additionalProperties: false,
      },
    });
  }

  return [
    {
      id: 'mindmap-canvas',
      kind: editable ? 'mindmap_editor' : 'mindmap_preview',
      label: meta.filePath ? displayTitleFromPath(meta.filePath) : editable ? '思维导图编辑器' : '文档导图预览',
      state: {
        filePath: meta.filePath ?? '',
        layout: meta.layout,
        theme: meta.theme,
        selectedNodeId: selectedId,
        nodeCount: countNodes(root),
        ...(meta.dirty !== undefined ? { dirty: meta.dirty } : {}),
      },
      actions: canvasActions,
      ...(rootProjected ? { children: [rootProjected] } : {}),
    },
  ];
}

export default async function activate(tano: TanoPluginApi) {
  let disposed = false;
  let seq = 0;
  const nextToken = () => `${Date.now().toString(36)}-${(++seq).toString(36)}`;

  let serial = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = serial.then(fn);
    serial = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  // ---- Preview state (Read-only full document mindmap) ----
  let previewDoc: PluginDocument | null = null;
  let previewLayout: MindMapLayout = 'mindmap';
  let previewTheme: MindMapTheme = 'auto';
  let previewSelectedId = 'n-0';
  let previewCommandNonce = 0;
  let previewPendingCommand: { action: string; nodeId?: string; nonce: number } | null = null;

  // ---- Editor state (.mindmap.md bidirectional editor) ----
  let editorDoc: PluginDocument | null = null; // Last known persisted disk baseline
  let editorDraftContent = ''; // Latest content (either synced with editorDoc or unsaved)
  let editorDirty = false;
  let editorRevision = '';
  let editorSelectedId = 'n-0';
  let editorFiles: { id: string; path: string }[] = [];
  let editorStatus = '';
  let editorError = '';
  let editorConflictNotice = '';
  let editorPendingCommand: { action: string; nodeId?: string; text?: string; nonce: number } | null = null;
  let editorCommandNonce = 0;
  let pendingUpload: { revision: string; baseHash: string; total: number; buffer: string } | null = null;

  // Coalescing timer for documents.changed
  let changeTimer: ReturnType<typeof setTimeout> | undefined;
  const changedDocIds = new Set<string>();
  let needsFullRefresh = false;

  const updatePreviewHeader = async () => {
    if (disposed) return;
    const hasDoc = Boolean(previewDoc);
    const title = previewDoc ? `导图预览 · ${displayTitleFromPath(previewDoc.path)}` : '文档导图预览';
    const nodeCount = previewDoc ? countNodes(parseOutlineToTree(previewDoc.content, displayTitleFromPath(previewDoc.path))) : 0;
    await tano.views.setHeader('preview', {
      title: title.slice(0, 200),
      status: hasDoc ? `${nodeCount} 节点` : '',
      ...(hasDoc
        ? {
            previewInfo: {
              label: '只读预览',
              detail: '根据当前文档的标题层级与列表实时生成思维导图；修改文档后自动刷新。',
            },
          }
        : {}),
      actions: [
        { id: 'fit', label: '适应窗口', icon: 'fit', disabled: !hasDoc },
        { id: 'expand-all', label: '展开全部', icon: 'plus', disabled: !hasDoc },
        { id: 'collapse-all', label: '折叠全部', icon: 'minus', disabled: !hasDoc },
        { id: 'open-source', label: '打开源文档', icon: 'open', disabled: !hasDoc, group: '文档' },
        { id: 'export-svg', label: '导出 SVG', disabled: !hasDoc, group: '导出' },
        { id: 'export-png', label: '导出 PNG', disabled: !hasDoc, group: '导出' },
      ],
    });
  };

  const renderPreview = async () => {
    if (disposed) return;
    await updatePreviewHeader();
    await tano.views.renderCustom('preview', {
      fileId: previewDoc?.id ?? null,
      path: previewDoc?.path ?? null,
      title: previewDoc ? displayTitleFromPath(previewDoc.path) : '',
      markdown: previewDoc?.content ?? '',
      layout: previewLayout,
      theme: previewTheme,
      selectedNodeId: previewSelectedId,
      command: previewPendingCommand,
    } as unknown as PluginJson);
  };

  const updateEditorHeader = async () => {
    if (disposed) return;
    const hasDoc = Boolean(editorDoc);
    const title = editorDoc ? displayTitleFromPath(editorDoc.path) : '思维导图';
    const status = editorConflictNotice
      ? '检测到外部修改冲突'
      : editorStatus || (hasDoc ? (editorDirty ? '有未保存更改' : '已保存') : '');
    await tano.views.setHeader('editor', {
      title: title.slice(0, 200),
      status: status.slice(0, 80),
      actions: [
        { id: 'fit', label: '适应窗口', icon: 'fit', disabled: !hasDoc },
        { id: 'expand-all', label: '展开全部', icon: 'plus', disabled: !hasDoc },
        { id: 'collapse-all', label: '折叠全部', icon: 'minus', disabled: !hasDoc },
        { id: 'create', label: '新建导图', group: '文件' },
        { id: 'open-source', label: '源码模式', icon: 'open', disabled: !hasDoc, group: '文件' },
        { id: 'export-svg', label: '导出 SVG', disabled: !hasDoc, group: '导出' },
        { id: 'export-png', label: '导出 PNG', disabled: !hasDoc, group: '导出' },
      ],
    });
  };

  const renderEditor = async () => {
    if (disposed) return;
    await updateEditorHeader();
    await tano.views.renderCustom('editor', {
      files: editorFiles,
      current: editorDoc ? { id: editorDoc.id, path: editorDoc.path } : null,
      revision: editorRevision,
      hash: editorDoc?.hash ?? '',
      content: editorDraftContent,
      dirty: editorDirty,
      selectedNodeId: editorSelectedId,
      status: editorStatus,
      error: editorError,
      conflictNotice: editorConflictNotice,
      command: editorPendingCommand,
    } as unknown as PluginJson);
  };

  const refreshEditorFileList = async () => {
    const items: { id: string; path: string }[] = [];
    let cursor: string | undefined;
    do {
      const page = await tano.documents.query({ query: '.mindmap.md', limit: 100, ...(cursor ? { cursor } : {}) });
      for (const file of page.items) {
        if (isMindMapFile(file.path)) items.push({ id: file.id, path: file.path });
      }
      cursor = page.nextCursor;
    } while (cursor && items.length < 200);
    editorFiles = items;
  };

  const openEditorDocument = async (fileId: string) => {
    const doc = await tano.documents.read(fileId);
    if (!isMindMapFile(doc.path)) {
      throw new Error('请选择 .mindmap.md 思维导图文件。');
    }
    editorDoc = doc;
    editorDraftContent = doc.content;
    editorDirty = false;
    editorRevision = nextToken();
    editorSelectedId = 'n-0';
    editorStatus = '已保存';
    editorError = '';
    editorConflictNotice = '';
    editorPendingCommand = null;
    pendingUpload = null;
    await tano.storage.set('last-mindmap-id', doc.id).catch(() => {});
    await refreshEditorFileList();
    await renderEditor();
  };

  const allocateMindMapPath = async (desired = DEFAULT_MINDMAP_FILENAME): Promise<string> => {
    await refreshEditorFileList();
    const existing = new Set(editorFiles.map((f) => f.path.toLowerCase()));
    if (!existing.has(desired.toLowerCase())) return desired;
    const stem = desired.replace(/\.mindmap\.md$/i, '');
    for (let i = 2; i < 1000; i++) {
      const candidate = `${stem} ${i}.mindmap.md`;
      if (!existing.has(candidate.toLowerCase())) return candidate;
    }
    return `${stem}-${nextToken().slice(-4)}.mindmap.md`;
  };

  const createMindMapDocument = async (title?: string) => {
    const cleanTitle = (title ?? '').trim();
    const desired = cleanTitle ? `${cleanTitle}.mindmap.md` : DEFAULT_MINDMAP_FILENAME;
    const path = await allocateMindMapPath(desired);
    const rootTitle = cleanTitle || displayTitleFromPath(path);
    const created = await tano.documents.create(path, createDefaultMindMapMarkdown(rootTitle));
    await openEditorDocument(created.id);
    await tano.views.open('editor');
  };

  /**
   * Persists `nextContent` to the open `.mindmap.md` file using read-baseline conditional write.
   * Never silently overwrites external edits: merges when remote changed before write, and
   * surfaces conflict state without retrying already-attempted conflicting writes.
   */
  const persistEditorContent = async (
    nextContent: string,
    expectedBaseHash: string,
    fromWorkerMutation = false,
  ): Promise<void> => {
    if (!editorDoc) return;
    if (new TextEncoder().encode(nextContent).length > MAX_MINDMAP_BYTES) {
      editorError = '导图文档超过 240 KiB 上限，请精简内容后重试。';
      await renderEditor();
      return;
    }

    editorStatus = '保存中…';
    editorError = '';

    // Always read current workspace revision first to detect concurrent external edits before write.
    const latest = await tano.documents.read(editorDoc.id);
    let contentToWrite = nextContent;
    let baselineHash = expectedBaseHash;
    let mergedExternal = false;

    if (latest.hash !== expectedBaseHash) {
      const merged = mergeMindMapDocuments(editorDoc.content, nextContent, latest.content);
      contentToWrite = merged.content;
      baselineHash = latest.hash;
      mergedExternal = true;
      if (merged.conflicts.length > 0) {
        editorConflictNotice = `已合并 ${merged.conflicts.length} 处外部冲突修改，冲突版本已保留在导图中。`;
      } else {
        editorConflictNotice = '';
      }
    }

    try {
      const result = await tano.documents.write(editorDoc.id, contentToWrite, baselineHash);
      const saved = await tano.documents.read(editorDoc.id);
      editorDoc = saved;
      editorDraftContent = saved.content;
      editorDirty = false;
      editorStatus = mergedExternal ? '已合并外部修改并保存' : '已保存';
      if (mergedExternal || fromWorkerMutation || result.hash !== saved.hash) {
        editorRevision = nextToken();
      }
      await renderEditor();
    } catch (cause) {
      const code = errorCodeOf(cause);
      if (code === 'CONFLICT' || code === 'STALE_BASELINE') {
        // Do NOT auto-retry a write that may have raced; reload latest and compute merge preview for user confirmation.
        try {
          const fresh = await tano.documents.read(editorDoc.id);
          const merged = mergeMindMapDocuments(editorDoc.content, nextContent, fresh.content);
          editorDoc = fresh;
          editorDraftContent = merged.content;
          editorDirty = true;
          editorRevision = nextToken();
          editorConflictNotice =
            merged.conflicts.length > 0
              ? `保存时检测到外部并发修改，已保留双方版本（${merged.conflicts.length} 处冲突），请确认后重新保存。`
              : '保存时检测到外部并发修改，已自动合并最新内容，请确认后保存。';
          editorError = '';
          editorStatus = '待确认保存';
        } catch (readErr) {
          editorError = readErr instanceof Error ? readErr.message : String(readErr);
        }
      } else if (code === 'READ_ONLY' || code === 'PERMISSION_DENIED') {
        editorError = '当前工作区或文件为只读状态，无法保存更改。';
      } else {
        editorError = cause instanceof Error ? cause.message : String(cause);
      }
      await renderEditor();
    }
  };

  /** Applies a structural mutation directly in the Worker (for commands, AUTP, and assistant tools). */
  const applyWorkerEditorMutation = async (
    mutate: (doc: ReturnType<typeof parseMindMapDocument>) => { changed: boolean; nextSelectedId?: string },
  ): Promise<boolean> => {
    if (!editorDoc) return false;
    const baseHash = editorDoc.hash;
    const parsed = parseMindMapDocument(editorDraftContent || editorDoc.content, displayTitleFromPath(editorDoc.path));
    const outcome = mutate(parsed);
    if (!outcome.changed) return false;
    assignDeterministicIds(parsed.root);
    const nextContent = serializeMindMapDocument(parsed);
    if (outcome.nextSelectedId) editorSelectedId = outcome.nextSelectedId;
    editorDraftContent = nextContent;
    editorDirty = true;
    await persistEditorContent(nextContent, baseHash, true);
    return true;
  };

  const openDocumentPreview = async (fileId?: string) => {
    let targetId = fileId;
    if (!targetId) {
      const active = await tano.editor.active();
      if (active?.fileId) targetId = active.fileId;
    }
    if (!targetId) {
      const page = await tano.documents.query({ limit: 50, sort: 'modified', direction: 'desc' });
      if (page.items.length === 0) {
        await tano.ui.toast('当前工作区没有可预览的 Markdown 文档', 'info');
        return;
      }
      const picked = await tano.ui.pick({
        title: '选择要以思维导图查看的文档',
        placeholder: '输入文档名搜索…',
        items: page.items.map((doc) => ({ id: doc.id, label: doc.name, description: doc.path })),
      });
      if (!picked) return;
      targetId = picked;
    }
    previewDoc = await tano.documents.read(targetId);
    previewSelectedId = 'n-0';
    previewPendingCommand = { action: 'fit', nonce: ++previewCommandNonce };
    await tano.views.open('preview');
    await renderPreview();
  };

  // ---- Service: mindmap.render (tano.service.mind-map.render) ----
  await tano.services.register('render', async (payload) => {
    const input = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
    if (typeof input.markdown !== 'string') {
      throw new Error('mindmap.render 需要提供 markdown 字符串参数');
    }
    const result = renderMarkdownToMindMapSvg({
      markdown: input.markdown,
      layout: input.layout !== undefined ? normalizeLayout(input.layout) : undefined,
      theme:
        input.theme === 'light' ||
        input.theme === 'dark' ||
        input.theme === 'minimal' ||
        input.theme === 'colorful' ||
        input.theme === 'auto'
          ? input.theme
          : undefined,
      maxDepth: typeof input.maxDepth === 'number' ? input.maxDepth : undefined,
      title: typeof input.title === 'string' ? input.title : undefined,
    });
    return result as unknown as PluginJson;
  });

  // ---- Commands ----
  await tano.commands.register('preview-document', (context) =>
    enqueue(async () => {
      await openDocumentPreview(context?.fileId);
    }),
  );

  await tano.commands.register('create', () =>
    enqueue(async () => {
      await createMindMapDocument();
    }),
  );

  await tano.commands.register('open-editor', (context) =>
    enqueue(async () => {
      if (context?.fileId) {
        await openEditorDocument(context.fileId);
        if (!context.viewAlreadyOpen) await tano.views.open('editor');
        return;
      }
      await refreshEditorFileList();
      if (!editorDoc && editorFiles.length > 0) {
        await openEditorDocument(editorFiles[0]!.id);
      } else {
        await renderEditor();
      }
      if (!context?.viewAlreadyOpen) await tano.views.open('editor');
    }),
  );

  await tano.commands.register('insert-block', () =>
    enqueue(async () => {
      try {
        await tano.editor.insert(createCodeBlockTemplate());
      } catch (cause) {
        const code = errorCodeOf(cause);
        if (code === 'READ_ONLY') {
          await tano.ui.toast('当前文档为只读，无法插入思维导图代码块', 'warning');
        } else {
          await tano.ui.toast('请先打开并聚焦一个 Markdown 文档再插入思维导图代码块', 'info');
        }
      }
    }),
  );

  await tano.commands.register('node-add-child', () =>
    enqueue(async () => {
      if (!editorDoc) {
        await tano.ui.toast('请先打开一个 .mindmap.md 导图文件', 'info');
        return;
      }
      const text = await tano.ui.prompt({
        title: '新增子节点',
        placeholder: '输入节点内容',
        defaultValue: '新子节点',
        confirmLabel: '添加',
      });
      if (text === null) return;
      await applyWorkerEditorMutation((doc) => {
        const added = addChildNode(doc, editorSelectedId, text.trim() || '新子节点');
        return { changed: Boolean(added), nextSelectedId: added?.id };
      });
    }),
  );

  await tano.commands.register('node-add-sibling', () =>
    enqueue(async () => {
      if (!editorDoc) {
        await tano.ui.toast('请先打开一个 .mindmap.md 导图文件', 'info');
        return;
      }
      const text = await tano.ui.prompt({
        title: '新增同级节点',
        placeholder: '输入节点内容',
        defaultValue: '新同级节点',
        confirmLabel: '添加',
      });
      if (text === null) return;
      await applyWorkerEditorMutation((doc) => {
        const added = addSiblingNode(doc, editorSelectedId, text.trim() || '新同级节点');
        return { changed: Boolean(added), nextSelectedId: added?.id };
      });
    }),
  );

  await tano.commands.register('node-delete', () =>
    enqueue(async () => {
      if (!editorDoc) {
        await tano.ui.toast('请先打开一个 .mindmap.md 导图文件', 'info');
        return;
      }
      if (editorSelectedId === 'n-0') {
        await tano.ui.toast('根节点不能删除', 'warning');
        return;
      }
      await applyWorkerEditorMutation((doc) => {
        const res = deleteNode(doc, editorSelectedId);
        return { changed: res.deleted, nextSelectedId: res.nextSelectedId };
      });
    }),
  );

  await tano.commands.register('node-toggle-collapse', () =>
    enqueue(async () => {
      if (editorDoc) {
        editorPendingCommand = {
          action: 'toggle-collapse',
          nodeId: editorSelectedId,
          nonce: ++editorCommandNonce,
        };
        await renderEditor();
      } else if (previewDoc) {
        previewPendingCommand = {
          action: 'toggle-collapse',
          nodeId: previewSelectedId,
          nonce: ++previewCommandNonce,
        };
        await renderPreview();
      }
    }),
  );

  // ---- View message handlers ----
  const unsubPreviewMsg = tano.views.onMessage('preview', (message) =>
    enqueue(async () => {
      if (!message || typeof message !== 'object' || Array.isArray(message)) return;
      const msg = message as Record<string, unknown>;
      if (msg.type === 'header-action' && typeof msg.action === 'string') {
        if (msg.action === 'open-source' && previewDoc) {
          await tano.documents.open(previewDoc.id);
          return;
        }
        previewPendingCommand = { action: msg.action, nonce: ++previewCommandNonce };
        await renderPreview();
        return;
      }
      if (msg.type === 'select' && typeof msg.nodeId === 'string') {
        previewSelectedId = msg.nodeId;
        return;
      }
      if (msg.type === 'set-meta') {
        if (msg.layout !== undefined) previewLayout = normalizeLayout(msg.layout);
        if (msg.theme !== undefined) previewTheme = normalizeTheme(msg.theme);
        await renderPreview();
        return;
      }
      if (msg.type === 'pick-document') {
        await openDocumentPreview();
        return;
      }
      if (msg.type === 'ready') {
        await renderPreview();
      }
    }),
  );

  const unsubEditorMsg = tano.views.onMessage('editor', (message) =>
    enqueue(async () => {
      if (!message || typeof message !== 'object' || Array.isArray(message)) return;
      const msg = message as Record<string, unknown>;

      if (msg.type === 'header-action' && typeof msg.action === 'string') {
        if (msg.action === 'create') {
          await createMindMapDocument();
          return;
        }
        if (msg.action === 'open-source' && editorDoc) {
          await tano.documents.open(editorDoc.id);
          return;
        }
        editorPendingCommand = { action: msg.action, nonce: ++editorCommandNonce };
        await renderEditor();
        return;
      }
      if (msg.type === 'ready') {
        await refreshEditorFileList();
        await renderEditor();
        return;
      }
      if (msg.type === 'create') {
        await createMindMapDocument();
        return;
      }
      if (msg.type === 'open' && typeof msg.id === 'string') {
        await openEditorDocument(msg.id);
        return;
      }
      if (msg.type === 'open-source' && editorDoc) {
        await tano.documents.open(editorDoc.id);
        return;
      }
      if (msg.type === 'reload' && editorDoc) {
        await openEditorDocument(editorDoc.id);
        return;
      }
      if (msg.type === 'select' && typeof msg.nodeId === 'string') {
        editorSelectedId = msg.nodeId;
        return;
      }
      if (msg.type === 'dirty') {
        editorDirty = Boolean(msg.dirty);
        editorStatus = editorDirty ? '有未保存更改' : '已保存';
        await updateEditorHeader();
        return;
      }
      if (msg.type === 'save' && typeof msg.content === 'string' && typeof msg.baseHash === 'string') {
        if (editorDoc && msg.revision === editorRevision) {
          editorDraftContent = msg.content;
          await persistEditorContent(msg.content, msg.baseHash, false);
        }
        return;
      }
      if (
        msg.type === 'save-begin' &&
        typeof msg.revision === 'string' &&
        typeof msg.baseHash === 'string' &&
        typeof msg.total === 'number' &&
        msg.total > 0 &&
        msg.total <= MAX_MINDMAP_BYTES
      ) {
        pendingUpload = { revision: msg.revision, baseHash: msg.baseHash, total: msg.total, buffer: '' };
        return;
      }
      if (
        msg.type === 'save-chunk' &&
        pendingUpload &&
        msg.revision === pendingUpload.revision &&
        typeof msg.chunk === 'string' &&
        msg.chunk.length <= CHUNK_SIZE &&
        pendingUpload.buffer.length + msg.chunk.length <= pendingUpload.total
      ) {
        pendingUpload.buffer += msg.chunk;
        return;
      }
      if (msg.type === 'save-commit' && pendingUpload && msg.revision === pendingUpload.revision) {
        const upload = pendingUpload;
        pendingUpload = null;
        if (editorDoc && upload.revision === editorRevision && upload.buffer.length === upload.total) {
          editorDraftContent = upload.buffer;
          await persistEditorContent(upload.buffer, upload.baseHash, false);
        }
      }
    }),
  );

  // ---- AUTP UI Tree Providers ----
  const editorUiTreeProvider: PluginUiTreeProvider = {
    provideChildren() {
      if (!editorDoc) {
        return [
          {
            id: 'mindmap-empty',
            kind: 'mindmap_empty',
            label: '尚未打开导图文件',
            actions: [{ name: 'create_mindmap', description: '新建未命名导图.mindmap.md', risk: 'confirm' }],
          },
        ] as unknown as ReturnType<PluginUiTreeProvider['provideChildren']>;
      }
      const parsed = parseMindMapDocument(
        editorDraftContent || editorDoc.content,
        displayTitleFromPath(editorDoc.path),
      );
      return buildAutpNodes(parsed.root, editorSelectedId, true, {
        filePath: editorDoc.path,
        layout: parsed.frontmatter.layout,
        theme: parsed.frontmatter.theme,
        dirty: editorDirty,
      }) as unknown as ReturnType<PluginUiTreeProvider['provideChildren']>;
    },
    async executeAction(localNodeId, action, args) {
      return enqueue(async () => {
        if (action === 'create_mindmap') {
          await createMindMapDocument();
          return { message: '已新建思维导图文件' };
        }
        if (!editorDoc) throw new Error('当前没有打开的导图文件');

        if (action === 'fit_view' || action === 'expand_all' || action === 'collapse_all') {
          const mapped = action === 'fit_view' ? 'fit' : action === 'expand_all' ? 'expand-all' : 'collapse-all';
          editorPendingCommand = { action: mapped, nonce: ++editorCommandNonce };
          await renderEditor();
          return { message: `已执行 ${mapped}` };
        }
        if (action === 'select_node') {
          editorSelectedId = localNodeId;
          editorPendingCommand = { action: 'select', nodeId: localNodeId, nonce: ++editorCommandNonce };
          await renderEditor();
          return { message: `已选中节点 ${localNodeId}` };
        }
        if (action === 'toggle_collapse') {
          editorPendingCommand = { action: 'toggle-collapse', nodeId: localNodeId, nonce: ++editorCommandNonce };
          await renderEditor();
          return { message: `已切换节点 ${localNodeId} 折叠状态` };
        }
        if (action === 'set_meta') {
          const layout = args.layout !== undefined ? normalizeLayout(args.layout) : undefined;
          const theme = args.theme !== undefined ? normalizeTheme(args.theme) : undefined;
          await applyWorkerEditorMutation((doc) => ({
            changed: setFrontmatterMeta(doc, { layout, theme }),
          }));
          return { message: '已更新导图布局与主题' };
        }
        if (action === 'add_child') {
          const text = typeof args.text === 'string' && args.text.trim() ? args.text.trim() : '新子节点';
          const ok = await applyWorkerEditorMutation((doc) => {
            const added = addChildNode(doc, localNodeId, text);
            return { changed: Boolean(added), nextSelectedId: added?.id };
          });
          if (!ok) throw new Error(`未找到节点 ${localNodeId}`);
          return { message: `已在 ${localNodeId} 下新增子节点「${text}」` };
        }
        if (action === 'add_sibling') {
          const text = typeof args.text === 'string' && args.text.trim() ? args.text.trim() : '新同级节点';
          const ok = await applyWorkerEditorMutation((doc) => {
            const added = addSiblingNode(doc, localNodeId, text);
            return { changed: Boolean(added), nextSelectedId: added?.id };
          });
          if (!ok) throw new Error(`未找到节点 ${localNodeId}`);
          return { message: `已在 ${localNodeId} 同级新增节点「${text}」` };
        }
        if (action === 'edit_node') {
          const text = typeof args.text === 'string' ? args.text : '';
          const ok = await applyWorkerEditorMutation((doc) => ({
            changed: updateNodeText(doc, localNodeId, text),
            nextSelectedId: localNodeId,
          }));
          if (!ok) throw new Error(`未找到节点 ${localNodeId} 或内容未变化`);
          return { message: `已更新节点 ${localNodeId}` };
        }
        if (action === 'delete_node') {
          const ok = await applyWorkerEditorMutation((doc) => {
            const res = deleteNode(doc, localNodeId);
            return { changed: res.deleted, nextSelectedId: res.nextSelectedId };
          });
          if (!ok) throw new Error(`无法删除节点 ${localNodeId}`);
          return { message: `已删除节点 ${localNodeId}` };
        }
        throw new Error(`不支持的导图动作：${action}`);
      });
    },
  };

  const previewUiTreeProvider: PluginUiTreeProvider = {
    provideChildren() {
      if (!previewDoc) return [];
      const root = parseOutlineToTree(previewDoc.content, displayTitleFromPath(previewDoc.path));
      return buildAutpNodes(root, previewSelectedId, false, {
        filePath: previewDoc.path,
        layout: previewLayout,
        theme: previewTheme,
      }) as unknown as ReturnType<PluginUiTreeProvider['provideChildren']>;
    },
    async executeAction(localNodeId, action) {
      return enqueue(async () => {
        if (!previewDoc) throw new Error('当前没有打开的导图预览');
        if (action === 'fit_view' || action === 'expand_all' || action === 'collapse_all') {
          const mapped = action === 'fit_view' ? 'fit' : action === 'expand_all' ? 'expand-all' : 'collapse-all';
          previewPendingCommand = { action: mapped, nonce: ++previewCommandNonce };
          await renderPreview();
          return { message: `已执行 ${mapped}` };
        }
        if (action === 'select_node') {
          previewSelectedId = localNodeId;
          previewPendingCommand = { action: 'select', nodeId: localNodeId, nonce: ++previewCommandNonce };
          await renderPreview();
          return { message: `已选中节点 ${localNodeId}` };
        }
        if (action === 'toggle_collapse') {
          previewPendingCommand = { action: 'toggle-collapse', nodeId: localNodeId, nonce: ++previewCommandNonce };
          await renderPreview();
          return { message: `已切换节点 ${localNodeId} 折叠状态` };
        }
        throw new Error(`预览模式不支持动作：${action}`);
      });
    },
  };

  const blockSelectedIds = new Map<string, string>();
  const serializeOutlineNodes = (node: MindMapNode, depth = 0, lines: string[] = []): string[] => {
    lines.push(`${'  '.repeat(depth)}- ${node.text}`);
    for (const child of node.children) {
      serializeOutlineNodes(child, depth + 1, lines);
    }
    return lines;
  };

  const blockUiTreeProvider: PluginUiTreeProvider = {
    provideChildren(context) {
      if (!context || context.location !== 'codeBlock' || typeof context.source !== 'string') {
        return [];
      }
      const key = `${context.fileId ?? ''}:${context.blockIndex ?? 0}`;
      const selectedId = blockSelectedIds.get(key) ?? '';
      const root = parseOutlineToTree(context.source, '思维导图');
      return buildAutpNodes(root, selectedId, !context.readonly, {
        filePath: context.fileId,
        layout: 'logical',
        theme: 'auto',
      }) as unknown as ReturnType<PluginUiTreeProvider['provideChildren']>;
    },
    async executeAction(localNodeId, action, args, context) {
      return enqueue(async () => {
        if (!context || context.location !== 'codeBlock') {
          throw new Error('缺少思维导图代码块上下文');
        }
        const key = `${context.fileId ?? ''}:${context.blockIndex ?? 0}`;
        if (action === 'select_node') {
          blockSelectedIds.set(key, localNodeId);
          return { message: `已选中代码块导图节点 ${localNodeId}` };
        }
        if (action === 'fit_view' || action === 'expand_all' || action === 'collapse_all' || action === 'toggle_collapse') {
          return { message: `已执行代码块导图动作 ${action}` };
        }
        if (
          context.readonly ||
          !context.fileId ||
          typeof context.contentFrom !== 'number' ||
          typeof context.contentTo !== 'number'
        ) {
          throw new Error('当前思维导图代码块不可编辑或缺少位置上下文');
        }
        const doc = await tano.documents.read(context.fileId);
        const currentSource = doc.content.slice(context.contentFrom, context.contentTo);
        const hasHeading = /^#{1,6}\s+/m.test(currentSource);
        const parsedDoc = hasHeading
          ? {
              frontmatter: { layout: 'logical' as const, theme: 'auto' as const, extra: {} },
              hasFrontmatter: false,
              frontmatterRaw: '',
              frontmatterDirty: false,
              eol: currentSource.includes('\r\n') ? ('\r\n' as const) : ('\n' as const),
              indentUnit: '  ',
              defaultMarker: '-' as const,
              prefixLines: [],
              suffixLines: [],
              trailingNewline: false,
              virtualRoot: false,
              root: parseOutlineToTree(currentSource, '思维导图'),
            }
          : parseMindMapDocument(currentSource, '思维导图');

        let changed = false;
        let message = '';
        if (action === 'add_child') {
          const text = typeof args.text === 'string' && args.text.trim() ? args.text.trim() : '新子节点';
          const added = addChildNode(parsedDoc, localNodeId, text);
          changed = Boolean(added);
          if (added) blockSelectedIds.set(key, added.id);
          message = `已在代码块节点 ${localNodeId} 下新增子节点「${text}」`;
        } else if (action === 'add_sibling') {
          const text = typeof args.text === 'string' && args.text.trim() ? args.text.trim() : '新同级节点';
          const added = addSiblingNode(parsedDoc, localNodeId, text);
          changed = Boolean(added);
          if (added) blockSelectedIds.set(key, added.id);
          message = `已在代码块节点 ${localNodeId} 同级新增节点「${text}」`;
        } else if (action === 'edit_node') {
          const text = typeof args.text === 'string' ? args.text : '';
          changed = updateNodeText(parsedDoc, localNodeId, text);
          if (changed) blockSelectedIds.set(key, localNodeId);
          message = `已更新代码块节点 ${localNodeId}`;
        } else if (action === 'delete_node') {
          const res = deleteNode(parsedDoc, localNodeId);
          changed = res.deleted;
          if (res.nextSelectedId) blockSelectedIds.set(key, res.nextSelectedId);
          message = `已删除代码块节点 ${localNodeId}`;
        } else {
          throw new Error(`代码块导图不支持动作：${action}`);
        }
        if (!changed) throw new Error(`未找到或未能修改代码块节点 ${localNodeId}`);

        const nextSource = hasHeading
          ? serializeOutlineNodes(parsedDoc.root).join(parsedDoc.eol)
          : serializeMindMapDocument(parsedDoc).replace(/\r?\n$/, '');
        await tano.documents.edit(
          doc.id,
          [{ from: context.contentFrom, to: context.contentTo, insert: nextSource }],
          doc.hash,
        );
        return { message };
      });
    },
  };

  const unregBlockTree = tano.views.registerUiTreeProvider?.('block', blockUiTreeProvider);
  const unregEditorTree = tano.views.registerUiTreeProvider?.('editor', editorUiTreeProvider);
  const unregPreviewTree = tano.views.registerUiTreeProvider?.('preview', previewUiTreeProvider);

  // ---- Assistant Tools & Context Provider ----
  await tano.assistant.registerTool('render_mindmap', async (args) => {
    if (typeof args.markdown !== 'string') {
      throw new Error('render_mindmap 需要提供 markdown 字符串');
    }
    const output = renderMarkdownToMindMapSvg({
      markdown: args.markdown,
      layout: args.layout !== undefined ? normalizeLayout(args.layout) : undefined,
      theme:
        args.theme === 'light' ||
        args.theme === 'dark' ||
        args.theme === 'minimal' ||
        args.theme === 'colorful' ||
        args.theme === 'auto'
          ? args.theme
          : undefined,
      maxDepth: typeof args.maxDepth === 'number' ? args.maxDepth : undefined,
      title: typeof args.title === 'string' ? args.title : undefined,
    });
    // Stay safely within the 32 KiB assistant tool response ceiling
    if (new TextEncoder().encode(output.svg).length > 28 * 1024) {
      return {
        svg: '',
        truncated: true,
        reason: 'SVG 超过助手单次工具返回 32 KiB 上限，请减少节点数或降低 maxDepth 后重试。',
        width: output.width,
        height: output.height,
        nodeCount: output.nodeCount,
      };
    }
    return output as unknown as PluginJson;
  });

  await tano.assistant.registerTool('inspect_mindmap', async (args, context): Promise<PluginJson> => {
    const targetId =
      typeof args.fileId === 'string' && args.fileId.trim()
        ? args.fileId.trim()
        : editorDoc?.id ?? previewDoc?.id ?? context.activeFileId;
    if (!targetId) {
      return { found: false, message: '当前没有打开的思维导图或活动文档。' };
    }
    const doc = await tano.documents.read(targetId);
    if (isMindMapFile(doc.path)) {
      const parsed = parseMindMapDocument(doc.content, displayTitleFromPath(doc.path));
      return {
        found: true,
        fileId: doc.id,
        path: doc.path,
        format: 'mindmap.md',
        layout: parsed.frontmatter.layout,
        theme: parsed.frontmatter.theme,
        nodeCount: countNodes(parsed.root),
        tree: summarizeTreeForJson(parsed.root),
      };
    }
    const root = parseOutlineToTree(doc.content, displayTitleFromPath(doc.path));
    return {
      found: true,
      fileId: doc.id,
      path: doc.path,
      format: 'markdown-outline',
      layout: previewLayout,
      theme: previewTheme,
      nodeCount: countNodes(root),
      tree: summarizeTreeForJson(root),
    };
  });

  await tano.assistant.registerTool('edit_mindmap', async (args): Promise<PluginJson> =>
    enqueue(async (): Promise<PluginJson> => {
      const targetId =
        typeof args.fileId === 'string' && args.fileId.trim() ? args.fileId.trim() : editorDoc?.id;
      if (!targetId) {
        throw new Error('请指定 .mindmap.md 文件的 fileId，或先打开一个导图文件。');
      }
      const doc = await tano.documents.read(targetId);
      if (!isMindMapFile(doc.path)) {
        throw new Error('edit_mindmap 仅支持编辑 .mindmap.md 导图文件。');
      }
      const parsed = parseMindMapDocument(doc.content, displayTitleFromPath(doc.path));
      const op = String(args.operation ?? '');
      const nodeId = typeof args.targetNodeId === 'string' && args.targetNodeId ? args.targetNodeId : 'n-0';
      let changed = false;

      if (op === 'add_child') {
        const added = addChildNode(parsed, nodeId, typeof args.text === 'string' ? args.text : '新节点');
        changed = Boolean(added);
      } else if (op === 'add_sibling') {
        const added = addSiblingNode(parsed, nodeId, typeof args.text === 'string' ? args.text : '新节点');
        changed = Boolean(added);
      } else if (op === 'update_text') {
        if (typeof args.text !== 'string') throw new Error('update_text 需要提供 text');
        changed = updateNodeText(parsed, nodeId, args.text);
      } else if (op === 'delete_node') {
        changed = deleteNode(parsed, nodeId).deleted;
      } else if (op === 'set_meta') {
        changed = setFrontmatterMeta(parsed, {
          layout: args.layout !== undefined ? normalizeLayout(args.layout) : undefined,
          theme: args.theme !== undefined ? normalizeTheme(args.theme) : undefined,
        });
      } else {
        throw new Error(`不支持的导图操作：${op}`);
      }

      if (!changed) {
        return { updated: false, fileId: doc.id, path: doc.path };
      }

      assignDeterministicIds(parsed.root);
      const nextContent = serializeMindMapDocument(parsed);
      await tano.documents.write(doc.id, nextContent, doc.hash);
      const saved = await tano.documents.read(doc.id);
      if (editorDoc?.id === saved.id) {
        editorDoc = saved;
        editorDraftContent = saved.content;
        editorDirty = false;
        editorRevision = nextToken();
        editorStatus = '已保存';
        await renderEditor();
      }
      return {
        updated: true,
        fileId: saved.id,
        path: saved.path,
        nodeCount: countNodes(parsed.root),
      };
    }),
  );

  await tano.assistant.registerContextProvider('mindmap', async (_query, context) => {
    const targetId = editorDoc?.id ?? previewDoc?.id ?? context.activeFileId;
    if (!targetId) {
      return { title: '思维导图', content: '当前没有打开的思维导图或活动文档。' };
    }
    const doc = await tano.documents.read(targetId);
    const root = isMindMapFile(doc.path)
      ? parseMindMapDocument(doc.content, displayTitleFromPath(doc.path)).root
      : parseOutlineToTree(doc.content, displayTitleFromPath(doc.path));
    const outline = formatCompactOutline(root).join('\n');
    return {
      title: `导图结构 · ${displayTitleFromPath(doc.path)}`,
      content: `文件：${doc.path}（共 ${countNodes(root)} 个节点）\n\n${outline}`,
      metadata: { fileId: doc.id, path: doc.path, nodeCount: countNodes(root) },
    };
  });

  // ---- Debounced documents.changed & workspace.changed subscription ----
  const processCoalescedChanges = () => {
    changeTimer = undefined;
    if (disposed) return;
    const ids = new Set(changedDocIds);
    const full = needsFullRefresh;
    changedDocIds.clear();
    needsFullRefresh = false;

    void enqueue(async () => {
      if (disposed) return;

      // Refresh preview view if its document changed
      if (previewDoc && (full || ids.has(previewDoc.id))) {
        try {
          const latest = await tano.documents.read(previewDoc.id);
          if (latest.hash !== previewDoc.hash) {
            previewDoc = latest;
            await renderPreview();
          }
        } catch (cause) {
          if (errorCodeOf(cause) === 'NOT_FOUND') {
            previewDoc = null;
            await renderPreview();
          }
        }
      }

      // Refresh editor view if its .mindmap.md file changed externally (e.g. source mode edit!)
      if (editorDoc && (full || ids.has(editorDoc.id))) {
        try {
          const latest = await tano.documents.read(editorDoc.id);
          if (latest.hash !== editorDoc.hash) {
            if (!editorDirty) {
              editorDoc = latest;
              editorDraftContent = latest.content;
              editorRevision = nextToken();
              editorStatus = '已同步外部修改';
              editorConflictNotice = '';
              await renderEditor();
            } else {
              const merged = mergeMindMapDocuments(editorDoc.content, editorDraftContent, latest.content);
              editorDoc = latest;
              editorDraftContent = merged.content;
              editorRevision = nextToken();
              editorStatus = merged.conflicts.length > 0 ? '检测到外部修改冲突' : '已合并外部修改';
              editorConflictNotice =
                merged.conflicts.length > 0
                  ? `外部编辑与本地未保存更改存在 ${merged.conflicts.length} 处冲突，双方版本均已保留。`
                  : '';
              await renderEditor();
            }
          }
        } catch (cause) {
          if (errorCodeOf(cause) === 'NOT_FOUND') {
            editorDoc = null;
            editorDraftContent = '';
            editorDirty = false;
            editorError = '当前导图文件已被删除或移动。';
            await renderEditor();
          }
        }
      } else if (full || ids.size > 0) {
        await refreshEditorFileList();
      }
    });
  };

  const unsubEvents = tano.events.subscribe(
    (event) => {
      if (disposed) return;
      if (event.type === 'workspace.changed') {
        needsFullRefresh = true;
      } else if (event.type === 'documents.changed') {
        if (event.reset) needsFullRefresh = true;
        else {
          for (const change of event.changes) changedDocIds.add(change.id);
        }
      }
      if (changeTimer !== undefined) clearTimeout(changeTimer);
      changeTimer = setTimeout(processCoalescedChanges, 180);
    },
    { types: ['documents.changed', 'workspace.changed'] },
  );

  tano.lifecycle.onDeactivate(() => {
    disposed = true;
    if (changeTimer !== undefined) {
      clearTimeout(changeTimer);
      changeTimer = undefined;
    }
    unsubEvents();
    unsubPreviewMsg();
    unsubEditorMsg();
    unregBlockTree?.();
    unregEditorTree?.();
    unregPreviewTree?.();
    blockSelectedIds.clear();
  });

  // Initial lightweight setup
  await updatePreviewHeader();
  await updateEditorHeader();
  const lastId = await tano.storage.get('last-mindmap-id').catch(() => null);
  if (typeof lastId === 'string' && lastId) {
    try {
      await openEditorDocument(lastId);
    } catch {
      await refreshEditorFileList().catch(() => {});
    }
  }
}

// Re-export helpers for direct unit testing
export { findNodeWithParent, setAllCollapsed, toggleNodeCollapsed };
