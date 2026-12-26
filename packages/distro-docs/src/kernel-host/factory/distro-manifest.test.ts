// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { DISTRO_MANIFEST_VERSION, type DistroManifest } from '@tano.page/workbench/distro';
import { createPinia, setActivePinia } from 'pinia';
import { createFactoryModulesController, createTanoWorkbenchModule } from '@tano.page/workbench/kernel-host';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import * as native from '@tano.page/workbench/platform/native-bridge';
import {
  createWorkbenchContributionRegistry,
  shellContribution,
  type FactoryContributionContext,
} from '@tano.page/workbench/distro';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import {
  FACTORY_CAPABILITY_NAMES,
  tanoFactoryModuleLoaders,
  tanoMinimalDistroManifest,
  tanoWorkbenchDistroManifest,
} from './distro-manifest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/distro';

async function bootWithManifest(
  manifest: DistroManifest,
  options?: {
    loaders?: typeof tanoFactoryModuleLoaders;
    native?: boolean;
    mobile?: boolean;
    onError?: (id: string, error: unknown) => void;
    confirmFlush?: () => boolean;
  },
) {
  const adapter = new DemoAdapter({ files: { 'note.md': '# Hello\n\nBody\n' } });
  const pinia = configureWorkbench(createPinia(), {
    adapter,
    native: options?.native ?? false,
    mobile: options?.mobile ?? false,
  });
  setActivePinia(pinia);
  const store = useWorkspaceStore(pinia);
  await store.initialize();
  const noteFile = store.workspace!.files.find((entry) => entry.path === 'note.md')!;
  await store.openFile(noteFile);

  const kernel = createKernel({ protectedModuleIds: [...manifest.shell] });
  const registry = createWorkbenchContributionRegistry();
  const context: FactoryContributionContext = {
    pinia,
    store,
    native: options?.native ?? false,
    mobile: options?.mobile ?? false,
  };
  await kernel.load({
    manifest: {
      id: 'tano.workbench',
      version: manifest.version,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      provides: factoryCapabilityNames,
    },
    activate(ctx) {
      ctx.onDispose(
        registry.register({
          id: shellContribution.id,
          contributions: shellContribution.create(context)!,
        }),
      );
      provideFactoryContributionCapabilities(ctx, registry);
    },
  });

  const onError = options?.onError ?? vi.fn();
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    manifest,
    loaders: options?.loaders ?? tanoFactoryModuleLoaders,
    confirmFlush: options?.confirmFlush,
    onError,
  });
  await loader.start();
  return { adapter, store, kernel, registry, loader, onError };
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('M4 distribution manifest & scoped least-privilege capabilities', () => {
  it('boots the Agent gateway independently and withdraws its listener on unload', async () => {
    const entry = tanoWorkbenchDistroManifest.modules.find(item => item.id === 'tano.agent-gateway')!;
    expect(entry).toMatchObject({ domain: 'trusted', origin: 'factory', platforms: ['desktop'], provides: ['agent.gateway'] });
    const unlisten = vi.fn();
    const release = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(native, 'isNativeRuntime').mockReturnValue(true);
    vi.spyOn(native, 'nativeListen').mockResolvedValue(unlisten);
    vi.spyOn(native, 'claimNativeActivation').mockReturnValue({
      ready: Promise.resolve(), invoke: vi.fn(), release,
    });
    const manifest = { ...tanoWorkbenchDistroManifest, modules: [entry] };
    const { loader, store, onError, kernel } = await bootWithManifest(manifest, { native: true });
    try {
      expect(onError).not.toHaveBeenCalled();
      expect(kernel.inspect().modules.filter(item => item.state === 'active').map(item => item.manifest.id))
        .toEqual(['tano.workbench', 'tano.agent-gateway']);
      expect(native.claimNativeActivation).toHaveBeenCalledWith('tano.agent-gateway', expect.any(Function));
      await loader.unload('tano.agent-gateway');
      expect(unlisten).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    } finally {
      await loader.stop();
      store.dispose();
    }
  });

  it('boots the minimal distro (shell + editor only) without dynamically importing any other business module', async () => {
    const spyLoaders: Record<string, () => Promise<never>> = {};
    for (const id of Object.keys(tanoFactoryModuleLoaders)) {
      if (id === 'tano.editor.markdown') continue;
      spyLoaders[id] = vi.fn(async () => {
        throw new Error(`Minimal distro must not import ${id}`);
      });
    }
    const { adapter, store, kernel, registry, loader, onError } = await bootWithManifest(
      tanoMinimalDistroManifest,
      {
        loaders: {
          ...spyLoaders,
          'tano.editor.markdown': tanoFactoryModuleLoaders['tano.editor.markdown']!,
        },
      },
    );

    expect(onError).not.toHaveBeenCalled();
    const activeIds = kernel
      .inspect()
      .modules.filter((m) => m.state === 'active')
      .map((m) => m.manifest.id);
    expect(activeIds).toEqual(['tano.workbench', 'tano.editor.markdown']);
    for (const fn of Object.values(spyLoaders)) {
      expect(fn).not.toHaveBeenCalled();
    }

    expect(registry.get('fileHandlers', 'editor.markdown')).toBeDefined();
    expect(registry.get('views', 'view:settings')).toBeDefined();
    expect(registry.get('views', 'view:assistant')).toBeUndefined();
    expect(registry.get('views', 'view:plugins')).toBeUndefined();

    store.edit('# Hello\n\nMinimal distro edit\n');
    await store.flush();
    expect((await adapter.read('note.md')).content).toBe('# Hello\n\nMinimal distro edit\n');

    await loader.stop();
    store.dispose();
  });

  it('exposes the live product and user layers to a declared capability consumer (W35-20)', async () => {
    const { loader, store } = await bootWithManifest(tanoWorkbenchDistroManifest);
    const controller = createFactoryModulesController({
      manifest: tanoWorkbenchDistroManifest, list: loader.list, load: loader.load, unload: loader.unload,
    });
    const host = createKernel();
    host.attachRoot(document.createElement('div'));
    try {
      await host.load(createTanoWorkbenchModule({
        view: { render: () => null }, pinia: createPinia(), startTitleEffect: () => () => {},
        describeDistro: controller.describe,
      }));
      type Snapshot = ReturnType<NonNullable<typeof controller.describe>>;
      let api!: { describe(): Snapshot; describe(id: string): Snapshot['modules'][number] | null };
      await host.load({
        manifest: {
          id: 'demo.reader', origin: 'factory', domain: 'trusted', abi: KERNEL_ABI_VERSION,
          version: '1', requires: [{ name: 'workbench.distro' }],
        },
        activate(ctx) { api = ctx.capability('workbench.distro'); },
      });
      expect(api.describe().mode).toBe('live');
      expect(api.describe('unknown')).toBeNull();
      expect(api.describe('tano.graph')?.state).toBe('deferred');
      await controller.setEnabled('tano.workspace', false);
      expect(api.describe().layers.map(item => item.layer)).toEqual(['base', 'product', 'user']);
      const workspace = api.describe('tano.workspace');
      expect(workspace?.provenance?.addedBy.layer).toBe('product');
      expect(workspace?.provenance?.fields.enabledByDefault.layer).toBe('user');
      expect(workspace?.enabledByDefault).toBe(false);
      expect(api.describe('tano.editor.markdown')?.recoveryHint).toContain('tano.workspace');
      await controller.setEnabled('tano.workspace', true);
      expect(api.describe('tano.editor.markdown')?.state).toBe('active');
      // Field provenance can name a loader, but its code and manifest must never be returned.
      const snapshot = api.describe();
      expect(snapshot.modules.every(item => !Object.hasOwn(item, 'sandboxLoader'))).toBe(true);
      expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
    } finally {
      await host.unload('demo.reader');
      await host.unload('tano.workbench');
      await loader.stop();
      store.dispose();
    }
  });

  it('preserves real contributions on veto and restores active and deferred workspace consumers twice', async () => {
    const confirmFlush = vi.fn(() => true).mockReturnValueOnce(false);
    const { kernel, registry, loader, store, adapter, onError } = await bootWithManifest(tanoWorkbenchDistroManifest, { confirmFlush });
    const state = (id: string) => loader.list().find(m => m.id === id);
    try {
      expect(onError).not.toHaveBeenCalled();
      const editor = registry.get('fileHandlers', 'editor.markdown');
      expect(editor).toBeDefined();
      expect(state('tano.graph')?.deferred).toBe(true);
      const cancel = kernel.onBeforeDeactivate(() => { throw new Error('veto'); });
      await expect(loader.unload('tano.workspace')).rejects.toThrow('veto');
      cancel();
      expect(registry.get('fileHandlers', 'editor.markdown')).toBe(editor);
      expect(registry.get('commands', 'workbench.graph')).toBeDefined();
      store.edit('# Unsaved');
      await expect(loader.unload('tano.workspace')).rejects.toThrow('取消');
      expect(store.active?.content).toBe('# Unsaved');
      expect((await adapter.read('note.md')).content).not.toContain('Unsaved');
      expect(registry.get('fileHandlers', 'editor.markdown')).toBe(editor);
      for (let round = 1; round <= 2; round++) {
        const body = '# Edited ' + round + '\n';
        store.edit(body);
        await loader.unload('tano.workspace');
        expect((await adapter.read('note.md')).content).toBe(body);
        for (const id of ['tano.editor.markdown', 'tano.objects', 'tano.data-tables', 'tano.import', 'tano.graph']) {
          expect(state(id)).toMatchObject({ state: 'waiting', possibleProviders: expect.any(Object) });
        }
        expect(state('tano.assistant')?.active).toBe(true);
        expect(registry.get('fileHandlers', 'editor.markdown')).toBeUndefined();
        expect(registry.get('commands', 'workbench.graph')).toBeUndefined();
        await loader.load('tano.workspace');
        expect(state('tano.editor.markdown')?.active).toBe(true);
        expect(state('tano.graph')?.deferred).toBe(true);
        expect(registry.entries('commands').filter(c => c.id === 'workbench.graph')).toHaveLength(1);
        expect(registry.entries('fileHandlers').filter(h => h.id === 'editor.markdown')).toHaveLength(1);
      }
    } finally {
      await loader.stop();
      store.dispose();
    }
  });

  it('boots cleanly when any single non-shell module is omitted from tanoWorkbenchDistroManifest', async () => {
    for (const omitted of tanoWorkbenchDistroManifest.modules) {
      const reduced: DistroManifest = {
        ...tanoWorkbenchDistroManifest,
        modules: tanoWorkbenchDistroManifest.modules
          .filter(entry => entry.id !== omitted.id)
          .map(entry => entry.hostModule === omitted.id ? { ...entry, hostModule: undefined } : entry),
      };
      const { adapter, store, kernel, loader, onError } = await bootWithManifest(reduced);
      expect(onError).not.toHaveBeenCalled();
      const activeIds = kernel
        .inspect()
        .modules.filter((m) => m.state === 'active')
        .map((m) => m.manifest.id);
      expect(activeIds).toContain('tano.workbench');
      expect(activeIds).not.toContain(omitted.id);

      store.edit(`# Hello\n\nWithout ${omitted.id}\n`);
      await store.flush();
      expect((await adapter.read('note.md')).content).toBe(`# Hello\n\nWithout ${omitted.id}\n`);

      await loader.stop();
      store.dispose();
    }
  });

  it('enforces least-privilege scoped capability handles and runs create() inside kernel activate()', async () => {
    let createExecutedInsideKernelLoad = false;
    const manifest: DistroManifest = {
      manifestVersion: DISTRO_MANIFEST_VERSION,
      id: 'tano.least-privilege-test',
      name: 'Least Privilege Test',
      version: '1.0.0',
      shell: ['tano.workbench'],
      modules: [
        {
          id: 'tano.greedy',
          groupId: 'greedy',
          requires: [FACTORY_CAPABILITY_NAMES.regions],
        },
      ],
    };

    const onError = vi.fn();
    const { store, registry, loader } = await bootWithManifest(manifest, {
      onError,
      loaders: {
        'tano.greedy': async () => ({
          id: 'greedy',
          create: () => {
            createExecutedInsideKernelLoad = true;
            // Attempts to register views even though manifest only declared regions!
            return {
              regions: [{ id: 'greedy-region', component: { render: () => null } }],
              views: [{ id: 'view:greedy', component: { render: () => null } }],
            };
          },
        }),
      },
    });

    expect(createExecutedInsideKernelLoad).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBe('tano.greedy');
    // Neither undeclared views nor partial regions leaked into the registry.
    expect(registry.get('views', 'view:greedy')).toBeUndefined();
    expect(registry.get('regions', 'greedy-region')).toBeUndefined();

    await loader.stop();
    store.dispose();
  });
});

