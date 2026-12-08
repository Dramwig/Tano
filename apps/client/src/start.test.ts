// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { localePreferenceKey } from '@tano/workbench/locale';

const app = vi.hoisted(() => ({
  mount: vi.fn(),
  unmount: vi.fn(),
  tick: vi.fn<() => Promise<void>>(),
  platform: vi.fn<() => Promise<void>>(),
  create: vi.fn(),
  feature: vi.fn<() => boolean>(),
  factoryStart: vi.fn<() => Promise<void>>(),
  factoryStop: vi.fn<() => Promise<void>>(),
  windowLabel: 'main',
  print: vi.fn<() => Promise<boolean>>(),
}));
vi.mock('vue', async importOriginal => ({
  ...await importOriginal<typeof import('vue')>(),
  createApp: (...args: unknown[]) => {
    app.create(...args);
    const vueApp = { mount: app.mount, unmount: app.unmount, use: () => vueApp };
    return vueApp;
  },
  nextTick: app.tick,
}));
vi.mock('pinia', () => ({ createPinia: () => ({}) }));
vi.mock('@tano/workbench/runtime', () => ({
  configureWorkbench: () => ({}), createLocalExtensions: () => ({}),
}));
vi.mock('@tano/workbench/distro', () => ({
  factoryContributions: [{ id: 'shell', create: () => ({}) }],
  useWorkbenchContributions: () => ({
    register: () => () => {},
    setEnableGroup: () => () => {},
  }),
}));
vi.mock('./distro/sandbox-workbench/conversation', () => ({
  createClientConversation: () => ({ wrapExecutor: (executor: unknown) => executor, provide() {} }),
}));
vi.mock('./distro/factory/modules', () => ({
  factoryCapabilityNames: [],
  provideFactoryContributionCapabilities: () => {},
  createFactoryModuleLoader: () => ({ start: app.factoryStart, stop: app.factoryStop }),
}));
vi.mock('@tano/workbench/stores/workspace', () => ({
  useWorkspaceStore: () => ({ workspace: null, documents: [] }),
}));
vi.mock('@tano/workbench/adapter', () => ({ native: true, NativeAdapter: class {} }));
vi.mock('@tano/workbench/platform', () => ({ mobile: false, initializePlatform: app.platform }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: app.windowLabel }) }));
vi.mock('@tano/workbench/styles.css', () => ({}));
vi.mock('@tano/workbench/features', () => ({ isFeatureEnabled: app.feature }));
vi.mock('@tano/workbench/settings-window', () => ({ settingsWindowRequest: () => undefined }));
vi.mock('@tano/workbench/print-window', () => ({ startDocumentPrintWindow: app.print }));
vi.mock('@tano/workbench/plugins/catalog', () => ({ HttpPluginCatalog: class {} }));
vi.mock('@tano/workbench/plugins/native', () => ({
  createNativePluginServices: () => ({}), createNativePluginConnections: () => ({}),
}));
vi.mock('@tano/workbench', () => ({ default: { name: 'Workbench' } }));
vi.mock('./WorkspaceShell.vue', () => ({ default: { name: 'WorkspaceShell' } }));
vi.mock('./StandaloneFile.vue', () => ({ default: { name: 'StandaloneFile' } }));
vi.mock('@tano/workbench/desktop-window', () => ({ default: {} }));

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><main id="tano-startup">Loading</main></div>';
  app.mount.mockReset();
  app.unmount.mockReset();
  app.tick.mockReset().mockResolvedValue(undefined);
  app.platform.mockReset().mockResolvedValue(undefined);
  app.create.mockReset();
  app.feature.mockReset().mockReturnValue(false);
  app.factoryStart.mockReset().mockResolvedValue(undefined);
  app.factoryStop.mockReset().mockResolvedValue(undefined);
  Reflect.deleteProperty(window, '__TANO_FACTORY_MODULES__');
  app.windowLabel = 'main';
  app.print.mockReset().mockResolvedValue(false);
});

it('mounts the independent print route without opening a workspace or desktop frame', async () => {
  app.print.mockResolvedValue(true);
  const { start } = await import('./start');
  await start();
  expect(app.platform).not.toHaveBeenCalled();
  expect(app.create).not.toHaveBeenCalled();
});

