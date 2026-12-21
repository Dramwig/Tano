// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { useSuggestionStore } from '../store';
import { suggestionsContribution } from './contribution';

function setupKernel(pinia: ReturnType<typeof createPinia>) {
  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const store = useWorkspaceStore(pinia);
  const context = {
    pinia,
    store,
    native: false,
    mobile: false,
  } as FactoryContributionContext;
  const ready = kernel.load({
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
  return { kernel, registry, store, context, ready };
}

describe('suggestionsContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers service and topbar item, unbinds persistence on unload, and reloads cleanly', async () => {
    const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: false, mobile: false });
    setActivePinia(pinia);

    const { kernel, registry, store, context, ready } = setupKernel(pinia);
    await ready;
    const setPersistence = vi.spyOn(store, 'setSuggestionPersistence');

    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [suggestionsContribution],
    });

    await loader.start();
    expect(registry.service('suggestions')).toBeDefined();
    expect(registry.get('viewActionItems', 'suggestion-mode')).toBeDefined();
    expect(setPersistence).toHaveBeenLastCalledWith(expect.objectContaining({ flush: expect.any(Function) }));

    await loader.unload('tano.suggestions');
    expect(registry.service('suggestions')).toBeUndefined();
    expect(registry.get('viewActionItems', 'suggestion-mode')).toBeUndefined();
    expect(setPersistence).toHaveBeenLastCalledWith(undefined);
    expect(useSuggestionStore(pinia).pending).toBe(false);

    await loader.load('tano.suggestions');
    expect(registry.service('suggestions')).toBeDefined();
    expect(setPersistence).toHaveBeenLastCalledWith(expect.objectContaining({ flush: expect.any(Function) }));

    await loader.stop();
  });
});
