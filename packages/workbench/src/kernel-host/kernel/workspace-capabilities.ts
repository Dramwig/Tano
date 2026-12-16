// SPDX-License-Identifier: Apache-2.0
import type { ModuleContext, StorageDriver } from '@tano.page/kernel';
import { isMarkdown, isWorkspaceInternalPath, type Workspace, type WorkspaceAdapter } from '@tano.page/protocol';

export const workspaceCapabilityNames = ['workspace.files', 'workspace.write'] as const;

interface Source {
  adapter: Pick<WorkspaceAdapter, 'read' | 'write'>;
  workspace(): Workspace | null;
  hasUnsavedChanges(id: string): boolean;
}

export function provideWorkspaceCapabilities(context: ModuleContext, source: Source) {
  const files = (workspace: Workspace) => workspace.files.filter(entry =>
    entry.kind === 'file' && !entry.pendingCreation && isMarkdown(entry.path) && !isWorkspaceInternalPath(entry.path),
  );
  function openWorkspace() {
    const workspace = source.workspace();
    if (!workspace) throw new Error('请先打开工作区');
    return workspace;
  }
  function checkWorkspace(expected: Workspace) {
    context.signal.throwIfAborted();
    const current = source.workspace();
    if (expected.id !== current?.id || expected.path !== current.path) throw new Error('工作区已切换');
  }
  context.provide('workspace.files', {
    list() {
      const workspace = openWorkspace();
      checkWorkspace(workspace);
      return files(workspace).map(({ id, path, modified }) => ({ id, path, modified }));
    },
    async read(id: string) {
      const workspace = openWorkspace();
      const file = files(workspace).find(candidate => candidate.id === id);
      if (!file) throw new Error('文档不存在或不可访问');
      checkWorkspace(workspace);
      const { content, hash } = await source.adapter.read(file.path);
      checkWorkspace(workspace);
      return { content, hash };
    },
  }, { reads: ['list', 'read'], documentation: { description: '列出并读取当前工作区的 Markdown 文档。' } });
  const writeIfMatch: StorageDriver['writeIfMatch'] = async (id, content, baseHash) => {
    const workspace = openWorkspace();
    const file = files(workspace).find(candidate => candidate.id === id);
    if (!file) return { ok: false, reason: 'missing' };
    if (workspace.readOnly || file.readOnly) throw new Error('文档为只读');
    if (typeof content !== 'string' || typeof baseHash !== 'string' || !baseHash) throw new Error('条件写入需要内容与基线 hash');
    checkWorkspace(workspace);
    if (source.hasUnsavedChanges(id)) return { ok: false, reason: 'conflict' };
    const result = await source.adapter.write(file.path, content, baseHash);
    if (result.status === 'saved') return { ok: true, hash: result.snapshot.hash };
    if (result.status === 'missing') return { ok: false, reason: 'missing' };
    return { ok: false, reason: 'conflict', currentHash: result.snapshot.hash };
  };
  context.provide('workspace.write', { writeIfMatch }, {
    writes: ['writeIfMatch'], documentation: { description: '使用基线哈希对当前工作区的 Markdown 文档执行条件写入。' },
  });
}
