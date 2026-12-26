// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { localePreferenceKey } from '@tano.page/workbench/locale';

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
  compose: vi.fn<() => Promise<unknown>>(),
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
vi.mock('@tano.page/workbench/runtime', () => ({
  configureWorkbench: () => ({}), createLocalExtensions: () => ({}),
}));
vi.mock('@tano.page/workbench/distro', () => ({
  shellContribution: { id: 'shell', create: () => ({}) },
  useWorkbenchContributions: () => ({
    register: () => () => {},
    setEnableGroup: () => () => {},
  }),
}));
vi.mock('../../../packages/distro-docs/src/kernel-host/sandbox-workbench/conversation', () => ({
  createClientConversation: () => ({ wrapExecutor: (executor: unknown) => executor, provide() {} }),
}));
vi.mock('../../../packages/workbench/src/kernel-host/factory/modules', () => ({
  factoryCapabilityNames: [],
  provideFactoryContributionCapabilities: () => {},
  createFactoryModuleLoader: () => ({
    start: app.factoryStart,
    stop: app.factoryStop,
    list: () => [],
    load: async () => {},
    unload: async () => {},
  }),
}));
vi.mock('@tano.page/workspace/stores/workspace', () => ({
  useWorkspaceStore: () => ({ workspace: null, documents: [] }),
}));
vi.mock('@tano.page/workspace/adapter', () => ({ native: true, NativeAdapter: class {}, UnifiedSpaceAdapter: class {} }));
vi.mock('@tano.page/workbench/platform', () => ({ mobile: false, initializePlatform: app.platform }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: app.windowLabel }) }));
vi.mock('@tano.page/workbench/styles.css', () => ({}));
vi.mock('@tano.page/editor/layered.css', () => ({}));
vi.mock('@tano.page/workbench/features', async importOriginal => ({
  ...await importOriginal<typeof import('@tano.page/workbench/features')>(),
  isFeatureEnabled: app.feature,
  featureChannel: 'stable',
}));
vi.mock('./distro/composable', () => ({ openDeviceComposition: app.compose }));
vi.mock('./distro/CompositionRoot.vue', () => ({ default: { name: 'CompositionRoot' } }));
vi.mock('@tano.page/workbench/settings/settings-window', () => ({ settingsWindowRequest: () => undefined }));
vi.mock('@tano.page/distro-docs/print-window', () => ({ startDocumentPrintWindow: app.print }));
vi.mock('@tano.page/workbench/plugins/catalog', () => ({ HttpPluginCatalog: class {} }));
vi.mock('@tano.page/workbench/distro/plugin-host', () => ({
  createNativePluginServices: () => ({}), createNativePluginConnections: () => ({}),
}));
// `start()` orchestration tests should not load the real agent.chat seed. Vitest's
// CSS `?raw` transform intentionally returns an empty string, which cannot match
// the production digest; kernel boot has its own integrity tests.
vi.mock('@tano.page/distro-docs/kernel-host', () => ({
  bootKernelWorkbench: async (options: {
    root: HTMLElement;
    view: unknown;
    desktopFrame?: unknown;
    configurePinia: (options: unknown) => unknown;
    startTitleEffect: () => unknown;
    signal?: AbortSignal;
  }) => {
    const { createApp } = await import('vue');
    const loader = {
      start: app.factoryStart,
      stop: app.factoryStop,
      list: () => [],
      load: async () => {},
      unload: async () => {},
    } as {
      start: () => Promise<void>;
      stop: () => Promise<void>;
      list: () => unknown[];
      load: (id: string) => Promise<void>;
      unload: (id: string) => Promise<void>;
    };
    await loader.start();
    options.startTitleEffect();
    const host = document.createElement('div');
    host.style.display = 'contents';
    options.root.replaceChildren(host);
    const instance = options.desktopFrame
      ? createApp(options.desktopFrame as any, { view: options.view as any }).use(options.configurePinia({}) as any)
      : createApp(options.view as any).use(options.configurePinia({}) as any);
    let disposed = false;
    const unload = async () => {
      if (disposed) return;
      disposed = true;
      instance.unmount();
      await loader.stop();
    };
    options.signal?.addEventListener('abort', () => { void unload(); }, { once: true });
    try {
      instance.mount(host);
    } catch (error) {
      const english = localStorage.getItem(localePreferenceKey) === 'en-US';
      options.root.innerHTML = `<h1>${english ? 'Unable to open Tano' : '无法打开同页'}</h1><pre>${String(error instanceof Error ? error.message : error)}</pre><button>${english ? 'Reload' : '重新启动'}</button><button>${english ? 'Restore factory Agent' : '恢复出厂 Agent'}</button><button>${english ? 'Restore factory conversation view' : '恢复出厂对话界面'}</button><button>${english ? 'Copy error details' : '复制错误信息'}</button>`;
      return { recovered: true, unload, listModules: loader.list, loadModule: loader.load, unloadModule: loader.unload };
    }
    const { nextTick } = await import('vue');
    await nextTick();
    options.signal?.throwIfAborted();
    return {
      recovered: false,
      unload,
      listModules: loader.list,
      loadModule: loader.load,
      unloadModule: loader.unload,
    };
  },
}));
vi.mock('@tano.page/distro-docs', () => ({ default: { name: 'Workbench' } }));
vi.mock('./WorkspaceShell.vue', () => ({ default: { name: 'WorkspaceShell' } }));
vi.mock('./StandaloneFile.vue', () => ({ default: { name: 'StandaloneFile' } }));
vi.mock('@tano.page/workbench/desktop-window', () => ({ default: {} }));

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><main id="tano-startup">Loading</main></div>';
  app.mount.mockReset();
  app.unmount.mockReset();
  app.tick.mockReset().mockResolvedValue(undefined);
  app.platform.mockReset().mockResolvedValue(undefined);
  app.create.mockReset();
  app.feature.mockReset().mockReturnValue(true);
  app.factoryStart.mockReset().mockResolvedValue(undefined);
  app.factoryStop.mockReset().mockResolvedValue(undefined);
  Reflect.deleteProperty(window, '__TANO_FACTORY_MODULES__');
  app.windowLabel = 'main';
  app.print.mockReset().mockResolvedValue(false);
  app.compose.mockReset().mockResolvedValue({ composition: {}, storage: { adapter: {} } });
});

