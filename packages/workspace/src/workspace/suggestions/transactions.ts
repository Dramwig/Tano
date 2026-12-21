// SPDX-License-Identifier: Apache-2.0
import { isMarkdown, type AssistantPreview, type DocumentSuggestion } from '@tano.page/protocol';
import { mergeMarkdown } from '@tano.page/markdown';
import type { AssistantScope, WorkspaceAssistantBridgeDeps } from '@tano.page/workbench/stores/ports/workspace-assistant-port';
import { loadSuggestions, saveSuggestions, type SuggestionState } from '../workspace-suggestions';
import { locateSuggestion } from './projection';

type Session = Pick<WorkspaceAssistantBridgeDeps, 'serial' | 'writable' | 'workspace' | 'fileRegistry' |
  'adapter' | 'documentIndex' | 'assistantEpoch' | 'activity'>;

export function createSuggestionTransactions(deps: Session) {
  const { serial, writable, workspace, fileRegistry, adapter, documentIndex, assistantEpoch, activity } = deps;
  function requireScope(scope: AssistantScope) {
    if (workspace.value?.id !== scope.id || workspace.value.path !== scope.path ||
        (scope.epoch !== undefined && scope.epoch !== assistantEpoch?.value)) throw new Error('工作区会话已变化');
  }

  function readDocumentSuggestions(scope: AssistantScope, fileId: string) {
    return serial(async () => {
      requireScope(scope);
      return loadSuggestions(adapter, scope.id, fileId);
    });
  }

  function writeDocumentSuggestions(
    scope: AssistantScope,
    state: SuggestionState,
    records: DocumentSuggestion[],
  ) {
    return serial(async () => {
      requireScope(scope);
      writable();
      if (state.file.workspaceId !== scope.id) throw new Error('建议不属于当前工作区');
      const file = fileRegistry.value?.get(state.file.fileId);
      if (!file || file.readOnly) throw new Error('目标文档已移除或只读');
      return saveSuggestions(adapter, state, records);
    });
  }

  function acceptDocumentSuggestion(
    scope: AssistantScope,
    state: SuggestionState,
    id: string,
    accepted?: AssistantPreview,
  ) {
    return serial(async () => {
      requireScope(scope);
      writable();
      if (state.file.workspaceId !== scope.id) throw new Error('建议不属于当前工作区');
      const latest = await loadSuggestions(adapter, scope.id, state.file.fileId);
      const item = latest.file.suggestions.find((item) => item.id === id);
      const expected = state.file.suggestions.find((item) => item.id === id);
      if (!item || JSON.stringify(item) !== JSON.stringify(expected))
        throw new Error('建议已变化，请重新载入后审阅');
      const target = (await adapter.refresh()).files.find(
        (file) => file.id === state.file.fileId && isMarkdown(file.path),
      );
      if (!target || target.readOnly) throw new Error('目标文档已移除或只读');
      const disk = await adapter.read(target.path);
      if (item.status === 'applying') {
        if (disk.content !== item.application?.after)
          throw new Error('上次写入结果待核对，未重复应用；请比较正式正文与修改前后内容');
        const completed = {
          ...item,
          status: 'accepted' as const,
          revision: item.revision + 1,
          application: { ...item.application, resultHash: disk.hash },
        };
        const saved = await saveSuggestions(
          adapter,
          latest,
          latest.file.suggestions.map((row) => (row.id === id ? completed : row)),
        );
        return { status: 'saved' as const, state: saved };
      }
      if (item.status !== 'pending') return { status: 'saved' as const, state: latest };
      const doc = documentIndex.byId.value.get(state.file.fileId);
      if (doc?.conflict || doc?.missing) throw new Error('请先处理文档冲突或缺失');
      const merged = doc
        ? mergeMarkdown(doc.base.content, doc.content, disk.content)
        : { clean: true, content: disk.content };
      if (!merged.clean) throw new Error('外部修改与当前草稿冲突，原文和建议均已保留');
      const location = locateSuggestion(item, merged.content);
      if (!location) throw new Error('建议的原文已变化或无法唯一定位，请核对后重新提出建议');
      const preview: AssistantPreview = {
        path: target.path, diskHash: disk.hash, before: merged.content,
        after: merged.content.slice(0, location.from) + item.text + merged.content.slice(location.to),
      };
      if (!accepted || accepted.before !== preview.before || accepted.after !== preview.after ||
          accepted.path !== preview.path || accepted.diskHash !== preview.diskHash)
        return { status: 'preview' as const, preview, state: latest };
      const draftBefore = doc?.content;
      const intent: DocumentSuggestion = {
        ...item,
        status: 'applying',
        revision: item.revision + 1,
        application: {
          operationId: crypto.randomUUID(),
          before: accepted.before,
          after: accepted.after,
          diskHash: accepted.diskHash!,
        },
      };
      const prepared = await saveSuggestions(
        adapter,
        latest,
        latest.file.suggestions.map((row) => (row.id === id ? intent : row)),
      );
      // A durable intent precedes the Markdown write. Exceptions leave it for explicit recovery.
      requireScope(scope);
      writable();
      const refreshed = await adapter.refresh();
      const current = refreshed.files.find(file => file.id === state.file.fileId);
      if (refreshed.id !== scope.id || refreshed.path !== scope.path || refreshed.readOnly ||
          !current || current.readOnly || current.path !== target.path || doc?.conflict || doc?.missing ||
          doc?.content !== draftBefore) {
        return revert();
      }
      requireScope(scope);
      if (doc) doc.saving = true;
      let result;
      try {
        const written = await adapter.write(target.path, preview.after, disk.hash);
        if (written.status !== 'saved') return revert();
        result = written.snapshot;
        if (doc) {
          const duringSave = doc.content;
          const remaining = mergeMarkdown(draftBefore!, duringSave, result.content);
          doc.base = result;
          doc.error = undefined;
          if (remaining.clean) doc.content = remaining.content;
          else {
            const copyPath = target.path.replace(/\.(md|markdown)$/i,
              `.conflict-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.md`);
            doc.conflict = { copyPath, disk: result };
            await adapter.create(copyPath, duringSave);
            activity('保存期间的新输入已保留为冲突副本', copyPath, 'conflict');
          }
        }
        activity('修订建议已采纳', target.path, 'save', { before: preview.before, after: result.content });
      } finally { if (doc) doc.saving = false; }
      async function revert() {
        const reset = { ...item!, revision: intent.revision + 1 };
        const saved = await saveSuggestions(adapter, prepared,
          prepared.file.suggestions.map(row => row.id === id ? reset : row));
        return { status: 'preview' as const, preview: undefined, state: saved };
      }
      const completed = {
        ...intent,
        status: 'accepted' as const,
        revision: intent.revision + 1,
        application: { ...intent.application!, resultHash: result.hash },
      };
      const saved = await saveSuggestions(
        adapter,
        prepared,
        prepared.file.suggestions.map((row) => (row.id === id ? completed : row)),
      );
      return { status: 'saved' as const, state: saved };
    });
  }

  return { readDocumentSuggestions, writeDocumentSuggestions, acceptDocumentSuggestion };
}
