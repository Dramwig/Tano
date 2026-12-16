// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano/kernel';
import { createPinia, disposePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
  tanoBaseDistroManifest,
  useWorkbenchContributions,
  type FactoryContributionContext,
} from '../../shell/contributions';
import { configureWorkbench } from '../../runtime';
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
    expect(registry.get('headerItems', 'search')).toBeDefined();
    expect(registry.get('topbarItems', 'breadcrumb')).toBeDefined();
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
    expect(registry.get('headerItems', 'search')).toBeUndefined();
    expect(registry.get('topbarItems', 'breadcrumb')).toBeUndefined();
    expect(registry.get('uiTreeProviders', 'sidebar-files')).toBeUndefined();
    expect((await adapter.read('note.md')).content).toBe('# Title\n\nEdited before workspace unload\n');

    // Reload: contributions recover cleanly.
    await loader.load('tano.workspace');
    expect(registry.get('resources', 'file')).toBeDefined();
    expect(registry.get('buffers', 'workspace.buffers')).toBeDefined();
    expect(registry.get('headerItems', 'search')).toBeDefined();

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
});
