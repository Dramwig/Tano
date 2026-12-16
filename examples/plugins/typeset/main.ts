// SPDX-License-Identifier: Apache-2.0
import type {
  PluginDocumentEntry,
  PluginEditorDecoration,
  PluginErrorCode,
  PluginJson,
  TanoPluginApi,
} from '@tano.page/workbench/plugin-sdk';
import {
  emptyBatchState,
  type BatchFilePreviewItem,
  type BatchOutcomeItem,
  type BatchPreviewState,
} from './batch-types';
import {
  buildLineDiffPreview,
  extractFolderPrefixes,
  formatMarkdown,
  formatRuleBreakdownText,
  matchesIgnoredPrefix,
  normalizeSettings,
  RULE_LABEL_BY_ID,
  settingsToFormatOptions,
  summarizeRuleCounts,
  type EditorInputRuleDescriptor,
  type RulesOverride,
  type TypesetEdit,
  type TypesetFormatOptions,
  type TypesetFormatResult,
  type TypesetSettings,
} from './model';

const ALL_WORKSPACE_PREFIX_ID = '__ALL__';
const MAX_EDIT_OPS = 100;
const MAX_DECORATIONS = 200;
const MAX_FOLDER_PICK_ITEMS = 199;
const MAX_PREVIEW_HUNKS = 18;
const STATUS_BAR_ID = 'typeset-lint';

function getErrorCode(error: unknown): PluginErrorCode | string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return undefined;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeWriteError(error: unknown): { kind: 'conflict' | 'readOnly' | 'error'; message: string } {
  const code = getErrorCode(error);
  if (code === 'CONFLICT' || code === 'STALE_BASELINE') {
    return { kind: 'conflict', message: '文档已被外部修改或存在冲突，已保留双方版本并停止写入。' };
  }
  if (code === 'READ_ONLY') {
    return { kind: 'readOnly', message: '文档为只读，未修改。' };
  }
  if (code === 'PERMISSION_DENIED') {
    return { kind: 'error', message: '当前没有写入权限或路径不在授权范围内。' };
  }
  if (code === 'NOT_FOUND') {
    return { kind: 'error', message: '文档不存在或已被移除。' };
  }
  return { kind: 'error', message: getErrorMessage(error) || '写入失败。' };
}

function parseRulesArg(raw: unknown): RulesOverride | undefined {
  if (!raw) return undefined;
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string');
  }
  if (typeof raw === 'object') {
    const out: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof val === 'boolean') out[key] = val;
    }
    return out as RulesOverride;
  }
  return undefined;
}

function parseRangeArg(raw: unknown): { from: number; to: number } | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.from === 'number' && typeof obj.to === 'number' && Number.isFinite(obj.from) && Number.isFinite(obj.to)) {
    return { from: obj.from, to: obj.to };
  }
  return undefined;
}

function parseInputRulesPayload(raw: unknown): EditorInputRuleDescriptor[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { rules?: unknown }).rules)
      ? (raw as { rules: unknown[] }).rules
      : [];
  const parsed: EditorInputRuleDescriptor[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.input !== 'string' || typeof rec.output !== 'string') continue;
    parsed.push({
      ...(typeof rec.id === 'string' ? { id: rec.id } : {}),
      input: rec.input,
      output: rec.output,
      ...(typeof rec.scope === 'string' ? { scope: rec.scope } : {}),
      ...(typeof rec.enabled === 'boolean' ? { enabled: rec.enabled } : {}),
    });
  }
  return parsed;
}

function formatEditSnippet(content: string, edit: TypesetEdit): string {
  const before = content.slice(edit.from, edit.to).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  const after = edit.insert.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  if (!before) return `插入「${after || '空'}」`;
  if (!after) return `删除「${before}」`;
  return `「${before}」→「${after}」`;
}

