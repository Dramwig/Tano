// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/distro';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/distro';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { pluginsContribution } from './contribution';

describe('pluginsContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('attaches plugins runtime on load, disposes storage listeners and state on unload, and reloads cleanly', async () => {
    const addListener = vi.spyOn(window, 'addEventListener');
    const removeListener = vi.spyOn(window, 'removeEventListener');

    const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [pluginsContribution],
    });

    // Unloaded: plugin actions reject cleanly.
    await expect(
      store.interactWithPlugin({
        workspaceId: store.workspace!.id,
        pluginId: 'demo',
        instanceId: 'i1',
        kind: 'command',
        name: 'run',
      }),
    ).rejects.toThrow('插件模块未启用');

    await loader.start();
    expect(registry.service('plugins')).toBeDefined();
    expect(registry.get('regions', 'plugin-status-bar')).toBeDefined();
    expect(registry.get('regions', 'plugin-ui-dialog')).toBeDefined();
    expect(addListener).toHaveBeenCalledWith('storage', expect.any(Function));

    await loader.unload('tano.plugins');
    expect(registry.service('plugins')).toBeUndefined();
    expect(registry.get('regions', 'plugin-status-bar')).toBeUndefined();
    expect(store.installedPlugins).toEqual([]);
    expect(removeListener).toHaveBeenCalledWith('storage', expect.any(Function));
    await expect(
      store.interactWithPlugin({
        workspaceId: store.workspace!.id,
        pluginId: 'demo',
        instanceId: 'i1',
        kind: 'command',
        name: 'run',
      }),
    ).rejects.toThrow('插件模块未启用');

    await loader.load('tano.plugins');
    expect(registry.service('plugins')).toBeDefined();
    expect(registry.resolveTabView({ tabId: 'plugin:kanban' })?.id).toBe('plugin-detail');
    expect(registry.resolveTabView({ tabId: 'plugin:kanban' })?.topbar).toBeUndefined();
    expect(registry.resolveTabView({ tabId: 'plugin:kanban:catalog:official' })?.id).toBe('plugin-detail');
    expect(registry.resolveTabView({ tabId: 'plugin:kanban:catalog:official' })?.topbar).toBeUndefined();
    expect(registry.resolveTabView({ tabId: 'plugin:kanban:board' })?.id).toBe('plugin-view');
    expect(registry.resolveTabView({ tabId: 'plugin:kanban:board' })?.topbar).toBeDefined();
    await loader.stop();
  });
});
