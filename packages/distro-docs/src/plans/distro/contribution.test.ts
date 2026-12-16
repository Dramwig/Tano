// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { usePlanSyncStore } from '../../plan-sync/store';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { plansContribution } from './contribution';

describe('plansContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('registers plans service, stops background listeners/timers on unload, and reloads cleanly', async () => {
    vi.useFakeTimers();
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
      definitions: [plansContribution],
    });

    await loader.start();
    expect(registry.service('plans')).toBeDefined();
    expect(registry.get('regions', 'plan-connections')).toBeDefined();
    expect(addListener).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(addListener).toHaveBeenCalledWith('storage', expect.any(Function));

    const planSync = usePlanSyncStore(pinia);
    planSync.openDialog('calendar');
    expect(registry.service('plans')?.syncDialogOpen).toBe(true);
    expect(registry.get('regions', 'plan-connections')?.isModalOpen?.()).toBe(true);

    await loader.unload('tano.plans');
    expect(registry.service('plans')).toBeUndefined();
    expect(registry.get('regions', 'plan-connections')).toBeUndefined();
    expect(planSync.dialogKind).toBeUndefined();
    expect(removeListener).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(removeListener).toHaveBeenCalledWith('storage', expect.any(Function));

    await loader.load('tano.plans');
    expect(registry.service('plans')).toBeDefined();
    expect(registry.get('regions', 'plan-connections')).toBeDefined();

    await loader.stop();
  });
});
