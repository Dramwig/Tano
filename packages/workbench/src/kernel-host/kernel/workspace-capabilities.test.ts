// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION, type StorageDriver } from '@tano.page/kernel';
import type { Workspace, WorkspaceAdapter } from '@tano.page/protocol';
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import { createTanoWorkbenchModule } from '../tano-workbench-module';

it('routes workspace conditional writes through the adapter and preserves open drafts on conflict', async () => {
  const workspace: Workspace = {
    id: 'workspace', name: 'demo', path: 'demo',
    files: [{ id: 'note', path: 'note.md', name: 'note', modified: 1, size: 6, kind: 'file' }],
  };
  const snapshot = { content: 'actual', hash: 'actual-hash', modified: 1 };
  const adapter = {
    read: vi.fn<WorkspaceAdapter['read']>().mockResolvedValue(snapshot),
    write: vi.fn<WorkspaceAdapter['write']>().mockResolvedValue({ status: 'conflict', snapshot }),
  };
  let dirty = false;
  const kernel = createKernel();
  kernel.attachRoot(document.createElement('div'));
  await kernel.load(createTanoWorkbenchModule({
    view: { render: () => null }, pinia: createPinia(), startTitleEffect: () => () => {},
    workspaceSource: { adapter, workspace: () => workspace, hasUnsavedChanges: () => dirty },
  }));
  await kernel.load({
    manifest: { id: 'reader', version: '1', origin: 'factory', domain: 'trusted', abi: KERNEL_ABI_VERSION,
      requires: [{ name: 'workspace.files' }, { name: 'workspace.write' }] },
    async activate(ctx) {
      const files = ctx.capability<Pick<StorageDriver, 'read'>>('workspace.files');
      const writes = ctx.capability<Pick<StorageDriver, 'writeIfMatch'>>('workspace.write');
      await expect(files.read('note')).resolves.toEqual({ content: 'actual', hash: 'actual-hash' });
      await expect(writes.writeIfMatch('note', 'candidate', 'old-hash')).resolves.toEqual({
        ok: false, reason: 'conflict', currentHash: 'actual-hash',
      });
      expect(adapter.write).toHaveBeenCalledExactlyOnceWith('note.md', 'candidate', 'old-hash');
      dirty = true;
      await expect(writes.writeIfMatch('note', 'candidate', snapshot.hash)).resolves.toEqual({ ok: false, reason: 'conflict' });
      expect(adapter.write).toHaveBeenCalledOnce();
    },
  });
  await kernel.unload('tano.workbench');
});
