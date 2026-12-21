import { beforeEach, expect, it, vi } from 'vitest';
import { NativeAdapter, registerWorkspaceOpener } from './adapter';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), chooseDirectory: vi.fn(), mobile: false }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke, isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.chooseDirectory }));
vi.mock('@tano.page/workbench/platform/platform', () => ({ get mobile() { return mocks.mobile; } }));
beforeEach(() => { mocks.invoke.mockReset(); mocks.chooseDirectory.mockReset(); mocks.mobile = false; });

it('routes a module URI only through its adapter instance and retires the old opener', async () => {
  const path = 'ssh://host/example';
  const first = new NativeAdapter();
  const open = vi.fn().mockResolvedValue({ id: 'remote', path, files: [] });
  const composed = new Proxy(new NativeAdapter(), {
    get(_, key) {
      const value = Reflect.get(first, key);
      return typeof value === 'function' ? value.bind(first) : value;
    },
  });
  const release = registerWorkspaceOpener(composed, 'ssh', open);
  expect(() => registerWorkspaceOpener(first, 'ssh', open)).toThrow('已被占用');
  expect(await first.open(path)).toMatchObject({ id: 'remote', canDelete: true });
  expect(mocks.invoke).not.toHaveBeenCalled();
  mocks.invoke.mockRejectedValue(new Error('capability-absent'));
  await expect(new NativeAdapter().open(path)).rejects.toThrow('capability-absent');
  release();
  await expect(first.open(path)).rejects.toThrow('capability-absent');
  expect(open).toHaveBeenCalledOnce();
});

it('selects the native folder without opening it, then opens the confirmed path without a second dialog', async () => {
  const path = 'C:\\我的工作区';
  mocks.chooseDirectory.mockResolvedValue(path);
  const adapter = new NativeAdapter();
  expect(await adapter.selectWorkspacePath!()).toBe(path);
  expect(mocks.chooseDirectory).toHaveBeenCalledExactlyOnceWith({ directory: true, multiple: false, title: '选择 Tano 工作文件夹' });
  expect(mocks.invoke).not.toHaveBeenCalled();
  mocks.invoke.mockResolvedValue({ id: 'local', path, files: [] });
  await adapter.open(path);
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('open_workspace', { path });
  expect(mocks.chooseDirectory).toHaveBeenCalledOnce();
});

it('does not invoke native workspace loading when folder selection is cancelled', async () => {
  mocks.chooseDirectory.mockResolvedValue(null);
  const adapter = new NativeAdapter();
  expect(await adapter.selectWorkspacePath!()).toBeNull();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it('preserves direct open callers that still ask the adapter to select a folder', async () => {
  mocks.chooseDirectory.mockResolvedValue('C:/Notes');
  mocks.invoke.mockResolvedValue({ id: 'local', path: 'C:/Notes', files: [] });
  await new NativeAdapter().open();
  expect(mocks.chooseDirectory).toHaveBeenCalledOnce();
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('open_workspace', { path: 'C:/Notes' });
});

it('keeps mobile default-workspace opening free of a desktop folder picker', async () => {
  mocks.mobile = true;
  const adapter = new NativeAdapter();
  expect(adapter.selectWorkspacePath).toBeUndefined();
  await adapter.open();
  expect(mocks.chooseDirectory).not.toHaveBeenCalled();
  expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('open_mobile_workspace', { name: null });
});
