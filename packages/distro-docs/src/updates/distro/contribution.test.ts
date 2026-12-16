// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { useUpdatesStore } from '../store';
import { updatesContribution } from './contribution';

const nativeInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tano.page/workbench/platform/native-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tano.page/workbench/platform/native-bridge')>();
  return {
    ...actual,
    nativeInvoke,
    createNativeChannel: vi.fn(),
  };
});

function setupKernel(pinia: ReturnType<typeof createPinia>) {
  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const context = {
    pinia,
    store: { flush: vi.fn(async () => true), documents: [] },
    native: true,
    mobile: false,
  } as unknown as FactoryContributionContext;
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
  return { kernel, registry, context, ready };
}

describe('updatesContribution lifecycle', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('initializes on load, exposes updates service/region/command, and resets on unload', async () => {
    const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: true, mobile: false });
    setActivePinia(pinia);

    nativeInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'update_status') return { currentVersion: '0.19.0', configured: true, reason: null };
      if (cmd === 'update_check') return { id: 'u1', version: '0.20.0', notes: 'new' };
      return null;
    });

    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [updatesContribution],
    });

    await loader.start();
    await vi.waitFor(() => expect(registry.service('updates')?.state.phase).toBe('available'));
    expect(registry.get('regions', 'sidebar-update-button')).toBeDefined();
    expect(registry.entries('commands').map(c => c.id)).toContain('workbench.check-updates');

    await loader.unload('tano.updates');
    expect(registry.service('updates')).toBeUndefined();
    expect(registry.get('regions', 'sidebar-update-button')).toBeUndefined();
    expect(useUpdatesStore(pinia).state.phase).toBe('idle');
    expect(useUpdatesStore(pinia).state.candidate).toBeUndefined();

    await loader.load('tano.updates');
    await vi.waitFor(() => expect(registry.service('updates')?.state.phase).toBe('available'));
    await loader.stop();
  });

  it('ignores in-flight status resolution after unload', async () => {
    const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: true, mobile: false });
    setActivePinia(pinia);

    let resolveStatus!: (value: unknown) => void;
    nativeInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'update_status') return new Promise(resolve => { resolveStatus = resolve; });
      return Promise.resolve(null);
    });

    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [updatesContribution],
    });

    await loader.start();
    await loader.unload('tano.updates');
    resolveStatus({ currentVersion: '0.19.0', configured: true, reason: null });
    await Promise.resolve();
    await Promise.resolve();

    expect(useUpdatesStore(pinia).state.status).toBeUndefined();
    expect(useUpdatesStore(pinia).state.phase).toBe('idle');
  });
});
