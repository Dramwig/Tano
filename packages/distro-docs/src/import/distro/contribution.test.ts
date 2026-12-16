// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type BootGuardStore,
  type SandboxExecutor,
  type SandboxHost,
  type SandboxInstance,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import { createMemoryModuleStore } from '@tano.page/workbench/plugins/kernel/session-projection';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  shellContribution,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { resolveTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { resolveWorkbenchImportService } from './assistant-tools';
import { importContribution } from './contribution';

/** Minimal deterministic in-memory sandbox executor for testing Agent stage -> swap -> rollback. */
function createScriptedSandboxExecutor(): SandboxExecutor {
  return {
    start(pkg: SandboxedModulePackage, _host: SandboxHost): SandboxInstance {
      const provided = new Map<string, (method: string, args: readonly unknown[]) => unknown>();
      const ready = Promise.resolve().then(() => {
        const fn = new Function('kernel', pkg.worker) as (kernel: {
          provide: (cap: string, handler: (method: string, args: readonly unknown[]) => unknown) => void;
          log: (level: string, msg: string) => void;
        }) => void;
        // Execute worker script; if it throws, candidate activation fails and kernel rolls back automatically!
        fn({
          provide: (cap, handler) => {
            provided.set(cap, handler);
          },
          log: () => {},
        });
      });

      return {
        ready,
        ping: async () => {},
        probe: async () => undefined,
        call: async (capability, method, args) => {
          const handler = provided.get(capability);
          if (!handler) throw new Error(`Missing capability handler ${capability}`);
          return handler(method, args);
        },
        terminate() {
          provided.clear();
        },
      };
    },
  };
}

describe('tano.import factory module lifecycle and Agent source stage/swap/rollback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('loads, exposes import.pipeline & assistant tools, unloads cleanly hiding all entries, and reloads', async () => {
    const adapter = new DemoAdapter({ files: { 'existing.md': '# Existing\n' } });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;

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
        ctx.onDispose(registry.register({ id: shellContribution.id, contributions: shellContribution.create(context)! }));
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const onError = vi.fn();
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      definitions: [importContribution],
      onError,
    });

    await loader.start();
    expect(onError).not.toHaveBeenCalled();

    // 1. Active state: region, command, pipeline service, capability bridge, and assistant tools are present.
    expect(registry.get('regions', 'import-panel')).toBeDefined();
    expect(registry.get('commands', 'workbench.import')).toBeDefined();
    expect(resolveWorkbenchImportService(pinia)).toBeDefined();
    expect(loader.capabilityBridge.isTrustedCapabilityAvailableForSandbox('import', 'pipeline')).toBe(true);
    expect(loader.capabilityBridge.describeForApproval('import', 'pipeline')?.exposed).toBe(true);
    expect(resolveTrustedAssistantTools(pinia)?.findByNamespace('tano.import')).toBeDefined();

    // 2. Unload tano.import -> hides import entry, withdraws command & capability & tools, workspace untouched.
    await loader.unload('tano.import');
    expect(registry.get('regions', 'import-panel')).toBeUndefined();
    expect(registry.get('commands', 'workbench.import')).toBeUndefined();
    expect(resolveWorkbenchImportService(pinia)).toBeUndefined();
    expect(loader.capabilityBridge.isTrustedCapabilityAvailableForSandbox('import', 'pipeline')).toBe(false);
    expect(resolveTrustedAssistantTools(pinia)?.findByNamespace('tano.import')).toBeUndefined();
    expect((await adapter.read('existing.md')).content).toBe('# Existing\n');

    // 3. Reload tano.import -> everything recovers cleanly.
    await loader.load('tano.import');
    expect(registry.get('regions', 'import-panel')).toBeDefined();
    expect(registry.get('commands', 'workbench.import')).toBeDefined();
    expect(resolveWorkbenchImportService(pinia)).toBeDefined();
    expect(loader.capabilityBridge.isTrustedCapabilityAvailableForSandbox('import', 'pipeline')).toBe(true);

    await loader.stop();
    store.dispose();
    disposePinia(pinia);
  });

  it('allows an Agent to stage, swap, and automatically roll back a custom sandbox import.source module', async () => {
    const pending = new Set<string>();
    const bootGuard: BootGuardStore = {
      read: () => [...pending],
      setPending: (id, isPending) => {
        if (isPending) pending.add(id);
        else pending.delete(id);
      },
    };
    const kernel = createKernel({
      sandboxExecutor: createScriptedSandboxExecutor(),
      bootGuard,
      moduleStore: createMemoryModuleStore(),
      sandboxObserveMs: 0,
      approve: async () => true,
    });

    const makeSourcePkg = (version: string, worker: string): SandboxedModulePackage => ({
      manifest: {
        id: 'agent.yuque-source',
        version,
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        provides: ['import.source'],
      },
      worker,
    });

    // v1: Agent generates a custom .lake source module based on the SiYuan template -> stage + install
    const v1 = makeSourcePkg(
      '1.0.0',
      `kernel.provide('import.source', (method, args) => {
        const req = args[0];
        if (req.action === 'describe') return { sources: [{ id: 'yuque-lake', label: '语雀 v1', inputs: { extensions: ['.lake'] } }] };
        return { documents: [{ path: 'doc.md', markdown: '# v1: ' + req.input.text }], attachments: [], warnings: [] };
      });`,
    );
    const staged1 = await kernel.stage(v1);
    expect(staged1.ok).toBe(true);
    if (!staged1.ok) throw new Error(staged1.error);
    const install1 = await kernel.install(staged1.draftId);
    expect(install1.ok).toBe(true);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'agent.yuque-source')?.manifest.version).toBe('1.0.0');

    // v2: Agent edits visible behavior (updates label & heading prefix) -> stage + swap succeeds!
    const v2 = makeSourcePkg(
      '1.1.0',
      `kernel.provide('import.source', (method, args) => {
        const req = args[0];
        if (req.action === 'describe') return { sources: [{ id: 'yuque-lake', label: '语雀 v2', inputs: { extensions: ['.lake'] } }] };
        return { documents: [{ path: 'doc.md', markdown: '# v2: ' + req.input.text }], attachments: [], warnings: [] };
      });`,
    );
    const staged2 = await kernel.stage(v2);
    expect(staged2.ok).toBe(true);
    if (!staged2.ok) throw new Error(staged2.error);
    const install2 = await kernel.install(staged2.draftId);
    expect(install2.ok).toBe(true);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'agent.yuque-source')?.manifest.version).toBe('1.1.0');

    // v3: Broken version throws during candidate activation -> kernel rolls back to v2 automatically!
    const v3Broken = makeSourcePkg(
      '1.2.0',
      `throw new Error('Intentional syntax/runtime crash in candidate v3');`,
    );
    const staged3 = await kernel.stage(v3Broken);
    expect(staged3.ok).toBe(true);
    if (!staged3.ok) throw new Error(staged3.error);
    const install3 = await kernel.install(staged3.draftId);
    expect(install3.ok).toBe(false);
    // v2 remains active and untouched!
    const afterRollback = kernel.inspect().modules.find((m) => m.manifest.id === 'agent.yuque-source');
    expect(afterRollback?.state).toBe('active');
    expect(afterRollback?.manifest.version).toBe('1.1.0');
  });
});