export default async function activate(tano: TanoPluginApi) {
  let settings: TypesetSettings = normalizeSettings(undefined);
  let batchState: BatchPreviewState = emptyBatchState();
  let lintEnabled = false;
  let lintFileId: string | null = null;
  let lintRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  async function reloadSettings(): Promise<TypesetSettings> {
    try {
      const all = await tano.settings.get<Record<string, unknown>>();
      settings = normalizeSettings(all);
    } catch {
      try {
        const ctx = await tano.context();
        settings = normalizeSettings(ctx.settings);
      } catch {
        settings = normalizeSettings(undefined);
      }
    }
    return settings;
  }

  await reloadSettings();

  /** Optional read of `editor.input-rules` via cross-domain capability bridge; ignored when absent. */
  async function loadOptionalEditorInputRules(): Promise<EditorInputRuleDescriptor[]> {
    try {
      const available = await tano.services.available('editor', 'input-rules');
      if (!available) return [];
      const response = await tano.services.call('editor', 'input-rules', {});
      return parseInputRulesPayload(response);
    } catch {
      return [];
    }
  }

  async function buildOptions(extra?: Partial<TypesetFormatOptions>): Promise<TypesetFormatOptions> {
    const inputRules = extra?.inputRules ?? (await loadOptionalEditorInputRules());
    return settingsToFormatOptions(settings, { ...extra, inputRules });
  }

  async function writeFormattedDocument(
    fileId: string,
    baseHash: string,
    result: TypesetFormatResult,
  ): Promise<{ applied: boolean; mode: 'edit' | 'write' | 'noop' }> {
    if (result.edits.length === 0) return { applied: false, mode: 'noop' };
    if (result.edits.length <= MAX_EDIT_OPS) {
      await tano.documents.edit(
        fileId,
        result.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
        baseHash,
      );
      return { applied: true, mode: 'edit' };
    }
    await tano.documents.write(fileId, result.text, baseHash);
    return { applied: true, mode: 'write' };
  }

  // ---- Batch Preview View Synchronization ----

  async function publishBatchState(next: BatchPreviewState): Promise<void> {
    batchState = next;
    if (disposed) return;
    const selectedCount = next.pending.filter((item) => item.selected).length;
    const statusText =
      next.phase === 'scanning'
        ? '扫描中…'
        : next.phase === 'applying'
          ? '整理中…'
          : next.phase === 'preview'
            ? `待整理 ${selectedCount}/${next.pending.length} 篇`
            : next.phase === 'done'
              ? `已完成 ${next.applied.length} 篇`
              : '';
    await tano.views.setHeader('batch-preview', {
      title: next.folderPrefix ? `排版预览 · ${next.folderLabel}` : '排版批量预览',
      ...(statusText ? { status: statusText } : {}),
      actions: [
        {
          id: 'pick-folder',
          label: '选择文件夹',
          icon: 'open',
          disabled: next.phase === 'scanning' || next.phase === 'applying',
        },
        {
          id: 'rescan',
          label: '重新扫描',
          icon: 'fit',
          disabled: next.phase === 'idle' || next.phase === 'scanning' || next.phase === 'applying',
        },
      ],
    });
    await tano.views.renderCustom('batch-preview', next as unknown as PluginJson);
  }

  async function listAllDocuments(pathPrefix?: string): Promise<PluginDocumentEntry[]> {
    const items: PluginDocumentEntry[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const res = await tano.documents.query({
        ...(pathPrefix ? { pathPrefix } : {}),
        sort: 'path',
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      items.push(...res.items);
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    return items;
  }

  async function scanFolderPrefix(folderPrefix: string, folderLabel: string): Promise<void> {
    await publishBatchState({
      ...emptyBatchState(),
      phase: 'scanning',
      folderPrefix,
      folderLabel,
    });
    try {
      const entries = await listAllDocuments(folderPrefix || undefined);
      const opts = await buildOptions();
      const pending: BatchFilePreviewItem[] = [];
      const readOnly: BatchOutcomeItem[] = [];
      const skipped: BatchOutcomeItem[] = [];
      let unchangedCount = 0;

      for (const entry of entries) {
        const ignoredMatch = matchesIgnoredPrefix(entry.path, settings.ignoredFolderPrefixes);
        if (ignoredMatch) {
          skipped.push({
            fileId: entry.id,
            path: entry.path,
            reason: `匹配忽略前缀「${ignoredMatch}」`,
          });
          continue;
        }
        if (entry.readOnly) {
          readOnly.push({
            fileId: entry.id,
            path: entry.path,
            reason: '只读文档',
          });
          continue;
        }
        try {
          const doc = await tano.documents.read(entry.id);
          const result = formatMarkdown(doc.content, opts);
          if (result.edits.length === 0) {
            unchangedCount++;
            continue;
          }
          const hunks = buildLineDiffPreview(doc.content, result.text, MAX_PREVIEW_HUNKS + 1);
          pending.push({
            fileId: doc.id,
            path: doc.path,
            baseHash: doc.hash,
            changeCount: result.changes.length,
            ruleCounts: summarizeRuleCounts(result.ruleCounts),
            hunks: hunks.slice(0, MAX_PREVIEW_HUNKS),
            truncatedHunks: hunks.length > MAX_PREVIEW_HUNKS,
            selected: true,
          });
        } catch (error) {
          skipped.push({
            fileId: entry.id,
            path: entry.path,
            reason: getErrorMessage(error),
          });
        }
      }

      await publishBatchState({
        phase: 'preview',
        folderPrefix,
        folderLabel,
        scannedCount: entries.length,
        unchangedCount,
        pending,
        readOnly,
        skipped,
        applied: [],
        conflicts: [],
        error: '',
      });
    } catch (error) {
      await publishBatchState({
        ...batchState,
        phase: 'preview',
        error: getErrorMessage(error),
      });
    }
  }

  async function applySelectedBatchFiles(): Promise<void> {
    if (batchState.phase !== 'preview') return;
    const targets = batchState.pending.filter((item) => item.selected);
    if (!targets.length) {
      await tano.ui.toast('请至少选择一篇需要整理的文档。', 'info');
      return;
    }

    const totalChanges = targets.reduce((sum, item) => sum + item.changeCount, 0);
    const confirmed = await tano.ui.confirm({
      title: '确认批量整理文件夹',
      message: `将按基线逐篇整理 ${targets.length} 篇文档（预计 ${totalChanges} 处修改）。遇到冲突或外部修改时自动跳过，不会覆盖或重试。`,
      confirmLabel: '开始整理',
      cancelLabel: '取消',
    });
    if (!confirmed) return;

    await publishBatchState({ ...batchState, phase: 'applying', error: '' });

    const opts = await buildOptions();
    const applied: BatchOutcomeItem[] = [];
    const conflicts: BatchOutcomeItem[] = [...batchState.conflicts];
    const readOnly: BatchOutcomeItem[] = [...batchState.readOnly];
    const skipped: BatchOutcomeItem[] = [...batchState.skipped];

    for (const item of batchState.pending) {
      if (!item.selected) {
        skipped.push({
          fileId: item.fileId,
          path: item.path,
          reason: '未勾选',
        });
        continue;
      }

      try {
        // Re-read immediately before editing so baseline stays fresh (even past 32-read cache)
        // and detect any external edit that happened since preview.
        const fresh = await tano.documents.read(item.fileId);
        if (fresh.hash !== item.baseHash) {
          conflicts.push({
            fileId: item.fileId,
            path: item.path,
            reason: '预览后文档已被外部修改，已跳过写入以防覆盖',
          });
          continue;
        }
        const result = formatMarkdown(fresh.content, opts);
        if (result.edits.length === 0) {
          skipped.push({
            fileId: item.fileId,
            path: item.path,
            reason: '无需修改',
          });
          continue;
        }
        await writeFormattedDocument(item.fileId, fresh.hash, result);
        applied.push({
          fileId: item.fileId,
          path: item.path,
          changeCount: result.changes.length,
          reason: `已整理 ${result.changes.length} 处`,
        });
      } catch (error) {
        const classified = describeWriteError(error);
        if (classified.kind === 'conflict') {
          conflicts.push({ fileId: item.fileId, path: item.path, reason: classified.message });
        } else if (classified.kind === 'readOnly') {
          readOnly.push({ fileId: item.fileId, path: item.path, reason: classified.message });
        } else {
          skipped.push({ fileId: item.fileId, path: item.path, reason: classified.message });
        }
      }
    }

    await publishBatchState({
      ...batchState,
      phase: 'done',
      pending: [],
      applied,
      conflicts,
      readOnly,
      skipped,
      error: '',
    });

    const summaryTone = conflicts.length > 0 ? 'warning' : 'success';
    await tano.ui.toast(
      `批量整理完成：成功 ${applied.length} 篇${conflicts.length ? `，冲突 ${conflicts.length} 篇` : ''}${readOnly.length ? `，只读 ${readOnly.length} 篇` : ''}。`,
      summaryTone,
    );
  }

  async function promptPickAndScanFolder(): Promise<void> {
    const allDocs = await listAllDocuments();
    const prefixes = extractFolderPrefixes(allDocs.map((doc) => doc.path)).slice(0, MAX_FOLDER_PICK_ITEMS);
    const items = [
      {
        id: ALL_WORKSPACE_PREFIX_ID,
        label: '整个工作区',
        description: `共 ${allDocs.length} 篇 Markdown 文档`,
      },
      ...prefixes.map((prefix) => {
        const count = allDocs.filter((doc) => doc.path.replace(/\\/g, '/').startsWith(prefix)).length;
        return {
          id: prefix,
          label: prefix,
          description: `${count} 篇文档`,
        };
      }),
    ];
    const picked = await tano.ui.pick({
      title: '选择要整理排版的文件夹',
      placeholder: '输入文件夹路径筛选…',
      items,
    });
    if (!picked) return;
    const folderPrefix = picked === ALL_WORKSPACE_PREFIX_ID ? '' : picked;
    const folderLabel = picked === ALL_WORKSPACE_PREFIX_ID ? '整个工作区' : picked;
    await tano.views.open('batch-preview');
    await scanFolderPrefix(folderPrefix, folderLabel);
  }

  // ---- Second Milestone: Check Mode (Decorations + Fix Here) ----

  async function refreshLintDecorations(): Promise<void> {
    if (disposed || !lintEnabled) return;
    try {
      const active = await tano.editor.active();
      if (!active) {
        if (lintFileId) {
          await tano.editor.clearDecorations(lintFileId);
          lintFileId = null;
        }
        await tano.ui.setStatusBar({
          id: STATUS_BAR_ID,
          text: '排版检查：未打开文档',
          tooltip: '点击整理当前文档',
          align: 'right',
          command: 'format-document',
        });
        return;
      }

      if (lintFileId && lintFileId !== active.fileId) {
        await tano.editor.clearDecorations(lintFileId);
      }
      lintFileId = active.fileId;

      const doc = await tano.documents.read(active.fileId);
      const opts = await buildOptions();
      const result = formatMarkdown(doc.content, opts);

      const decorations: PluginEditorDecoration[] = result.edits.slice(0, MAX_DECORATIONS).map((edit, idx) => {
        const from = edit.from;
        const to = edit.to > edit.from ? edit.to : Math.min(doc.content.length, edit.from + 1);
        const label = RULE_LABEL_BY_ID[edit.rule] ?? edit.rule;
        return {
          id: `typeset-${idx}-${edit.rule}`,
          from: Math.min(from, to),
          to: Math.max(from, to),
          tone: 'warning',
          badge: label,
          tooltip: `${label}：${formatEditSnippet(doc.content, edit)}（点击修复）`,
          command: 'fix-issue',
        };
      });

      await tano.editor.setDecorations(active.fileId, decorations);
      await tano.ui.setStatusBar({
        id: STATUS_BAR_ID,
        text:
          result.edits.length > 0
            ? `排版检查：${result.edits.length} 处`
            : '排版检查：已整齐',
        tooltip:
          result.edits.length > 0
            ? '点击整理当前文档（Ctrl+Z 可一步撤销）'
            : '当前文档符合排版规范',
        align: 'right',
        tone: result.edits.length > 0 ? 'warning' : 'default',
        command: 'format-document',
      });
    } catch {
      // Never throw unhandled errors during passive lint refresh.
    }
  }

  function scheduleLintRefresh(): void {
    if (!lintEnabled || disposed) return;
    if (lintRefreshTimer !== undefined) clearTimeout(lintRefreshTimer);
    lintRefreshTimer = setTimeout(() => {
      lintRefreshTimer = undefined;
      void refreshLintDecorations();
    }, 300);
  }

  // ---- Register Commands ----

  await tano.commands.register('format-document', async (ctx) => {
    const active = await tano.editor.active().catch(() => null);
    const fileId = ctx?.fileId ?? active?.fileId;
    if (!fileId) {
      await tano.ui.toast('请先打开或选择一篇 Markdown 文档。', 'info');
      return;
    }
    const doc = await tano.documents.read(fileId);
    const opts = await buildOptions();
    const result = formatMarkdown(doc.content, opts);
    if (result.edits.length === 0) {
      await tano.ui.toast('当前文档排版已整齐，无需修改。', 'info');
      return;
    }

    const breakdown = formatRuleBreakdownText(result.ruleCounts);
    const writeModeNote =
      result.edits.length > MAX_EDIT_OPS
        ? '\n\n修改超过 100 处，确认后将携带当前版本基线整篇写入。'
        : '';
    const confirmed = await tano.ui.confirm({
      title: `整理当前文档（共 ${result.changes.length} 处修改）`,
      message: `${doc.path}\n\n${breakdown}${writeModeNote}`,
      confirmLabel: '应用整理',
      cancelLabel: '取消',
    });
    if (!confirmed) return;

    try {
      await writeFormattedDocument(fileId, doc.hash, result);
      await tano.ui.toast(`已完成排版整理（共 ${result.changes.length} 处修改，支持撤销）。`, 'success');
      if (lintEnabled) void refreshLintDecorations();
    } catch (error) {
      const classified = describeWriteError(error);
      await tano.ui.toast(classified.message, classified.kind === 'conflict' ? 'warning' : 'error');
    }
  });

  await tano.commands.register('format-selection', async () => {
    const active = await tano.editor.active();
    if (!active) {
      await tano.ui.toast('请先打开一篇文档并选中要整理的文本。', 'info');
      return;
    }
    if (active.readOnly) {
      await tano.ui.toast('当前文档为只读，无法整理选区。', 'warning');
      return;
    }
    if (active.selection.empty || !active.selectedText) {
      await tano.ui.toast('请先选中需要整理的文本。', 'info');
      return;
    }
    const opts = await buildOptions({ selectionMode: true });
    const result = formatMarkdown(active.selectedText, opts);
    if (result.text === active.selectedText) {
      await tano.ui.toast('选中内容已整齐，无需修改。', 'info');
      return;
    }
    try {
      await tano.editor.replaceSelection(result.text);
      await tano.ui.toast(`已整理选区（共 ${result.changes.length} 处修改）。`, 'success');
      if (lintEnabled) scheduleLintRefresh();
    } catch (error) {
      const classified = describeWriteError(error);
      await tano.ui.toast(classified.message, 'error');
    }
  });

  await tano.commands.register('format-folder', async () => {
    await promptPickAndScanFolder();
  });

  await tano.commands.register('toggle-lint', async () => {
    lintEnabled = !lintEnabled;
    if (!lintEnabled) {
      if (lintRefreshTimer !== undefined) {
        clearTimeout(lintRefreshTimer);
        lintRefreshTimer = undefined;
      }
      lintFileId = null;
      await tano.editor.clearDecorations();
      await tano.ui.removeStatusBar(STATUS_BAR_ID);
      await tano.ui.toast('已关闭排版检查模式。', 'info');
      return;
    }
    await tano.ui.toast('已开启排版检查模式（仅标注提示，不自动改写）。', 'info');
    await refreshLintDecorations();
  });

  await tano.commands.register('fix-issue', async (ctx) => {
    const active = await tano.editor.active().catch(() => null);
    const fileId = ctx?.fileId ?? active?.fileId;
    if (!fileId) {
      await tano.ui.toast('请先打开一篇文档。', 'info');
      return;
    }
    const doc = await tano.documents.read(fileId);
    const opts = await buildOptions();
    const result = formatMarkdown(doc.content, opts);
    if (result.edits.length === 0) {
      await tano.ui.toast('当前文档没有可修复的排版问题。', 'info');
      if (lintEnabled) await refreshLintDecorations();
      return;
    }

    // Prefer the issue overlapping or closest to the active selection cursor.
    let targetEdit = result.edits[0];
    if (active && active.fileId === fileId) {
      const cursor = active.selection.from;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const edit of result.edits) {
        const dist = cursor >= edit.from && cursor <= edit.to ? 0 : Math.min(Math.abs(cursor - edit.from), Math.abs(cursor - edit.to));
        if (dist < bestDist) {
          bestDist = dist;
          targetEdit = edit;
        }
      }
    }

    try {
      await tano.documents.edit(
        fileId,
        [{ from: targetEdit.from, to: targetEdit.to, insert: targetEdit.insert }],
        doc.hash,
      );
      await tano.ui.toast(`已修复 1 处「${RULE_LABEL_BY_ID[targetEdit.rule]}」。`, 'success');
      if (lintEnabled) await refreshLintDecorations();
    } catch (error) {
      const classified = describeWriteError(error);
      await tano.ui.toast(classified.message, classified.kind === 'conflict' ? 'warning' : 'error');
    }
  });

  // ---- Register Pure Service: `typeset.format` ----

  await tano.services.register('format', async (payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('typeset.format 参数必须为包含 text 字段的对象');
    }
    const input = payload as Record<string, unknown>;
    if (typeof input.text !== 'string') {
      throw new Error('typeset.format 缺少必填字符串字段 text');
    }
    const rules = parseRulesArg(input.rules);
    const range = parseRangeArg(input.range);
    const opts = await buildOptions({ rules, range });
    const result = formatMarkdown(input.text, opts);
    return {
      text: result.text,
      changes: result.changes.map((c) => ({ from: c.from, to: c.to, rule: c.rule })),
    };
  });

  // ---- Register Assistant Tools ----

  await tano.assistant.registerTool('format_text', async (args) => {
    if (typeof args.text !== 'string') {
      throw new Error('缺少必填文本参数 text');
    }
    const rules = parseRulesArg(args.rules);
    const range = parseRangeArg(args.range);
    const opts = await buildOptions({ rules, range });
    const result = formatMarkdown(args.text, opts);
    return {
      text: result.text,
      changeCount: result.changes.length,
      changes: result.changes.map((c) => ({ from: c.from, to: c.to, rule: c.rule })),
      ruleCounts: summarizeRuleCounts(result.ruleCounts),
    };
  });

  await tano.assistant.registerTool('format_document', async (args, context): Promise<PluginJson> => {
    const active = await tano.editor.active().catch(() => null);
    const fileId =
      typeof args.fileId === 'string' && args.fileId.trim()
        ? args.fileId.trim()
        : context.activeFileId ?? active?.fileId;
    if (!fileId) {
      throw new Error('未指定目标文档且当前没有打开的 Markdown 文档');
    }
    const doc = await tano.documents.read(fileId);
    const rules = parseRulesArg(args.rules);
    const opts = await buildOptions({ rules });
    const result = formatMarkdown(doc.content, opts);
    if (result.edits.length === 0) {
      return {
        fileId: doc.id,
        path: doc.path,
        applied: false,
        writeMode: 'noop',
        changeCount: 0,
        ruleCounts: {},
        message: '文档排版已整齐，无需修改。',
      };
    }
    const writeOutcome = await writeFormattedDocument(doc.id, doc.hash, result);
    if (lintEnabled) scheduleLintRefresh();
    return {
      fileId: doc.id,
      path: doc.path,
      applied: writeOutcome.applied,
      writeMode: writeOutcome.mode,
      changeCount: result.changes.length,
      ruleCounts: summarizeRuleCounts(result.ruleCounts),
      message: `已完成整理（共 ${result.changes.length} 处修改）`,
    };
  });

  // ---- View Messages & AUTP Semantic Tree ----

  const unsubMessages = tano.views.onMessage('batch-preview', async (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    const msg = message as Record<string, unknown>;
    if (msg.type === 'header-action') {
      if (msg.action === 'pick-folder') await promptPickAndScanFolder();
      else if (msg.action === 'rescan' && batchState.phase !== 'idle') {
        await scanFolderPrefix(batchState.folderPrefix, batchState.folderLabel);
      }
      return;
    }
    if (msg.type === 'pick-folder') {
      await promptPickAndScanFolder();
      return;
    }
    if (msg.type === 'rescan' && batchState.phase !== 'idle') {
      await scanFolderPrefix(batchState.folderPrefix, batchState.folderLabel);
      return;
    }
    if (msg.type === 'toggle-file' && typeof msg.fileId === 'string' && typeof msg.selected === 'boolean') {
      await publishBatchState({
        ...batchState,
        pending: batchState.pending.map((item) =>
          item.fileId === msg.fileId ? { ...item, selected: msg.selected as boolean } : item,
        ),
      });
      return;
    }
    if (msg.type === 'toggle-all' && typeof msg.selected === 'boolean') {
      await publishBatchState({
        ...batchState,
        pending: batchState.pending.map((item) => ({ ...item, selected: msg.selected as boolean })),
      });
      return;
    }
    if (msg.type === 'apply-selected') {
      await applySelectedBatchFiles();
      return;
    }
    if (msg.type === 'open-file' && typeof msg.fileId === 'string') {
      await tano.documents.open(msg.fileId);
    }
  });

  const unsubUiTree = tano.views.registerUiTreeProvider?.('batch-preview', {
    provideChildren() {
      const selectedCount = batchState.pending.filter((item) => item.selected).length;
      return [
        {
          id: 'summary',
          kind: 'section',
          label: `排版批量预览：${batchState.folderLabel}`,
          state: {
            phase: batchState.phase,
            scannedCount: batchState.scannedCount,
            pendingCount: batchState.pending.length,
            selectedCount,
            appliedCount: batchState.applied.length,
            conflictCount: batchState.conflicts.length,
            readOnlyCount: batchState.readOnly.length,
            skippedCount: batchState.skipped.length,
          },
          actions: [
            { name: 'pick_folder', description: '选择文件夹', risk: 'read' as const },
            ...(batchState.phase !== 'idle'
              ? [{ name: 'rescan', description: '重新扫描', risk: 'read' as const }]
              : []),
            ...(batchState.phase === 'preview' && selectedCount > 0
              ? [{ name: 'apply_selected', description: `确认整理所选 ${selectedCount} 篇文档`, risk: 'confirm' as const }]
              : []),
          ],
          children: batchState.pending.slice(0, 30).map((item) => ({
            id: `file:${item.fileId}`,
            kind: 'list_item',
            label: `${item.path}（${item.changeCount} 处修改）`,
            state: { selected: item.selected, changeCount: item.changeCount },
            actions: [
              { name: 'toggle_select', description: item.selected ? '取消勾选' : '勾选此文档', risk: 'reversible' as const },
              { name: 'open_file', description: '打开文档', risk: 'read' as const },
            ],
          })),
        },
      ];
    },
    async executeAction(nodeId, action) {
      if (nodeId === 'summary') {
        if (action === 'pick_folder') {
          await promptPickAndScanFolder();
          return { message: '已打开文件夹选择器' };
        }
        if (action === 'rescan') {
          await scanFolderPrefix(batchState.folderPrefix, batchState.folderLabel);
          return { message: '已重新扫描文件夹' };
        }
        if (action === 'apply_selected') {
          await applySelectedBatchFiles();
          return { message: '已完成所选文档批量整理' };
        }
      }
      if (nodeId.startsWith('file:')) {
        const fileId = nodeId.slice('file:'.length);
        const item = batchState.pending.find((entry) => entry.fileId === fileId);
        if (!item) return;
        if (action === 'toggle_select') {
          await publishBatchState({
            ...batchState,
            pending: batchState.pending.map((entry) =>
              entry.fileId === fileId ? { ...entry, selected: !entry.selected } : entry,
            ),
          });
          return { message: !item.selected ? '已勾选文档' : '已取消勾选文档' };
        }
        if (action === 'open_file') {
          await tano.documents.open(fileId);
          return { message: `已打开 ${item.path}` };
        }
      }
    },
  });

  // ---- Subscriptions & Graceful Teardown ----

  const unsubSettings = tano.settings.onDidChange(async () => {
    await reloadSettings();
    if (lintEnabled) scheduleLintRefresh();
  });

  // Passive read-only refresh for check-mode decorations (NEVER writes on documents.changed!)
  const unsubEvents = tano.events.subscribe(
    () => {
      if (lintEnabled) scheduleLintRefresh();
    },
    { types: ['documents.changed', 'workspace.changed'] },
  );

  tano.lifecycle.onDeactivate(async () => {
    disposed = true;
    if (lintRefreshTimer !== undefined) {
      clearTimeout(lintRefreshTimer);
      lintRefreshTimer = undefined;
    }
    unsubMessages();
    unsubSettings();
    unsubEvents();
    unsubUiTree?.();
    await tano.editor.clearDecorations().catch(() => {});
    await tano.ui.removeStatusBar(STATUS_BAR_ID).catch(() => {});
  });

  await publishBatchState(batchState);
}