it.each([
  ['main', 'WorkspaceShell'],
  ['file-test', 'StandaloneFile'],
  ['detached-test', 'Workbench'],
])('routes %s to %s without consuming another window’s shell queue', async (label, view) => {
  app.windowLabel = label;
  const { start } = await import('./start');
  await start();
  expect(app.create).toHaveBeenCalledWith(expect.anything(), { view: { name: view } });
});

it('signals native readiness only after the mounted workbench has flushed DOM updates', async () => {
  let flushed!: () => void;
  app.tick.mockImplementation(() => new Promise<void>(resolve => { flushed = resolve; }));
  const { start } = await import('./start');
  const ready = vi.fn();
  const starting = start().then(ready);
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledExactlyOnceWith('#app'));
  expect(ready).not.toHaveBeenCalled();
  flushed();
  await starting;
  expect(ready).toHaveBeenCalledOnce();
});

it('preserves timeout recovery when platform initialization finishes after cancellation', async () => {
  let platformReady!: () => void;
  app.platform.mockImplementation(() => new Promise<void>(resolve => { platformReady = resolve; }));
  const { start } = await import('./start');
  const controller = new AbortController();
  const starting = start(controller.signal);
  await vi.waitFor(() => expect(app.platform).toHaveBeenCalledOnce());
  controller.abort(new Error('Startup timed out'));
  platformReady();
  await expect(starting).rejects.toThrow('Startup timed out');
  expect(app.mount).not.toHaveBeenCalled();
});

it('mounts the workbench in the kernel child container when agentKernel is enabled', async () => {
  app.feature.mockReturnValue(true);
  const { start } = await import('./start');
  await start();
  const root = document.getElementById('app')!;
  const host = root.firstElementChild as HTMLElement;
  expect(app.feature).toHaveBeenCalledExactlyOnceWith('agentKernel');
  expect(app.create).toHaveBeenCalledExactlyOnceWith(expect.anything(), { view: { name: 'WorkspaceShell' } });
  expect(app.mount).toHaveBeenCalledExactlyOnceWith(host);
  expect(app.factoryStart).toHaveBeenCalledBefore(app.mount);
  expect(host.parentElement).toBe(root);
  expect(host.style.display).toBe('contents');
  expect(document.getElementById('tano-startup')).toBeNull();
  expect(app.tick).toHaveBeenCalledOnce();
});

it('mounts directly on #app when agentKernel is disabled', async () => {
  const { start } = await import('./start');
  await start();
  expect(app.feature).toHaveBeenCalledExactlyOnceWith('agentKernel');
  expect(app.mount).toHaveBeenCalledExactlyOnceWith('#app');
  expect(app.factoryStart).not.toHaveBeenCalled();
});

it.each([
  ['zh-CN', '无法打开同页', '重新启动', '恢复出厂 Agent', '恢复出厂对话界面', '复制错误信息'],
  ['en-US', 'Unable to open Tano', 'Reload', 'Restore factory Agent', 'Restore factory conversation view', 'Copy error details'],
])('shows localized kernel recovery for %s when workbench activation fails', async (locale, title, restart, restoreAgent, restoreConversation, copy) => {
  app.feature.mockReturnValue(true);
  app.mount.mockImplementation(() => { throw new Error('Workbench mount failed'); });
  localStorage.setItem(localePreferenceKey, locale);
  const { start } = await import('./start');
  await start();
  const root = document.getElementById('app')!;
  expect(root.querySelector('h1')?.textContent).toBe(title);
  expect(root.querySelector('pre')?.textContent).toContain('Workbench mount failed');
  expect([...root.querySelectorAll('button')].map(button => button.textContent)).toEqual([restart, restoreAgent, restoreConversation, copy]);
  expect(app.tick).not.toHaveBeenCalled();
});

it('unmounts a kernel-booted workbench on timeout while awaiting its DOM updates', async () => {
  app.feature.mockReturnValue(true);
  let flushed!: () => void;
  app.tick.mockImplementation(() => new Promise<void>(resolve => { flushed = resolve; }));
  const { start } = await import('./start');
  const controller = new AbortController();
  const starting = start(controller.signal);
  const rejected = expect(starting).rejects.toThrow('Startup timed out');
  await vi.waitFor(() => expect(app.tick).toHaveBeenCalledOnce());
  controller.abort(new Error('Startup timed out'));
  const root = document.getElementById('app')!;
  root.textContent = 'host timeout recovery';
  flushed();
  await rejected;
  expect(app.unmount).toHaveBeenCalledOnce();
  expect(root.textContent).toBe('host timeout recovery');
});
