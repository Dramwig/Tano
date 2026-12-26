// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/distro';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/distro';
import { PERSONAL_SPACE_ID, registerWorkspaceOpener, UnifiedSpaceAdapter } from '@tano.page/workspace/workspace/adapter';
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

  it('routes commands to the focused SSH mount and falls back to the first one', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const { context } = setupKernel(pinia);
    const space = new UnifiedSpaceAdapter();
    const release = registerWorkspaceOpener(space, 'ssh', async (path) => {
      const hostId = path.split('/')[2];
      return {
        id: hostId, path, name: hostId, files: [],
        remote: { kind: 'ssh', hostId, hostLabel: hostId, remotePath: '/docs', transport: 'sftp', status: 'connected' },
      };
    });
    await space.mountRemoteFolder('ssh://alpha/docs');
    await space.mountRemoteFolder('ssh://beta/docs');
    const active = { path: 'beta/doc.md' };
    Object.assign(context.store, { workspace: { id: PERSONAL_SPACE_ID }, active });
    const ssh = useSshStore(pinia);
    const terminal = vi.spyOn(ssh.client(), 'openTerminal').mockResolvedValue();
    const reconnect = vi.spyOn(ssh, 'reconnect').mockResolvedValue({} as never);
    const disconnect = vi.spyOn(ssh, 'disconnect').mockResolvedValue();
    const contribution = sshContribution.create(context)!;
    const run = async (name: string) => {
      const entry = contribution.commands!.find(item => item.id === 'workbench.ssh-' + name)!;
      const command = 'resolve' in entry ? entry.resolve({} as never) : entry;
      expect(command.available).toBe(true);
      await command.run();
    };
    try {
      await run('terminal');
      await run('reconnect');
      expect(terminal).toHaveBeenCalledWith('beta', '/docs');
      expect(reconnect).toHaveBeenCalledWith('beta');
      active.path = 'local/file.md';
      await run('disconnect');
      expect(disconnect).toHaveBeenCalledWith('alpha');
    } finally {
      release();
      localStorage.clear();
    }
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
    expect(registry.get('status', 'ssh-status')).toBeDefined();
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
    expect(registry.get('status', 'ssh-status')).toBeUndefined();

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