it('mounts the independent print route without opening a workspace or desktop frame', async () => {
  app.print.mockResolvedValue(true);
  const { start } = await import('./start');
  await start();
  expect(app.platform).not.toHaveBeenCalled();
  expect(app.create).not.toHaveBeenCalled();
});

it.each([
  ['main', 'CompositionRoot'],
  ['file-test', 'StandaloneFile'],
  ['detached-test', 'Workbench'],
])('routes %s to %s without consuming another window’s shell queue', async (label, view) => {
  app.windowLabel = label;
  const { start } = await import('./start');
  await start();
  expect(app.create).toHaveBeenCalledWith(expect.anything(), { view: { name: view } });
});

it('falls back to WorkspaceShell on main when composableDistro is disabled', async () => {
  app.feature.mockReturnValue(false);
  const { start } = await import('./start');
  await start();
  expect(app.compose).not.toHaveBeenCalled();
  expect(app.create).toHaveBeenCalledWith(expect.anything(), { view: { name: 'WorkspaceShell' } });
});

it('signals native readiness only after the mounted workbench has flushed DOM updates', async () => {
  let flushed!: () => void;
  app.tick.mockImplementation(() => new Promise<void>(resolve => { flushed = resolve; }));
  const { start } = await import('./start');
  const ready = vi.fn();
  const starting = start().then(ready);
  await vi.waitFor(() => expect(app.mount).toHaveBeenCalledOnce());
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

it('always mounts the workbench in the kernel child container (single kernel boot path)', async () => {
  const { start } = await import('./start');
  await start();
  const root = document.getElementById('app')!;
  const host = root.firstElementChild as HTMLElement;
  expect(app.create).toHaveBeenCalledExactlyOnceWith(expect.anything(), { view: { name: 'CompositionRoot' } });
  expect(app.mount).toHaveBeenCalledExactlyOnceWith(host);
  expect(app.factoryStart).toHaveBeenCalledBefore(app.mount);
  expect(host.parentElement).toBe(root);
  expect(host.style.display).toBe('contents');
  expect(document.getElementById('tano-startup')).toBeNull();
  expect(app.tick).toHaveBeenCalledOnce();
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
