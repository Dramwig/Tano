// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { workspaceSettingsPath, type Workspace } from '@tano.page/protocol';
import { useWorkspaceStore } from '../../stores/workspace';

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
import { registerWorkspaceOpener } from '../adapter';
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
      if (cmd === 'init_unified_space') return { id: PERSONAL_SPACE_ID, files: [] };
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
    // Preserves valid 6-hex document IDs and routes per-document metadata to the space
    expect(space?.files.find((f) => f.path === 'codex-learn/README.md')?.id).toBe('d4e5f6');
    const suggestionSnap = await adapter.read('.tano/suggestions/d4e5f6.tano.json');
    expect(suggestionSnap.content).toBe('read:tano-personal-space:.tano/suggestions/d4e5f6.tano.json');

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

  it('restores SSH without blocking startup and routes mixed folders independently', async () => {
    const uri = 'ssh://host/project';
    const file = { id: 'aaaaaa', name: 'note.md', path: 'note.md', kind: 'file' as const, size: 1, modified: 0 };
    const local = { id: 'local', name: 'Local', path: '/local', files: [file] };
    const space = { id: PERSONAL_SPACE_ID, files: [{ ...file, path: '.tano/folders.tano.json' }] };
    const remote: Workspace = {
      id: 'remote', name: 'Remote', path: uri, files: [{ ...file, id: 'bbbbbb' }, ...space.files],
      remote: { kind: 'ssh', hostId: 'host', hostLabel: 'Host', remotePath: '/project', transport: 'sftp', status: 'connected' },
    };
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'init_unified_space') return space;
      if (cmd === 'recent_workspaces') return [remote, local];
      if (cmd === 'mount_workspace') return local;
      if (cmd === 'refresh_workspace') return [space, local, remote].find(w => w.id === args?.workspaceId);
    });
    const adapter = new UnifiedSpaceAdapter();
    let finish!: (ws: Workspace) => void;
    const opener = vi.fn(() => new Promise<Workspace>(resolve => { finish = resolve; }));
    const release = registerWorkspaceOpener(adapter, 'ssh', opener);
    const initial = await adapter.open();
    expect(initial?.files.map(f => f.path)).toEqual(['.tano/folders.tano.json', 'Local', 'Local/note.md']);
    expect(opener).toHaveBeenCalledWith(uri, 'mount');
    const changed = vi.fn();
    const stop = await adapter.watch(changed);
    const same = adapter.mountRemoteFolder(uri);
    finish(remote);
    await same;
    expect(changed).toHaveBeenCalledOnce();
    expect(opener).toHaveBeenCalledOnce();
    expect((await adapter.refresh()).files.map(f => f.path)).toEqual([
      '.tano/folders.tano.json', 'Local', 'Local/note.md', 'Remote', 'Remote/note.md',
    ]);
    expect(adapter.resolveMount('Remote/note.md')?.mount.mode).toBe('ssh');
    await adapter.read('Remote/note.md');
    expect(invokeMock).toHaveBeenCalledWith('read_document', { workspaceId: 'remote', path: 'note.md' });
    await expect(adapter.move('Local/note.md', 'Remote/a.md', 'file')).rejects.toThrow('SSH');
    await expect(adapter.move('Remote/note.md', 'Local/b.md', 'file')).rejects.toThrow('SSH');
    expect(invokeMock).not.toHaveBeenCalledWith('move_entry', expect.anything());
    await adapter.unmountFolder(remote.id);
    expect((await adapter.refresh()).files).toEqual(initial?.files);
    opener.mockResolvedValue(remote);
    expect((await adapter.open(uri))?.files.some(f => f.path === 'Remote/note.md')).toBe(true);
    release();
    expect(adapter.listMounts().map(m => m.id)).toEqual(['local']);
    stop();
  });

  it('supports space data and reservation with no folders, even after re-opening', async () => {
    const path = '.tano/objects/a1b2c3.tano.json';
    const workspaceId = PERSONAL_SPACE_ID;
    const files: Workspace['files'] = [];
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'recent_workspaces') return [];
      if (cmd === 'init_unified_space' || cmd === 'refresh_workspace') return { id: workspaceId, files: [...files] };
      expect(args?.workspaceId ?? (args?.request as { workspaceId: string }).workspaceId).toBe(workspaceId);
      if (cmd === 'reserve_reference_id') return 'a1b2c3';
      if (cmd === 'create_document') files.push({ path, kind: 'file', name: 'object', id: '123456', modified: 1, size: 2 });
      if (cmd === 'read_document') return { content: '{}', hash: 'h' };
    });
    const adapter = new UnifiedSpaceAdapter();
    expect(await adapter.open()).toMatchObject({ id: workspaceId, files: [] });
    expect(invokeMock.mock.calls[0]).toEqual(['init_unified_space']);
    expect(await adapter.reserveObjectId([])).toBe('a1b2c3');
    await adapter.create(path, '{}');
    expect((await adapter.read(path)).content).toBe('{}');
    await adapter.write(path, '{"v":2}', 'h');
    await adapter.createAgentRecord('.tano/objects/bbbbbb.tano.json', '{}');
    await adapter.createFolder('.tano/views');
    expect((await adapter.refresh()).files).toEqual(files);
    await adapter.close();
    expect((await adapter.open())?.files).toEqual(files);
    await adapter.removeObjectFile({ workspaceId, fileId: '123456', path, expectedHash: 'h' });
    await adapter.remove(path);
    expect(invokeMock).toHaveBeenCalledWith('remove_document', { workspaceId, path });
    expect(invokeMock).not.toHaveBeenCalledWith('mount_workspace', expect.anything());
    await expect(adapter.create('missing/note.md', '')).rejects.toThrow();
  });

  it('keeps metadata independent of mount order, filters legacy entries and groups batch reads', async () => {
    const paths = ['.tano/views/all.tano.json', '.tano/document-layout/abc123.tano.json', '.tano/objects/654321.tano.json'];
    const files = paths.map((path, i) => ({ id: String(100000 + i), path, name: path, kind: 'file', size: 1, modified: 1 }));
    const folders = ['A', 'B'].map((id) => ({ id, name: id, path: '/' + id, files: [
      { ...files[0], path: '.tano/objects/legacy.tano.json' },
      { ...files[0], id: 'folder:docs', path: 'docs', kind: 'directory' },
      { ...files[0], id: id === 'A' ? 'abc123' : 'def456', path: 'doc.md' },
    ] }));
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'recent_workspaces') return folders;
      if (cmd === 'mount_workspace') return folders.find(f => f.path === args?.path);
      if (cmd === 'refresh_workspace' && args?.workspaceId !== PERSONAL_SPACE_ID) return folders.find(f => f.id === args?.workspaceId);
      if (cmd === 'init_unified_space' || cmd === 'refresh_workspace') return { id: PERSONAL_SPACE_ID, files };
      if (cmd === 'read_documents_batch') return Object.fromEntries((args?.paths as string[]).map(path => [path, {ok: true}]));
    });
    const adapter = new UnifiedSpaceAdapter();
    const opened = await adapter.open();
    expect(opened?.files.filter(f => f.path.startsWith('.tano/'))).toEqual(files);
    expect(new Set(opened?.files.map(f => f.id)).size).toBe(opened?.files.length);
    for (const path of paths) {
      await adapter.read(path);
      expect(invokeMock).toHaveBeenLastCalledWith('read_document', { workspaceId: PERSONAL_SPACE_ID, path });
    }
    const batch = await adapter.readBatch([...paths, 'B/doc.md']);
    expect(Object.keys(batch).sort()).toEqual([...paths, 'B/doc.md'].sort());
    expect(invokeMock).toHaveBeenCalledWith('read_documents_batch', { workspaceId: PERSONAL_SPACE_ID, paths });
    expect(invokeMock).toHaveBeenCalledWith('read_documents_batch', { workspaceId: 'B', paths: ['doc.md'] });
    await expect(adapter.create('A/.tano/objects/654321.tano.json', '{}')).rejects.toThrow();
    await adapter.changeFile({ workspaceId: PERSONAL_SPACE_ID, fileId: 'def456', path: 'B/doc.md', destination: 'B/next.md', expectedHash: 'h' });
    expect(invokeMock).toHaveBeenLastCalledWith('change_assistant_file', {
      request: { workspaceId: 'B', fileId: 'def456', path: 'doc.md', destination: 'next.md', expectedHash: 'h' },
    });
    await adapter.move('A/doc.md', 'B/moved.md', 'file');
    expect(invokeMock).toHaveBeenLastCalledWith('move_entry', {
      workspaceId: 'A', destinationWorkspaceId: 'B', from: 'doc.md', to: 'moved.md',
    });
    await adapter.unmountFolder('A');
    expect((await adapter.refresh()).files.slice(0, files.length)).toEqual(files);
    await adapter.unmountFolder('B');
    expect((await adapter.refresh()).files).toEqual(files);
    expect((await new UnifiedSpaceAdapter().open())?.files).toEqual(files);
  });

  it('starts the desktop store without a picker and persists settings with all folders unmounted', async () => {
    localStorage.setItem(MOUNTED_ROOTS_STORAGE_KEY, JSON.stringify({ version: 1, unmounted: ['previous'] }));
    const workspaceId = PERSONAL_SPACE_ID;
    const files: Workspace['files'] = [];
    let saved = '';
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'recent_workspaces') return [{ id: 'previous', path: '/previous', name: 'Previous', openedAt: 99 }];
      if (cmd === 'init_unified_space' || cmd === 'refresh_workspace') return { id: workspaceId, files: [...files] };
      if (cmd === 'create_document' && args?.path === workspaceSettingsPath) {
        saved = String(args.content);
        files.push({ id: 'f00001', kind: 'file', path: workspaceSettingsPath, name: 'settings', size: saved.length, modified: 1 });
      }
      if (cmd === 'read_document' && args?.path === workspaceSettingsPath) return { content: saved, hash: 'h1', modified: 1 };
      return null;
    });
    const adapter = new UnifiedSpaceAdapter();
    adapter.selectWorkspacePath = vi.fn(async () => null);
    const pinia = configureWorkbench(createPinia(), { adapter, native: true, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore();
    try {
      await store.initialize();
      expect(store.workspace?.id).toBe(workspaceId);
      expect(adapter.selectWorkspacePath).not.toHaveBeenCalled();
      expect(invokeMock).not.toHaveBeenCalledWith('mount_workspace', expect.anything());
      await store.updateWorkspaceSettings(workspaceId, { key: 'showPlan', value: false, previous: true });
      expect(invokeMock).toHaveBeenCalledWith('create_document', { workspaceId, path: workspaceSettingsPath, content: saved });
      expect(JSON.parse(saved).showPlan).toBe(false);
      await store.refresh();
      expect(store.workspaceSettings.showPlan).toBe(false);
    } finally {
      await store.dispose();
      disposePinia(pinia);
    }
  });
});
