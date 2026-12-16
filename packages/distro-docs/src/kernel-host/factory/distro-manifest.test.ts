// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { DISTRO_MANIFEST_VERSION, type DistroManifest } from '@tano.page/workbench/kernel-host/factory/distro-manifest-schema';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  shellContribution,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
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
} from '@tano.page/workbench/kernel-host/factory/modules';

async function bootWithManifest(
  manifest: DistroManifest,
  options?: {
    loaders?: typeof tanoFactoryModuleLoaders;
    native?: boolean;
    mobile?: boolean;
    onError?: (id: string, error: unknown) => void;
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
    onError,
  });
  await loader.start();
  return { adapter, store, kernel, registry, loader, onError };
}

describe('M4 distribution manifest & scoped least-privilege capabilities', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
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
    expect(registry.get('tabViews', 'view:settings')).toBeDefined();
    expect(registry.get('tabViews', 'view:assistant')).toBeUndefined();
    expect(registry.get('tabViews', 'view:plugins')).toBeUndefined();

    store.edit('# Hello\n\nMinimal distro edit\n');
    await store.flush();
    expect((await adapter.read('note.md')).content).toBe('# Hello\n\nMinimal distro edit\n');

    await loader.stop();
    store.dispose();
  });

  it('boots cleanly when any single non-shell module is omitted from tanoWorkbenchDistroManifest', async () => {
    for (const omitted of tanoWorkbenchDistroManifest.modules) {
      const reduced: DistroManifest = {
        ...tanoWorkbenchDistroManifest,
        modules: tanoWorkbenchDistroManifest.modules.filter((entry) => entry.id !== omitted.id),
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
            // Attempts to register tabViews even though manifest only declared regions!
            return {
              regions: [{ id: 'greedy-region', component: { render: () => null } }],
              tabViews: [{ id: 'view:greedy', component: { render: () => null } }],
            };
          },
        }),
      },
    });

    expect(createExecutedInsideKernelLoad).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]?.[0]).toBe('tano.greedy');
    // Neither undeclared tabViews nor partial regions leaked into the registry.
    expect(registry.get('tabViews', 'view:greedy')).toBeUndefined();
    expect(registry.get('regions', 'greedy-region')).toBeUndefined();

    await loader.stop();
    store.dispose();
  });
});

describe('deferred factory activation', () => {
  const manifest = {
    ...tanoWorkbenchDistroManifest,
    modules: tanoWorkbenchDistroManifest.modules.filter(entry => entry.preview),
  };

  it('discovers commands, sidebar and views before import and awaits one activation', async () => {
    const graph = vi.fn(tanoFactoryModuleLoaders['tano.graph']!);
    const { loader, registry, store } = await bootWithManifest(manifest, {
      loaders: { ...tanoFactoryModuleLoaders, 'tano.graph': graph },
    });
    try {
      const command = registry.get('commands', 'workbench.graph');
      if (!command || !('run' in command)) throw new Error('Missing graph command');
      expect(registry.get('headerItems', 'graph')).toBeDefined();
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
      expect(registry.resolveFileHandler({ tabId: 'directory:/' })?.id).toBe('folder-home');
      await store.openDirectory('', { newTab: true });
      await store.openGraphTab({ newTab: true });
      await vi.waitFor(() => expect(loader.list().filter(item => item.active).map(item => item.id))
        .toEqual(['tano.graph', 'tano.folder-home']));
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
