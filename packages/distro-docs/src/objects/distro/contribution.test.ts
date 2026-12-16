// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { objectsContribution } from './contribution';

describe('objectsContribution lifecycle', () => {
  it('attaches objects runtime, degrades to read-only file references on unload, and reloads from disk', async () => {
    const adapter = new DemoAdapter({ files: { 'notes/intro.md': '# Intro' } });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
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
      definitions: [objectsContribution],
    });

    // Unloaded: file targets stay readable, object writes fail cleanly.
    expect(store.referenceTargets.some(target => target.type === 'document')).toBe(true);
    await expect(
      store.createObject({ type: 'person', name: 'Alice', description: '', archived: false, properties: {} }),
    ).rejects.toThrow('对象与关系模块未启用');

    // Load: objects CRUD works.
    await loader.start();
    const alice = await store.createObject({
      type: 'person',
      name: 'Alice',
      description: '',
      archived: false,
      properties: {},
    });
    expect(store.objects.some(record => record.object.id === alice.object.id)).toBe(true);
    expect(registry.get('regions', 'object-detail')).toBeDefined();

    // Unload: clears objects/relations and degrades back to read-only document references.
    await loader.unload('tano.objects');
    expect(store.objects).toEqual([]);
    expect(store.relations).toEqual([]);
    expect(store.referenceTargets.some(target => target.type === 'document')).toBe(true);
    expect(store.referenceTargets.some(target => target.type === 'person')).toBe(false);
    await expect(
      store.createObject({ type: 'person', name: 'Bob', description: '', archived: false, properties: {} }),
    ).rejects.toThrow('对象与关系模块未启用');

    // Reload: restores persisted objects from .tano/objects/.
    await loader.load('tano.objects');
    await vi.waitFor(() =>
      expect(store.objects.some(record => record.object.id === alice.object.id)).toBe(true),
    );

    await loader.stop();
  });
});
