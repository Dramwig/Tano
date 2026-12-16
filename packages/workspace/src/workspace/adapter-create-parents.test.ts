// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_DOCUMENT_PARENT_DEPTH } from '@tano.page/protocol';

const invokeMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@tano.page/workbench/platform/native-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tano.page/workbench/platform/native-bridge')>();
  return {
    ...actual,
    nativeInvoke: invokeMock,
  };
});

import { DemoAdapter, NativeAdapter } from './adapter';

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockClear();
});

afterEach(() => {
  localStorage.clear();
});

describe('DemoAdapter.create with createParents', () => {
  it('keeps default behavior rejecting missing parent directories when createParents is omitted or false', async () => {
    const adapter = new DemoAdapter({ files: { '首页.md': '# 首页\n' } });
    await expect(adapter.create('日记/2026/12-11.md', '# 今日')).rejects.toThrow('目标文件夹不存在');
    await expect(
      adapter.create('日记/2026/12-11.md', '# 今日', { createParents: false }),
    ).rejects.toThrow('目标文件夹不存在');
  });

  it('creates multi-level missing parent directories in one operation when createParents is true', async () => {
    const adapter = new DemoAdapter({ files: { '首页.md': '# 首页\n' } });
    await adapter.create('日记/2026/12/2026-12-11.md', '# 2026-12-11\n', { createParents: true });

    const ws = await adapter.refresh();
    const dirs = ws.files.filter((f) => f.kind === 'directory').map((f) => f.path);
    expect(dirs).toEqual(expect.arrayContaining(['日记', '日记/2026', '日记/2026/12']));
    expect(ws.files.some((f) => f.kind === 'file' && f.path === '日记/2026/12/2026-12-11.md')).toBe(true);
    expect((await adapter.read('日记/2026/12/2026-12-11.md')).content).toBe('# 2026-12-11\n');
  });

  it('succeeds when parent directories already exist or partially exist without duplicating folders', async () => {
    const adapter = new DemoAdapter({ files: { '项目/已有.md': '# 已有\n' } });
    await adapter.create('项目/新文档.md', '# 新文档\n', { createParents: true });
    await adapter.create('项目/子目录/深层/笔记.md', '# 深层\n', { createParents: true });

    const ws = await adapter.refresh();
    const dirs = ws.files.filter((f) => f.kind === 'directory').map((f) => f.path);
    expect(dirs.filter((d) => d === '项目')).toHaveLength(1);
    expect(dirs).toEqual(expect.arrayContaining(['项目', '项目/子目录', '项目/子目录/深层']));
    expect((await adapter.read('项目/新文档.md')).content).toBe('# 新文档\n');
    expect((await adapter.read('项目/子目录/深层/笔记.md')).content).toBe('# 深层\n');
  });

  it('rejects .tano/ internal paths, workspace escapes, excessive depth, and non-directory ancestors', async () => {
    const adapter = new DemoAdapter({ files: { '笔记.md': '# 已有文件\n' } });

    await expect(
      adapter.create('.tano/sub/evil.md', '# bad', { createParents: true }),
    ).rejects.toThrow();
    await expect(
      adapter.create('.tano/rules/assistant.md', '# bad', { createParents: true }),
    ).rejects.toThrow('.tano');
    await expect(
      adapter.create('../outside/evil.md', '# bad', { createParents: true }),
    ).rejects.toThrow();
    await expect(
      adapter.create('.hidden/sub/evil.md', '# bad', { createParents: true }),
    ).rejects.toThrow();

    const tooDeep = `${Array.from({ length: MAX_DOCUMENT_PARENT_DEPTH + 1 }, (_, i) => `d${i}`).join('/')}/note.md`;
    await expect(adapter.create(tooDeep, '# deep', { createParents: true })).rejects.toThrow('层级超过上限');

    await expect(
      adapter.create('笔记.md/子目录/doc.md', '# conflict', { createParents: true }),
    ).rejects.toThrow('不是文件夹');
    const ws = await adapter.refresh();
    expect(ws.files.some((f) => f.path.startsWith('笔记.md/'))).toBe(false);
  });
});

describe('NativeAdapter.create IPC forwarding', () => {
  it('omits createParents by default and forwards createParents: true when requested', async () => {
    const adapter = new NativeAdapter();
    await adapter.create('a/b.md', '# default');
    expect(invokeMock).toHaveBeenLastCalledWith('create_document', { path: 'a/b.md', content: '# default' });

    await adapter.create('a/b.md', '# explicit false', { createParents: false });
    expect(invokeMock).toHaveBeenLastCalledWith('create_document', { path: 'a/b.md', content: '# explicit false' });

    await adapter.create('a/b/c.md', '# create parents', { createParents: true });
    expect(invokeMock).toHaveBeenLastCalledWith('create_document', {
      path: 'a/b/c.md',
      content: '# create parents',
      createParents: true,
    });
  });
});
