// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { sshClient } from '../client';
import { useSshStore } from '../store';
import { sshContribution } from './contribution';

function setupKernel(pinia: ReturnType<typeof createPinia>) {
  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const context = {
    pinia,
    store: { workspace: null, busy: false, refresh: vi.fn() },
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

describe('sshContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers contributions, attaches listeners on load, disposes them on unload, and reloads cleanly', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);

    vi.spyOn(sshClient, 'available').mockReturnValue(true);
    const unlistenHostKey = vi.fn();
    const unlistenAuth = vi.fn();
    const unlistenStatus = vi.fn();
    vi.spyOn(sshClient, 'onHostKeyPrompt').mockResolvedValue(unlistenHostKey);
    vi.spyOn(sshClient, 'onAuthPrompt').mockResolvedValue(unlistenAuth);
    vi.spyOn(sshClient, 'onConnectionStatus').mockResolvedValue(unlistenStatus);

    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [sshContribution],
    });

    await loader.start();
    await Promise.resolve();
    expect(registry.get('regions', 'ssh-modals')).toBeDefined();
    expect(registry.get('topbarItems', 'ssh-status')).toBeDefined();
    expect(registry.entries('commands').map(c => c.id)).toContain('workbench.ssh-connect');

    const ssh = useSshStore(pinia);
    ssh.connectModalOpen = true;
    expect(registry.get('regions', 'ssh-modals')?.isModalOpen?.()).toBe(true);

    await loader.unload('tano.ssh');
    expect(unlistenHostKey).toHaveBeenCalledTimes(1);
    expect(unlistenAuth).toHaveBeenCalledTimes(1);
    expect(unlistenStatus).toHaveBeenCalledTimes(1);
    expect(ssh.connectModalOpen).toBe(false);
    expect(registry.get('regions', 'ssh-modals')).toBeUndefined();
    expect(registry.get('topbarItems', 'ssh-status')).toBeUndefined();

    await loader.load('tano.ssh');
    await Promise.resolve();
    expect(registry.get('regions', 'ssh-modals')).toBeDefined();

    await loader.stop();
    expect(unlistenHostKey).toHaveBeenCalledTimes(2);
    expect(unlistenAuth).toHaveBeenCalledTimes(2);
    expect(unlistenStatus).toHaveBeenCalledTimes(2);
  });

  it('immediately disposes listeners that resolve after unload', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);

    vi.spyOn(sshClient, 'available').mockReturnValue(true);
    let resolveHostKey!: (fn: () => void) => void;
    const unlistenHostKey = vi.fn();
    const unlistenAuth = vi.fn();
    const unlistenStatus = vi.fn();
    vi.spyOn(sshClient, 'onHostKeyPrompt').mockReturnValue(new Promise(r => { resolveHostKey = r; }));
    vi.spyOn(sshClient, 'onAuthPrompt').mockResolvedValue(unlistenAuth);
    vi.spyOn(sshClient, 'onConnectionStatus').mockResolvedValue(unlistenStatus);

    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [sshContribution],
    });

    await loader.start();
    await loader.unload('tano.ssh');
    resolveHostKey(unlistenHostKey);
    await Promise.resolve();
    await Promise.resolve();

    expect(unlistenHostKey).toHaveBeenCalledTimes(1);
    expect(unlistenAuth).toHaveBeenCalledTimes(1);
    expect(unlistenStatus).toHaveBeenCalledTimes(1);
  });
});
