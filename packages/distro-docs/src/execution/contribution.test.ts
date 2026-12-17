// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createMockExecutionBackend } from '@tano.page/execution';
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { createWorkbenchContributionRegistry } from '@tano.page/workbench/shell/contributions';
import {
  useTrustedAssistantTools,
  type TrustedAssistantToolsProvider,
} from '@tano.page/workbench/shell/contributions/assistant-tools';
import type { FactoryContributionContext } from '@tano.page/workbench/shell/contributions/types';
import { createPinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import {
  tanoFactoryModuleLoaders,
  tanoWorkbenchDistroManifest,
} from '../kernel-host/factory/distro-manifest';
import { executionContribution } from './contribution';

describe('tano.execution distro integration (manifest + workbench.agent-tools)', () => {
  it('declares tano.execution with dev feature gate and objects/ssh provides in distro-manifest', () => {
    const execEntry = tanoWorkbenchDistroManifest.modules.find((m) => m.id === 'tano.execution');
    expect(execEntry).toMatchObject({
      id: 'tano.execution',
      feature: 'executionService',
      provides: ['execution.runtime', 'execution.backends', 'execution.jobs'],
    });
    expect(tanoFactoryModuleLoaders['tano.execution']).toBeTypeOf('function');

    const objectsEntry = tanoWorkbenchDistroManifest.modules.find((m) => m.id === 'tano.objects');
    expect(objectsEntry?.provides).toContain('objects.store');

    const sshEntry = tanoWorkbenchDistroManifest.modules.find((m) => m.id === 'tano.ssh');
    expect(sshEntry?.provides).toContain('ssh.hosts');
  });

  it('activates tano.execution via kernel and registers all 6 exec.* tools into workbench.agent-tools', async () => {
    const kernel = createKernel();
    const pinia = createPinia();
    const registry = createWorkbenchContributionRegistry();

    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry, pinia);
      },
    });

    const context = {
      pinia,
      native: false,
      mobile: false,
      store: { workspace: { id: 'ws-1', path: '/tmp/ws' }, isDemo: false, isWeb: false },
    } as unknown as FactoryContributionContext;

    const loader = createFactoryModuleLoader(kernel, registry, context, {
      manifest: {
        manifestVersion: tanoWorkbenchDistroManifest.manifestVersion,
        id: 'test.exec-distro',
        name: 'Test Exec Distro',
        version: '1.0.0',
        shell: ['tano.workbench'],
        modules: [tanoWorkbenchDistroManifest.modules.find((m) => m.id === 'tano.execution')!],
      },
      loaders: {
        'tano.execution': async () => executionContribution,
      },
      isFeatureEnabled: (f) => f === 'executionService',
      onError: vi.fn(),
    });

    await loader.start();

    // Check kernel capabilities provided
    const caps = kernel.inspect().capabilities;
    expect(caps['execution.runtime']).toBe('tano.execution');
    expect(caps['execution.backends']).toBe('tano.execution');
    expect(caps['execution.jobs']).toBe('tano.execution');

    // Check agentTools contribution registered into workbench
    const provider = registry.get('agentTools', 'execution') as
      | TrustedAssistantToolsProvider
      | undefined;
    expect(provider).toBeDefined();
    expect(provider?.namespace).toBe('tano.execution');

    const listed = provider!.listTools({ workspaceReadOnly: false, inline: false, background: false });
    expect(listed.map((t) => t.function.name)).toEqual([
      'exec.backends',
      'exec.submit',
      'exec.status',
      'exec.logs',
      'exec.cancel',
      'exec.propose_artifacts',
    ]);
    expect(provider!.listTools({ workspaceReadOnly: false, inline: true, background: false })).toEqual([]);

    // Execute `exec.backends` through the workbench trusted tools gate
    const trustedTools = useTrustedAssistantTools(pinia);
    const outcome = await trustedTools.executeToolWithGate(
      provider!,
      'exec.backends',
      {},
      { workspaceId: 'ws-1', runId: 'r1', readOnly: false, signal: new AbortController().signal },
    );
    expect(outcome).toEqual({ kind: 'result', data: { backends: [] } });

    // Ensure unregistering cleans up cleanly
    expect(createMockExecutionBackend).toBeTypeOf('function');
    await loader.stop();
    expect(kernel.inspect().capabilities['execution.runtime']).toBeUndefined();
  });
});