describe('deferred factory activation', () => {
  const manifest = {
    ...tanoWorkbenchDistroManifest,
    modules: tanoWorkbenchDistroManifest.modules.filter(entry => entry.preview || entry.id === 'tano.workspace'),
  };

  it('discovers commands, sidebar and views before import and awaits one activation', async () => {
    const graph = vi.fn(tanoFactoryModuleLoaders['tano.graph']!);
    const { loader, registry, store } = await bootWithManifest(manifest, {
      loaders: { ...tanoFactoryModuleLoaders, 'tano.graph': graph },
    });
    try {
      const command = registry.get('commands', 'workbench.graph');
      if (!command || !('run' in command)) throw new Error('Missing graph command');
      expect(registry.get('navigation', 'graph')).toBeDefined();
      const placeholder = registry.resolveTabView({ tabId: 'view:graph' });
      expect(placeholder).toBeDefined();
      expect(placeholder?.lifetime).toBeUndefined();
      expect(loader.list().find(item => item.id === 'tano.graph')).toMatchObject({ active: false, deferred: true });
      expect(graph).not.toHaveBeenCalled();
      const open = vi.spyOn(store, 'openGraphTab').mockResolvedValue();
      const clicks = [command.run(), command.run()];
      expect(open).not.toHaveBeenCalled();
      await Promise.all(clicks);
      expect(graph).toHaveBeenCalledOnce();
      expect(registry.resolveTabView({ tabId: 'view:graph' })?.lifetime).toBe('cached');
      expect(open).toHaveBeenCalledTimes(2);
      expect(loader.list().find(item => item.id === 'tano.graph')?.active).toBe(true);
      await loader.unload('tano.graph');
      expect(registry.get('commands', 'workbench.graph')).toBeUndefined();
      expect(registry.unavailableTabOwner({ tabId: 'view:graph' })).toBe('graph');
      await loader.unload('tano.attachments');
      expect(registry.resolveFileHandler({ tabId: 'attachment:one' })).toBeUndefined();
    } finally {
      await loader.stop();
      store.dispose();
    }
  });

  it('activates restored tabs, including inactive panes, without a click', async () => {
    const { loader, registry, store } = await bootWithManifest(manifest);
    try {
      // This reduced image has no sandbox or collection provider. No trusted
      // directory policy may silently replace the missing module.
      expect(registry.resolveFileHandler({ tabId: 'directory:/' })).toBeUndefined();
      await store.openDirectory('', { newTab: true });
      await store.openGraphTab({ newTab: true });
      await vi.waitFor(() => expect(loader.list().filter(item => item.active).map(item => item.id))
        .toEqual(['tano.workspace', 'tano.graph']));
    } finally {
      await loader.stop();
      store.dispose();
    }
  });

  it('withdraws a failed preview, records its owner, and retries through the normal loader', async () => {
    const load = vi.fn(tanoFactoryModuleLoaders['tano.graph']!).mockRejectedValueOnce(new Error('offline'));
    const { loader, registry, store, onError } = await bootWithManifest(manifest, {
      loaders: { ...tanoFactoryModuleLoaders, 'tano.graph': load },
    });
    try {
      const command = registry.get('commands', 'workbench.graph');
      if (!command || !('run' in command)) throw new Error('Missing graph command');
      await expect(command.run()).rejects.toThrow('offline');
      expect(onError).toHaveBeenCalledOnce();
      expect(registry.get('commands', 'workbench.graph')).toBeUndefined();
      expect(registry.unavailableTabOwner({ tabId: 'view:graph' })).toBe('graph');
      await loader.load('tano.graph');
      expect(registry.get('commands', 'workbench.graph')).toBeDefined();
      expect(registry.unavailableTabOwner({ tabId: 'view:graph' })).toBeUndefined();
    } finally {
      await loader.stop();
      store.dispose();
    }
  });
});
