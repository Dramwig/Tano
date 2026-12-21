// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createMockExecutionBackend, type ExecutionController } from '@tano.page/execution';
import {
  createBrowserProfileBackend, createCompositionSession, createProfileStore,
} from '@tano.page/workbench/distro/composition';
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
import type { FactoryCapabilityContext, FactoryContributionContext } from '@tano.page/workbench/shell/contributions/types';
import { createPinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import {
  tanoFactoryModuleLoaders,
  tanoWorkbenchDistroManifest,
} from '../kernel-host/factory/distro-manifest';
import { executionContribution } from './contribution';

describe('tano.execution distro integration (manifest + workbench.agent-tools)', () => {
  it('reports pending and running jobs to the composition guard until explicit cancellation', async () => {
    const pinia = createPinia();
    const product = tanoWorkbenchDistroManifest;
    const session = await createCompositionSession(product, { platform: 'web' }, [],
      createProfileStore(product.id, createBrowserProfileBackend(product.id)), 'test');
    const detach = session.bind(pinia, { list: () => [], load: vi.fn(), unload: vi.fn() });
    const track = vi.spyOn(session, 'trackWork');
    let controller!: ExecutionController;
    const dispose: Array<() => void> = [];
    const stop = await executionContribution.activate!(
      { pinia, native: false, mobile: false } as FactoryContributionContext,
      {
        provide(name: string, value: { controller: ExecutionController }) {
          if (name === 'execution.runtime') controller = value.controller;
        },
        dispatchCapabilityEvent: vi.fn(), emitCapabilityEvent: vi.fn(),
        onDispose: (fn: () => void) => dispose.push(fn),
      } as unknown as FactoryCapabilityContext,
    );
    try {
      const [id, busy] = track.mock.calls[0];
      expect(id).toBe('tano.execution');
      expect(busy()).toBe(false);
      controller.registerBackend(createMockExecutionBackend({
        id: 'compute', kind: 'cloud-sandbox',
        async handler({ signal }) {
          await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
          return { exitCode: 130 };
        },
      }));
      const job = await controller.submit({
        backendId: 'compute', backendKind: 'cloud-sandbox', command: 'test', args: [],
        inputs: [], workspaceAccess: 'none', workspaceTrusted: true, requestedBy: 'human',
        limits: { timeoutMs: 5000, maxMemoryMb: 512, maxCpuCores: 1, networkPolicy: 'none',
          maxArtifactBytes: 1024, maxLogBytes: 1024 },
      });
      expect(job.state).toBe('pending_approval');
      expect(busy()).toBe(true);
      expect((await controller.approve(job.jobId, 'human')).state).toBe('running');
      expect(busy()).toBe(true);
      await controller.cancel(job.jobId);
      expect(busy()).toBe(false);
    } finally {
      if (typeof stop === 'function') stop();
      for (const fn of dispose) fn();
      detach();
    }
  });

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

// Test separate launchers before either activation, as happens during preview.
function preparedExecution() {
  const context = { pinia: createPinia(), native: false, mobile: false,
    store: { workspace: { id: 'test' }, isDemo: false } } as unknown as FactoryContributionContext;
  const abort = new AbortController();
  const provider = executionContribution.create(context, abort.signal)!.agentTools![0]! as TrustedAssistantToolsProvider;
  const provide = vi.fn();
  const policy = vi.fn();
  const ctx = { signal: abort.signal, provide, onDispose: vi.fn(),
    dispatchCapabilityEvent: policy, emitCapabilityEvent: () => abort.signal.throwIfAborted() } as unknown as FactoryCapabilityContext;
  return { provider, policy, async start() {
    const stop = await executionContribution.activate!(context, ctx);
    const controller: ExecutionController = provide.mock.calls.find(([id]) => id === 'execution.runtime')![1].controller;
    return { controller, async stop() { abort.abort(); if (typeof stop === 'function') await stop(); } };
  } };
}

const request = {
  backendId: 'compute', backendKind: 'cloud-sandbox', command: 'test', args: [],
  inputs: [], workspaceAccess: 'none', workspaceTrusted: true, requestedBy: 'human',
  limits: { timeoutMs: 5000, maxMemoryMb: 512, maxCpuCores: 1, networkPolicy: 'none',
    maxArtifactBytes: 1024, maxLogBytes: 1024 },
} satisfies Parameters<ExecutionController['submit']>[0];

it('never gives a preview or a separate workbench the activated execution tools', async () => {
  const first = preparedExecution();
  const other = preparedExecution();
  const live = await first.start();
  try {
    await expect(other.provider.executeTool('exec.backends', {}, {} as never)).rejects.toThrow('未激活');
    await expect(first.provider.executeTool('exec.backends', {}, {} as never)).resolves.toMatchObject({kind:'result'});
  } finally { await live.stop(); }
});

it('rejects a policy result that arrives after the execution instance retired', async () => {
  const instance = preparedExecution();
  let finish!: () => void;
  instance.policy.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const live = await instance.start();
  live.controller.registerBackend(createMockExecutionBackend({ id: 'compute', kind: 'cloud-sandbox' }));
  const pending = live.controller.submit(request);
  expect(instance.policy).toHaveBeenCalledOnce();
  await live.stop();
  finish();
  await expect(pending).rejects.toThrow();
  expect(live.controller.listJobs()).toEqual([]);
  await expect(live.controller.submit(request)).rejects.toThrow();
});

it('waits for backend cancellation before disposing the execution runtime', async () => {
  const live = await preparedExecution().start();
  const backend = createMockExecutionBackend({ id: 'compute', kind: 'cloud-sandbox' });
  let finish!: () => void;
  const cancel = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  live.controller.registerBackend({ ...backend, submit: vi.fn(async () => {}), cancel });
  const job = await live.controller.submit(request);
  await live.controller.approve(job.jobId, 'human');
  let done = false;
  const stopped = live.stop().then(() => { done = true; });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(cancel).toHaveBeenCalledOnce();
  expect(done).toBe(false);
  finish();
  await stopped;
  expect(live.controller.getJob(job.jobId)?.state).toBe('cancelled');
});
