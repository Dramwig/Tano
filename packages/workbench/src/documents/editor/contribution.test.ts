// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '../../kernel-host/factory/modules';
import { configureWorkbench } from '../../runtime';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
} from '../../shell/contributions';
import { useWorkspaceStore } from '../../stores/workspace';
import { DemoAdapter } from '../../workspace/adapter';
import { markdownEditorContribution } from './contribution';

describe('markdownEditorContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers editor handler, inspector, tools, outline provider, and commands on load, detaches on unload while keeping core document saves intact, and reloads cleanly', async () => {
    const adapter = new DemoAdapter({ files: { 'note.md': '# Title\n\nInitial\n' } });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const file = store.workspace!.files.find((entry) => entry.path === 'note.md')!;
    await store.openFile(file);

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
      definitions: [markdownEditorContribution],
    });

    // Unloaded: no markdown editor handler, inspector, tools, outline, or command source.
    expect(registry.get('fileHandlers', 'editor.markdown')).toBeUndefined();
    expect(registry.get('resources', 'file')).toBeUndefined();
    expect(registry.get('buffers', 'editor.markdown.documents')).toBeUndefined();
    expect(registry.get('regions', 'document-inspector')).toBeUndefined();
    expect(registry.get('regions', 'editor-tools')).toBeUndefined();
    expect(registry.get('viewToolbarItems', 'source-mode')).toBeUndefined();
    expect(registry.get('viewStatusItems', 'document-status')).toBeUndefined();
    expect(registry.get('viewActionItems', 'document-actions')).toBeUndefined();
    expect(registry.get('uiTreeProviders', 'document-outline')).toBeUndefined();
    expect(registry.get('commandSources', 'editor.markdown')).toBeUndefined();

    // Load: all markdown editor contributions register.
    await loader.start();
    expect(registry.get('fileHandlers', 'editor.markdown')).toBeDefined();
    expect(registry.get('resources', 'file')).toBeDefined();
    expect(registry.get('buffers', 'editor.markdown.documents')).toBeDefined();
    expect(registry.get('regions', 'document-inspector')).toBeDefined();
    expect(registry.get('regions', 'editor-tools')).toBeDefined();
    expect(registry.get('viewToolbarItems', 'markdown-reveal')).toBeDefined();
    expect(registry.get('viewToolbarItems', 'source-mode')).toBeDefined();
    expect(registry.get('viewStatusItems', 'document-status')).toBeDefined();
    expect(registry.get('viewActionItems', 'document-actions')).toBeDefined();
    expect(registry.get('uiTreeProviders', 'document-outline')).toBeDefined();
    expect(registry.get('commandSources', 'editor.markdown')).toBeDefined();

    // Unload: all editor UI contributions disappear, while Workspace Core document buffer/save still works.
    await kernel.unload('tano.editor.markdown');
    expect(registry.get('fileHandlers', 'editor.markdown')).toBeUndefined();
    expect(registry.get('regions', 'document-inspector')).toBeUndefined();
    expect(registry.get('regions', 'editor-tools')).toBeUndefined();
    expect(registry.get('commandSources', 'editor.markdown')).toBeUndefined();

    store.edit('# Title\n\nUpdated while editor unloaded\n');
    await store.flush();
    expect((await adapter.read('note.md')).content).toBe('# Title\n\nUpdated while editor unloaded\n');

    // Reload: contributions recover cleanly.
    await loader.load('tano.editor.markdown');
    expect(registry.get('fileHandlers', 'editor.markdown')).toBeDefined();
    expect(registry.get('regions', 'document-inspector')).toBeDefined();
    expect(registry.get('regions', 'editor-tools')).toBeDefined();
    expect(registry.get('commandSources', 'editor.markdown')).toBeDefined();

    await loader.stop();
    store.dispose();
  });
});
