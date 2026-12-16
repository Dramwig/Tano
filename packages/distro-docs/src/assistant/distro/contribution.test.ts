// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { useAssistantStore } from '../store';
import { assistantContribution } from './contribution';

describe('assistantContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('attaches assistant bridge on load, stops and detaches on unload, and reloads cleanly', async () => {
    const adapter = new DemoAdapter({ files: { 'note.md': '# Hello\n\nBody\n' } });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const fileId = store.workspace!.files.find((file) => file.path === 'note.md')!.id;
    const scope = { id: store.workspace!.id, path: store.workspace!.path };

    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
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
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [assistantContribution],
    });

    // Unloaded: assistant bridge rejects cleanly and service is absent.
    expect(registry.service('assistant')).toBeUndefined();
    await expect(store.assistantSnapshot(scope, fileId)).rejects.toThrow('助手模块未启用');

    // Load: bridge, service, regions, tabView, sidebarItem, and command are registered.
    await loader.start();
    expect(registry.service('assistant')).toBeDefined();
    expect(registry.get('regions', 'assistant-panel')).toBeDefined();
    expect(registry.get('regions', 'assistant-window')).toBeDefined();
    expect(registry.get('regions', 'agent-panel')).toBeDefined();
    expect(registry.get('tabViews', 'view:assistant')).toBeDefined();
    expect(registry.get('sidebarItems', 'assistant')).toBeDefined();

    const snapshot = await store.assistantSnapshot(scope, fileId);
    expect(snapshot.path).toBe('note.md');
    expect(snapshot.content).toContain('# Hello');

    const assistant = useAssistantStore(pinia);
    assistant.opened = true;
    const stopSpy = vi.spyOn(assistant, 'stop');

    // Unload: detaches bridge, closes panel, stops assistant, and removes all contributions.
    await kernel.unload('tano.assistant');
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(assistant.opened).toBe(false);
    expect(registry.service('assistant')).toBeUndefined();
    expect(registry.get('regions', 'assistant-panel')).toBeUndefined();
    expect(registry.get('regions', 'agent-panel')).toBeUndefined();
    await expect(store.assistantSnapshot(scope, fileId)).rejects.toThrow('助手模块未启用');

    // Reload: bridge and contributions recover cleanly.
    await loader.load('tano.assistant');
    expect(registry.service('assistant')).toBeDefined();
    expect(registry.get('regions', 'assistant-panel')).toBeDefined();
    const reloadedSnapshot = await store.assistantSnapshot(scope, fileId);
    expect(reloadedSnapshot.path).toBe('note.md');

    await loader.stop();
    store.dispose();
  });
});
