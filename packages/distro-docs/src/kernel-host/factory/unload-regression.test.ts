// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  shellContribution,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { tanoWorkbenchDistroManifest } from './distro-manifest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';

describe('M3 factory module unload/reload isolation regression', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('unloads and reloads every non-shell factory module one-by-one and all-at-once while keeping core workspace operations intact', async () => {
    const adapter = new DemoAdapter({
      files: {
        'note.md': '# Core Note\n\nInitial content\n',
      },
    });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();
    const noteFile = store.workspace!.files.find((entry) => entry.path === 'note.md')!;
    await store.openFile(noteFile);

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
      onError,
      manifest: tanoWorkbenchDistroManifest,
    });

    await loader.start();
    expect(onError).not.toHaveBeenCalled();

    const activeIds = () =>
      kernel
        .inspect()
        .modules.filter((m) => m.state === 'active')
        .map((m) => m.manifest.id);

    const nonShellModules = tanoWorkbenchDistroManifest.modules.map((entry) => entry.id);
    expect(nonShellModules.length).toBeGreaterThanOrEqual(10);

    // 1. Unload and reload each non-shell module individually while verifying core workspace I/O.
    for (const [index, moduleId] of nonShellModules.entries()) {
      const wasActive = activeIds().includes(moduleId);
      if (!wasActive) continue;

      await loader.unload(moduleId);
      expect(activeIds()).not.toContain(moduleId);
      expect(activeIds()).toContain('tano.workbench');
      expect(registry.get('tabViews', 'view:settings')).toBeDefined();

      const body = `# Core Note\n\nSaved without ${moduleId} (${index})\n`;
      store.edit(body);
      await store.flush();
      expect((await adapter.read('note.md')).content).toBe(body);

      await loader.load(moduleId);
      expect(activeIds()).toContain(moduleId);
    }

    // 2. Unload ALL non-shell modules simultaneously; shell + workspace core remain functional.
    const activeNonShell = nonShellModules.filter((id) => activeIds().includes(id));
    for (const moduleId of activeNonShell) {
      await loader.unload(moduleId);
    }
    expect(activeIds()).toEqual(['tano.workbench']);
    expect(registry.get('tabViews', 'view:settings')).toBeDefined();
    for (const moduleId of activeNonShell) {
      expect(activeIds()).not.toContain(moduleId);
    }

    store.edit('# Core Note\n\nSaved in minimal shell-only mode\n');
    await store.flush();
    expect((await adapter.read('note.md')).content).toBe(
      '# Core Note\n\nSaved in minimal shell-only mode\n',
    );

    // 3. Reload every unloaded module back cleanly.
    for (const moduleId of activeNonShell) {
      await loader.load(moduleId);
      expect(activeIds()).toContain(moduleId);
    }
    expect(onError).not.toHaveBeenCalled();

    await loader.stop();
    store.dispose();
  }, 15_000);
});
