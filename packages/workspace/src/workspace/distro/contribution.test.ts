// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, disposePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
  tanoBaseDistroManifest,
  useWorkbenchContributions,
  type FactoryContributionContext,
  type FactoryContributionDefinition,
} from '@tano.page/workbench/shell/contributions';
import { createBufferDeactivationPreflight } from '@tano.page/workbench/shell/contracts/buffers';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '../../stores/workspace';
import { DemoAdapter } from '../adapter';
import { WORKSPACE_CAPABILITY_NAMES, workspaceContribution } from './contribution';

const instances: ReturnType<typeof createPinia>[] = [];
afterEach(() => instances.splice(0).forEach(disposePinia));

describe('tano.workspace module (ADR 0003 D3 / W3)', () => {
  it('registers workspace capabilities and flushes dirty buffers cleanly on unload without losing disk files', async () => {
    const adapter = new DemoAdapter({ files: { 'note.md': '# Title\n\nInitial\n' } });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    instances.push(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();
    const file = store.workspace?.files.find((item) => item.path === 'note.md');
    expect(file).toBeDefined();
    await store.openFile(file!);

    const registry = useWorkbenchContributions(pinia);
    const kernel = createKernel();
    await kernel.load({
      manifest: {
        abi: KERNEL_ABI_VERSION,
        id: 'tano.workbench',
        version: '0.20.0',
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
      definitions: [workspaceContribution],
    });

    await loader.start();
    expect(registry.get('resources', 'file')).toBeDefined();
    expect(registry.get('buffers', 'workspace.buffers')).toBeDefined();
    expect(registry.get('navigation', 'search')).toBeDefined();
    expect(registry.get('viewStatusItems', 'breadcrumb')).toBeDefined();
    expect(registry.get('uiTreeProviders', 'sidebar-files')).toBeDefined();

    // All 6 D3 workspace.* capabilities are active in the kernel.
    const capNames = Object.keys(kernel.inspect().capabilities);
    for (const expected of Object.values(WORKSPACE_CAPABILITY_NAMES)) {
      expect(capNames).toContain(expected);
    }

    // Make an edit, then unload tano.workspace: buffers must flush cleanly before withdrawal.
    store.edit('# Title\n\nEdited before workspace unload\n');
    expect(registry.isBufferDirty()).toBe(true);

    await kernel.unload('tano.workspace');
    expect(registry.get('resources', 'file')).toBeUndefined();
    expect(registry.get('buffers', 'workspace.buffers')).toBeUndefined();
    expect(registry.get('navigation', 'search')).toBeUndefined();
    expect(registry.get('viewStatusItems', 'breadcrumb')).toBeUndefined();
    expect(registry.get('uiTreeProviders', 'sidebar-files')).toBeUndefined();
    expect((await adapter.read('note.md')).content).toBe('# Title\n\nEdited before workspace unload\n');

    // Reload: contributions recover cleanly.
    await loader.load('tano.workspace');
    expect(registry.get('resources', 'file')).toBeDefined();
    expect(registry.get('buffers', 'workspace.buffers')).toBeDefined();
    expect(registry.get('navigation', 'search')).toBeDefined();

    await loader.stop();
    store.dispose();
  });

  it('boots tanoBaseDistroManifest cleanly with zero workspace or document modules', async () => {
    const adapter = new DemoAdapter();
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    instances.push(pinia);
    const store = useWorkspaceStore(pinia);
    const registry = useWorkbenchContributions(pinia);
    const kernel = createKernel();
    await kernel.load({
      manifest: {
        abi: KERNEL_ABI_VERSION,
        id: 'tano.workbench',
        version: '0.20.0',
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const onError = vi.fn();
    const loader = createFactoryModuleLoader(kernel, registry, { pinia, store, native: false, mobile: false }, {
      manifest: tanoBaseDistroManifest,
      loaders: {},
      onError,
    });
    await loader.start();

    expect(onError).not.toHaveBeenCalled();
    expect(kernel.inspect().modules.map((m) => m.manifest.id)).toEqual(['tano.workbench']);
    expect(registry.get('resources', 'file')).toBeUndefined();
    expect(registry.get('buffers', 'workspace.buffers')).toBeUndefined();

    await loader.stop();
    store.dispose();
  });

  it('handles 2 rounds of workspace disable/enable with dependent waiting, unrelated stability, cancel/conflict veto, and clean save (W35-07)', async () => {
    const adapter = new DemoAdapter({ files: { 'note.md': '# Title\n\nV0\n' } });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    instances.push(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();
    const file = store.workspace?.files.find((item) => item.path === 'note.md');
    expect(file).toBeDefined();
    await store.openFile(file!);

    const registry = useWorkbenchContributions(pinia);
    let allowConfirm = true;
    const kernel = createKernel({
      beforeDeactivate: createBufferDeactivationPreflight(
        (ids) => (ids.includes('tano.workspace') ? registry.entries('buffers') : []),
        { confirmFlush: () => allowConfirm },
      ),
    });
    await kernel.load({
      manifest: {
        abi: KERNEL_ABI_VERSION,
        id: 'tano.workbench',
        version: '0.20.0',
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    let depActivations = 0;
    let depDisposals = 0;
    let unrelatedActivations = 0;
    const fileDependent: FactoryContributionDefinition = {
      id: 'graph-demo',
      requires: ['workspace.file-navigation'],
      create: () => ({
        commands: [
          {
            id: 'graph-demo.open',
            category: '视图',
            label: '打开图谱',
            available: true,
            run: () => {},
          },
        ],
      }),
      activate: () => {
        depActivations += 1;
        return () => {
          depDisposals += 1;
        };
      },
    };
    const unrelatedModule: FactoryContributionDefinition = {
      id: 'ssh-demo',
      create: () => ({
        commands: [
          {
            id: 'ssh-demo.connect',
            category: '远程',
            label: 'SSH 连接',
            available: true,
            run: () => {},
          },
        ],
      }),
      activate: () => {
        unrelatedActivations += 1;
      },
    };

    const loader = createFactoryModuleLoader(
      kernel,
      registry,
      { pinia, store, native: false, mobile: false } as FactoryContributionContext,
      {
        onError: vi.fn(),
        definitions: [workspaceContribution, fileDependent, unrelatedModule],
      },
    );
    await loader.start();
    expect(depActivations).toBe(1);
    expect(unrelatedActivations).toBe(1);

    // 1. Dirty draft + user cancels save -> vetoed, zero modules unloaded, draft preserved
    store.edit('# Title\n\nDirty draft 1\n');
    allowConfirm = false;
    await expect(kernel.unload('tano.workspace')).rejects.toThrow(/取消/);
    expect(depDisposals).toBe(0);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.workspace')?.state).toBe('active');
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.graph-demo')?.state).toBe('active');
    expect(store.active?.content).toBe('# Title\n\nDirty draft 1\n');

    // 2. External concurrent conflict -> vetoed, no silent overwrite
    allowConfirm = true;
    const activeDoc = store.documents.find((d) => d.id === file!.id)!;
    activeDoc.conflict = {
      baseHash: activeDoc.base.hash,
      local: activeDoc.content,
      external: '# Title\n\nExternal edit\n',
      externalHash: 'ext-hash',
    } as never;
    await expect(kernel.unload('tano.workspace')).rejects.toThrow(/冲突/);
    expect(depDisposals).toBe(0);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.workspace')?.state).toBe('active');
    activeDoc.conflict = undefined;

    // 3. Two full rounds of clean save -> disable -> enable without reload
    for (let round = 1; round <= 2; round++) {
      const nextText = `# Title\n\nSaved round ${round}\n`;
      store.edit(nextText);
      await kernel.unload('tano.workspace');

      expect((await adapter.read('note.md')).content).toBe(nextText);
      expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.workspace')?.state).toBe('disposed');
      expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.graph-demo')).toMatchObject({
        state: 'waiting',
        missing: ['workspace.file-navigation'],
      });
      // Unrelated module remains active and untouched!
      expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.ssh-demo')?.state).toBe('active');
      expect(registry.entries('commands').map((c) => c.id)).not.toContain('graph-demo.open');
      expect(registry.entries('commands').map((c) => c.id)).toContain('ssh-demo.connect');
      expect(registry.get('uiTreeProviders', 'sidebar-files')).toBeUndefined();

      // Re-enable tano.workspace -> dependent wakes automatically with no duplicate contributions
      await loader.load('tano.workspace');
      expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.graph-demo')?.state).toBe('active');
      expect(registry.entries('commands').filter((c) => c.id === 'graph-demo.open')).toHaveLength(1);
      expect(registry.entries('uiTreeProviders').filter((p) => p.id === 'sidebar-files')).toHaveLength(1);
    }

    expect(depActivations).toBe(3); // initial + 2 recoveries
    expect(depDisposals).toBe(2);
    expect(unrelatedActivations).toBe(1); // never restarted

    await loader.stop();
    store.dispose();
  });
});
