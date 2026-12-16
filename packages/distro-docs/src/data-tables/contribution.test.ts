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
import { dataTablesContribution } from './contribution';

describe('dataTablesContribution lifecycle', () => {
  it('attaches data-table controller on load, detaches and clears state on unload, and reloads from disk', async () => {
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
      definitions: [dataTablesContribution],
    });

    // Before module loads, creating a table rejects cleanly.
    await expect(store.createDataTable('blank')).rejects.toThrow('数据表模块未启用');

    await loader.start();
    const fileId = await store.createDataTable('blank');
    expect(store.dataTableRecords.some(r => r.fileId === fileId)).toBe(true);

    // Unload persists, clears records, and rejects new table creation.
    await loader.unload('tano.data-tables');
    expect(store.dataTableRecords).toEqual([]);
    await expect(store.createDataTable('blank')).rejects.toThrow('数据表模块未启用');

    // Reloading restores the table from persisted workspace files.
    await loader.load('tano.data-tables');
    await vi.waitFor(() => expect(store.dataTableRecords.some(r => r.fileId === fileId)).toBe(true));

    await loader.stop();
  });
});
