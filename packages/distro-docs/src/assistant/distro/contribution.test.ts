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
import { configureWorkbench, useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import type { AssistantProposal } from '@tano.page/protocol';
import { extractAttachment, publishProposal } from './ports/document-ports';
import { tableFileId } from '../context/data-tables';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { createSeedModelClient, provideModels } from '@tano.page/workbench/seed/models';
import { inlineModel, rewriteSelection } from './ports/inline-model';
import { useAssistantStore, useInlineAssistantStore } from '../store';
import { assistantContribution } from './contribution';

describe('assistantContribution lifecycle', () => {
  it('keeps the file identity when a table is open in multiple views', () => {
    expect(tableFileId('table:a0000b:second-view')).toBe('a0000b');
    expect(tableFileId('table:../../other')).toBe('');
    expect(tableFileId('a0000b')).toBe('');
  });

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

    const runtime = useWorkbenchRuntime(pinia);
    const proposal = { id: 'draft' } as AssistantProposal;
    const bytes = new Uint8Array([1, 2]);
    expect(() => publishProposal(runtime, proposal)).toThrow('修订建议');
    expect(() => extractAttachment(runtime, 'panel', bytes, 'notes.docx')).toThrow('附件');
    const publish = vi.fn(async () => {});
    const extract = vi.fn(async () => 'text');
    await kernel.load({
      manifest: {
        id: 'test.document-ports', version: '1', abi: KERNEL_ABI_VERSION,
        origin: 'factory', domain: 'trusted', provides: ['suggestions.publish', 'attachments.text'],
      },
      activate(ctx) {
        ctx.provide('suggestions.publish', { publish });
        ctx.provide('attachments.text', { extract });
      },
    });
    await publishProposal(runtime, proposal);
    expect(publish).toHaveBeenCalledWith(proposal);
    expect(await extractAttachment(runtime, 'panel', bytes, 'notes.docx')).toBe('text');
    expect(extract).toHaveBeenCalledWith(bytes, 'notes.docx');
    expect(() => extractAttachment(runtime, 'harness', bytes, 'notes.docx')).toThrow('附件');
    await kernel.unload('test.document-ports');
    expect(() => publishProposal(runtime, proposal)).toThrow('修订建议');
    expect(() => extractAttachment(runtime, 'panel', bytes, 'notes.docx')).toThrow('附件');

    // No harness or provider catalog. Use the production kernel, seed decoder,
    // workspace CAS and undo. Only the upstream model response is a fixture.
    const models = createSeedModelClient();
    const send = vi.fn(async (_config: unknown, _body: string) => Response.json({
      model: 'test-model', usage: { prompt_tokens: 20, completion_tokens: 4 },
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Revised' } }],
    }));
    expect(inlineModel(runtime)).toBeUndefined();
    await kernel.load({
      manifest: {
        id: 'tano.models', version: '1', abi: KERNEL_ABI_VERSION,
        origin: 'factory', domain: 'trusted', provides: ['models.providers', 'models.completion'],
      },
      activate(ctx) { provideModels(ctx, models, ['tano.assistant']); },
    });
    expect(inlineModel(runtime)).toBeUndefined();
    models.authorizeDesktop({ protocol: 'openai', model: 'test-model', baseUrl: 'https://example.org/v1' },
      { send, revoke: vi.fn() });
    const connection = inlineModel(runtime)!;
    const run = (text: string) => rewriteSelection(store, connection, fileId, { text }, '润色', new AbortController().signal);
    const undo = await run('Body');
    expect((await adapter.read('note.md')).content).toBe('# Hello\n\nRevised\n');
    expect(send.mock.calls[0]![1]).not.toContain('Hello');
    await undo();
    expect((await adapter.read('note.md')).content).toBe(snapshot.content);
    await expect(run('Missing')).rejects.toThrow('选区');
    const original = await adapter.read('note.md');
    send.mockImplementationOnce(async () => {
      await adapter.write('note.md', '# Hello\n\nExternal\n', original.hash);
      return Response.json({
        model: 'test-model', usage: { prompt_tokens: 20, completion_tokens: 4 },
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Later' } }],
      });
    });
    await expect(run('Body')).rejects.toThrow('冲突');
    expect((await adapter.read('note.md')).content).toBe('# Hello\n\nExternal\n');
    await kernel.unload('tano.models');
    expect(inlineModel(runtime)).toBeUndefined();
    await expect(run('Hello')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);

    const inline = useInlineAssistantStore(pinia);
    inline.prompt = 'discard';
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
    expect(useInlineAssistantStore(pinia)).not.toBe(inline);
    expect(useInlineAssistantStore(pinia).prompt).toBe('');
    expect(useAssistantStore(pinia)).toBe(assistant);
    const reloadedSnapshot = await store.assistantSnapshot(scope, fileId);
    expect(reloadedSnapshot.path).toBe('note.md');

    await loader.stop();
    store.dispose();
  });
});
