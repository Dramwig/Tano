// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '@tano.page/protocol';

const invokeMock = vi.fn();
vi.mock('../distro/native', () => ({
  workspaceInvoke: (...args: unknown[]) => invokeMock(...args),
}));
vi.mock('@tano.page/workbench/platform/native-bridge', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    nativeListen: vi.fn(async () => () => {}),
    nativeOpenDialog: vi.fn(async () => null),
  };
});

import {
  PERSONAL_SPACE_ID,
  UnifiedSpaceAdapter,
  resolveUnifiedMountPath,
} from './unified-space-adapter';
import { MOUNTED_ROOTS_STORAGE_KEY } from './mounted-roots';

describe('UnifiedSpaceAdapter', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    localStorage.removeItem(MOUNTED_ROOTS_STORAGE_KEY);
  });

  afterEach(() => {
    localStorage.removeItem(MOUNTED_ROOTS_STORAGE_KEY);
  });

  it('mounts all bound local folders into one unified workspace and routes IO by mount prefix', async () => {
    const wsA: Workspace = {
      id: 'ws-a',
      name: 'Preview',
      path: '/docs/preview',
      files: [
        { id: 'a1b2c3', path: '00-note.md', name: '00-note.md', kind: 'file', size: 10, modified: 1 },
      ],
    };
    const wsB: Workspace = {
      id: 'ws-b',
      name: 'codex-learn',
      path: '/docs/codex-learn',
      files: [
        { id: 'd4e5f6', path: 'README.md', name: 'README.md', kind: 'file', size: 20, modified: 2 },
      ],
    };

    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'recent_workspaces') {
        return [
          { id: 'ws-a', name: 'Preview', path: '/docs/preview', openedAt: 200 },
          { id: 'ws-b', name: 'codex-learn', path: '/docs/codex-learn', openedAt: 100 },
        ];
      }
      if (cmd === 'mount_workspace') {
        return args?.path === '/docs/preview' ? wsA : wsB;
      }
      if (cmd === 'read_document') {
        return { content: `read:${args?.workspaceId}:${args?.path}`, hash: 'h1', modified: 1 };
      }
      if (cmd === 'write_document') {
        return { status: 'written', hash: 'h2', modified: 2 };
      }
      if (cmd === 'search_documents') {
        return args?.workspaceId === 'ws-a'
          ? [{ id: 'a1b2c3', path: '00-note.md', name: '00-note.md', snippet: 'hit a' }]
          : [{ id: 'd4e5f6', path: 'README.md', name: 'README.md', snippet: 'hit b' }];
      }
      if (cmd === 'unmount_workspace') return undefined;
      return undefined;
    });

    const adapter = new UnifiedSpaceAdapter();
    const space = await adapter.open();
    expect(space?.id).toBe(PERSONAL_SPACE_ID);
    expect(space?.files.map((f) => f.path)).toEqual([
      'Preview',
      'Preview/00-note.md',
      'codex-learn',
      'codex-learn/README.md',
    ]);
    // Preserves valid 6-hex document IDs and routes per-document .tano metadata to its owning folder
    expect(space?.files.find((f) => f.path === 'codex-learn/README.md')?.id).toBe('d4e5f6');
    const suggestionSnap = await adapter.read('.tano/suggestions/d4e5f6.json');
    expect(suggestionSnap.content).toBe('read:ws-b:.tano/suggestions/d4e5f6.json');

    // Read & write route to each folder's real workspaceId concurrently
    const snapB = await adapter.read('codex-learn/README.md');
    expect(snapB.content).toBe('read:ws-b:README.md');
    await adapter.write('Preview/00-note.md', 'updated', 'h1');
    expect(invokeMock).toHaveBeenCalledWith('write_document', {
      workspaceId: 'ws-a',
      path: '00-note.md',
      content: 'updated',
      expectedHash: 'h1',
    });

    // Attachment resolver maps virtual path -> real mountId + relative path
    expect(resolveUnifiedMountPath(PERSONAL_SPACE_ID, 'codex-learn/assets/pic.png')).toEqual({
      workspaceId: 'ws-b',
      path: 'assets/pic.png',
    });

    // Search aggregates across all mounted folders
    const hits = await adapter.search(PERSONAL_SPACE_ID, 'hit');
    expect(hits.map((h) => h.path)).toEqual(['Preview/00-note.md', 'codex-learn/README.md']);

    // Removing a top-level mount root safely unmounts instead of trashing OS folder
    await adapter.remove('codex-learn');
    expect(invokeMock).toHaveBeenCalledWith('unmount_workspace', { workspaceId: 'ws-b' });
    expect(invokeMock).not.toHaveBeenCalledWith('remove_document', expect.anything());
  });
});
