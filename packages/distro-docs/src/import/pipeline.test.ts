// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { zipSync, strToU8 } from 'fflate';
import type { PluginJson } from '@tano.page/protocol';
import type { TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { createImportPipelineService } from './pipeline';
import { writeWorkspaceImport } from './workspace-import';
import { createAccountImportService } from './account/service';
import type { ImportAccountHost } from './account/types';
import {
  applyImportProposal,
  executeImportAssistantTool,
  registerWorkbenchImportService,
} from './distro/assistant-tools';
import ImportPanel from './components/ImportPanel.vue';
import type { ImportRecord } from './types';
import activateSiyuan from '../../../../examples/plugins/import-source-siyuan/main';
import activateEvernote from '../../../../examples/plugins/import-source-evernote/main';
import activateAccounts from '../../../../examples/plugins/import-source-accounts/main';

function makeFile(name: string, content: string | Uint8Array, type = ''): File {
  const bytes = typeof content === 'string' ? strToU8(content) : content;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const file = new File([copy], name, { type });
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => copy.slice().buffer,
  });
  return file;
}

/** Runs a real Plugin V2 `import.source` module against `pipeline.handleSandboxCall` enforcing the 64 KiB bridge limit. */
async function createInProcessSandboxPluginHost(
  plugins: Record<string, (tano: TanoPluginApi) => Promise<void>>,
  getPipeline: () => ReturnType<typeof createImportPipelineService>,
) {
  const activeProviders = new Set<string>(Object.keys(plugins));
  const handlers = new Map<string, (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson>>();
  const listeners = new Set<() => void>();

  for (const [pluginId, activate] of Object.entries(plugins)) {
    const fakeTano = {
      services: {
        register: async (
          name: string,
          handler: (payload: PluginJson, caller: { pluginId: string }) => Promise<PluginJson>,
        ) => {
          handlers.set(`${pluginId}:${name}`, handler);
        },
        call: async (targetId: string, service: string, payload?: PluginJson) => {
          if (targetId !== 'import' || service !== 'pipeline') {
            throw new Error(`Unexpected service call ${targetId}.${service}`);
          }
          const reqBytes = new TextEncoder().encode(JSON.stringify(payload ?? null)).byteLength;
          expect(reqBytes).toBeLessThanOrEqual(64 * 1024);
          const response = await getPipeline().handleSandboxCall(payload ?? null, {
            moduleId: pluginId,
            origin: 'factory',
          });
          const resBytes = new TextEncoder().encode(JSON.stringify(response ?? null)).byteLength;
          expect(resBytes).toBeLessThanOrEqual(64 * 1024);
          return response;
        },
        available: async () => true,
      },
    } as unknown as TanoPluginApi;
    await activate(fakeTano);
  }

  return {
    bridge: {
      listProviders: () => [...activeProviders],
      onProvidersChanged: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      callSource: async (moduleId: string, payload: PluginJson) => {
        if (!activeProviders.has(moduleId)) throw new Error(`Provider ${moduleId} unavailable`);
        const handler = handlers.get(`${moduleId}:import.source`);
        if (!handler) throw new Error(`Missing import.source handler on ${moduleId}`);
        const reqBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
        expect(reqBytes).toBeLessThanOrEqual(64 * 1024);
        const result = await handler(payload, { pluginId: 'tano.import' });
        const resBytes = new TextEncoder().encode(JSON.stringify(result)).byteLength;
        expect(resBytes).toBeLessThanOrEqual(64 * 1024);
        return result;
      },
    },
    disable(pluginId: string) {
      activeProviders.delete(pluginId);
      for (const listener of listeners) listener();
    },
    enable(pluginId: string) {
      activeProviders.add(pluginId);
      for (const listener of listeners) listener();
    },
  };
}

describe('tano.import pipeline, sources, >400 KiB attachments, typeset, and agent tools', () => {
  let adapter: DemoAdapter;
  let pinia: ReturnType<typeof createPinia>;

  beforeEach(async () => {
    localStorage.clear();
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute('open');
      },
    });
    adapter = new DemoAdapter();
    pinia = createPinia();
    configureWorkbench(pinia, { adapter, native: false, mobile: false, importWriter: writeWorkspaceImport });
    setActivePinia(pinia);
    await useWorkspaceStore().openWorkspace();
  });

  afterEach(() => {
    useWorkspaceStore().dispose();
    disposePinia(pinia);
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('registers and unregisters sources dynamically without affecting other sources', async () => {
    const pipeline = createImportPipelineService({ getAdapter: () => adapter });

    const unregisterA = pipeline.registerSource({
      descriptor: {
        id: 'custom-alpha',
        label: 'Alpha 笔记',
        category: 'extension',
        inputs: { extensions: ['.alpha'] },
      },
      convert: async () => ({
        documents: [{ path: 'Alpha.md', markdown: '# Alpha\n' }],
      }),
    });

    pipeline.registerSource({
      descriptor: {
        id: 'custom-beta',
        label: 'Beta 笔记',
        category: 'extension',
        inputs: { extensions: ['.beta'] },
      },
      convert: async () => ({
        documents: [{ path: 'Beta.md', markdown: '# Beta\n' }],
      }),
    });

    expect((await pipeline.listSources()).map((s) => s.id)).toEqual(['custom-alpha', 'custom-beta']);

    const previewA = await pipeline.preview({
      sourceId: 'custom-alpha',
      textFiles: [{ path: 'test.alpha', content: 'raw' }],
    });
    expect(previewA.documents[0]!.path).toBe('Alpha.md');
    pipeline.cancel(previewA.previewId);

    // Unregistering alpha leaves beta untouched.
    unregisterA();
    expect((await pipeline.listSources()).map((s) => s.id)).toEqual(['custom-beta']);
    await expect(
      pipeline.preview({ sourceId: 'custom-alpha', textFiles: [{ path: 'test.alpha', content: 'raw' }] }),
    ).rejects.toThrow('未找到导入来源');

    const previewB = await pipeline.preview({
      sourceId: 'custom-beta',
      textFiles: [{ path: 'test.beta', content: 'raw' }],
    });
    expect(previewB.documents[0]!.path).toBe('Beta.md');
    pipeline.dispose();
  });

  it('handles > 400 KiB attachments via zero-copy pipeline handles in sandboxed import-source-siyuan', async () => {
    let pipeline!: ReturnType<typeof createImportPipelineService>;
    const sandboxHost = await createInProcessSandboxPluginHost(
      { 'import-source-siyuan': activateSiyuan },
      () => pipeline,
    );
    pipeline = createImportPipelineService({
      getAdapter: () => adapter,
      sandboxSourceBridge: sandboxHost.bridge,
    });

    // Build a real 520 KiB PNG binary payload (> 400 KiB sandbox attachments.write limit).
    const largeBytes = new Uint8Array(520 * 1024);
    for (let i = 0; i < largeBytes.length; i++) largeBytes[i] = i % 251;

    const syDoc = {
      ID: '20261211-doc1',
      Type: 'NodeDocument',
      Properties: { id: '20261211-doc1', title: '大图笔记' },
      Children: [
        {
          Type: 'NodeParagraph',
          Children: [
            {
              Type: 'NodeImage',
              Children: [
                { Type: 'NodeLinkText', Data: '大图' },
                { Type: 'NodeLinkDest', Data: 'assets/hero.png' },
              ],
            },
          ],
        },
      ],
    };
    const zipBytes = zipSync({
      '20261211-doc1.sy': strToU8(JSON.stringify(syDoc)),
      'assets/hero.png': largeBytes,
    });

    const preview = await pipeline.preview({
      sourceId: 'siyuan',
      files: [makeFile('SiyuanExport.sy.zip', zipBytes, 'application/zip')],
    });
    expect(preview.documents).toHaveLength(1);
    expect(preview.documents[0]!.path).toBe('SiyuanExport/大图笔记.md');
    expect(preview.attachments).toHaveLength(1);
    expect(preview.attachments[0]!.bytes).toBe(520 * 1024);

    // Nothing written to workspace before confirm.
    const beforeFiles = (await adapter.refresh()).files.map((f) => f.path);
    expect(beforeFiles).not.toContain('SiyuanExport/大图笔记.md');

    let importedSize = 0;
    const importAsset = vi.fn(async (file: File) => {
      importedSize = file.size;
      const buf = new Uint8Array(await file.arrayBuffer());
      expect(buf[0]).toBe(0);
      expect(buf[520 * 1024 - 1]).toBe((520 * 1024 - 1) % 251);
      return 'attachments/hero.png';
    });

    const receipt = await pipeline.confirm(preview.previewId, {
      destination: 'root',
      expectedWorkspaceId: 'demo',
      importAsset,
    });

    expect(importAsset).toHaveBeenCalledOnce();
    expect(importedSize).toBe(520 * 1024);
    expect(receipt.paths).toEqual(['SiyuanExport/大图笔记.md']);
    const saved = (await adapter.read('SiyuanExport/大图笔记.md')).content;
    expect(saved).toContain('# 大图笔记');
    expect(saved).toContain('![大图](../attachments/hero.png)');

    // Disabling import-source-siyuan removes ONLY siyuan.
    sandboxHost.disable('import-source-siyuan');
    await pipeline.refreshSandboxSources();
    expect((await pipeline.listSources()).some((s) => s.id === 'siyuan')).toBe(false);
    pipeline.dispose();
  });

  it('handles > 400 KiB embedded base64 resources via chunked staging handles in sandboxed import-source-evernote', async () => {
    let pipeline!: ReturnType<typeof createImportPipelineService>;
    const sandboxHost = await createInProcessSandboxPluginHost(
      { 'import-source-evernote': activateEvernote },
      () => pipeline,
    );
    pipeline = createImportPipelineService({
      getAdapter: () => adapter,
      sandboxSourceBridge: sandboxHost.bridge,
    });

    // 450 KiB embedded image inside ENEX XML (> 400 KiB limit!).
    const payloadBytes = new Uint8Array(450 * 1024);
    payloadBytes.fill(0x42);
    let binary = '';
    for (let i = 0; i < payloadBytes.length; i += 8192) {
      binary += String.fromCharCode(...payloadBytes.subarray(i, i + 8192));
    }
    const base64 = btoa(binary);
    const enex = `<en-export><note><title>大图印象笔记</title><content><![CDATA[<en-note><div>正文内容</div></en-note>]]></content><resource><data encoding="base64">${base64}</data><mime>image/png</mime></resource></note></en-export>`;

    const preview = await pipeline.preview({
      sourceId: 'evernote-enex',
      files: [makeFile('Evernote.enex', enex, 'application/xml')],
    });
    expect(preview.documents).toHaveLength(1);
    expect(preview.attachments).toHaveLength(1);
    expect(preview.attachments[0]!.bytes).toBe(450 * 1024);

    // Sandbox cannot bypass user confirmation via handleSandboxCall('confirm').
    await expect(
      pipeline.handleSandboxCall(
        { action: 'confirm', previewId: preview.previewId },
        { moduleId: 'import-source-evernote', origin: 'factory' },
      ),
    ).rejects.toThrow('用户确认');

    // Cancel after preview writes ZERO files!
    const beforeSnapshot = (await adapter.refresh()).files.map((f) => f.path);
    expect(pipeline.cancel(preview.previewId)).toBe(true);
    expect(pipeline.getPreview(preview.previewId)).toBeUndefined();
    const afterSnapshot = (await adapter.refresh()).files.map((f) => f.path);
    expect(afterSnapshot).toEqual(beforeSnapshot);
    pipeline.dispose();
  });

  it('handles same-name collisions without overwriting existing workspace files', async () => {
    await adapter.createFolder('Import');
    await adapter.create('Import/Note.md', 'Original Workspace Content');

    const pipeline = createImportPipelineService({ getAdapter: () => adapter });
    const preview = await pipeline.preview({
      textFiles: [
        { path: 'Note.md', content: '# First' },
        { path: 'note.txt', content: '# Second' },
      ],
    });
    expect(preview.documents.map((d) => d.path)).toEqual(['Note.md', 'note 2.md']);

    const receipt = await pipeline.confirm(preview.previewId, {
      destination: 'new',
      folderName: 'Import',
      expectedWorkspaceId: 'demo',
    });
    expect(receipt.folder).toBe('Import 2');
    expect(receipt.paths).toEqual(['Import 2/Note.md', 'Import 2/note 2.md']);
    expect((await adapter.read('Import/Note.md')).content).toBe('Original Workspace Content');
    pipeline.dispose();
  });

  it('supports optional typeset.format both when absent (hidden) and when present (visible & applied)', async () => {
    // 1. Absent typeset provider -> checkbox hidden in ImportPanel, pipeline skips formatting cleanly.
    const pipelineWithoutTypeset = createImportPipelineService({
      getAdapter: () => adapter,
      typesetProvider: {
        isAvailable: () => false,
        format: vi.fn(async (text: string) => ({ text })),
      },
    });
    const unregAbsent = registerWorkbenchImportService(pinia, pipelineWithoutTypeset);
    const root1 = document.createElement('div');
    document.body.append(root1);
    const records1 = reactive<ImportRecord[]>([]);
    const app1 = createApp({ render: () => h(ImportPanel, { records: records1 }) });
    app1.use(pinia);
    app1.mount(root1);
    await nextTick();

    const input1 = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input1, 'files', { value: [makeFile('Doc.md', '中文English混排')] });
    input1.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[data-autp-id="import-submit-button"]')).not.toBeNull());
    expect(document.querySelector('[data-autp-id="import-option-typeset"]')).toBeNull();
    app1.unmount();
    root1.remove();
    unregAbsent();
    pipelineWithoutTypeset.dispose();

    // 2. Present typeset provider -> checkbox shown, checking it formats imported Markdown via typeset.format.
    const formatSpy = vi.fn(async (text: string) => ({
      text: text.replace(/中文English混排/g, '中文 English 混排'),
      changes: [{ from: 2, to: 2, rule: 'cjk-spacing' }],
    }));
    const pipelineWithTypeset = createImportPipelineService({
      getAdapter: () => adapter,
      commitImport: (prepared, folderName, expectedWorkspaceId, writeOptions) =>
        useWorkspaceStore().importDocuments(prepared, folderName, expectedWorkspaceId, writeOptions),
      typesetProvider: {
        isAvailable: () => true,
        format: formatSpy,
      },
    });
    const unregPresent = registerWorkbenchImportService(pinia, pipelineWithTypeset);
    const root2 = document.createElement('div');
    document.body.append(root2);
    const records2 = reactive<ImportRecord[]>([]);
    const app2 = createApp({
      render: () => h(ImportPanel, { records: records2, onCompleted: (r) => records2.push(r) }),
    });
    app2.use(pinia);
    app2.mount(root2);
    await nextTick();

    const input2 = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input2, 'files', { value: [makeFile('TypesetDoc.md', '中文English混排')] });
    input2.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('[data-autp-id="import-option-typeset"]')).not.toBeNull());

    const checkbox = document.querySelector<HTMLInputElement>('[data-autp-id="import-option-typeset"] input')!;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();

    (document.querySelector('[data-autp-id="import-submit-button"]') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(records2).toHaveLength(1));

    expect(formatSpy).toHaveBeenCalled();
    expect((await adapter.read('TypesetDoc.md')).content).toBe('中文 English 混排');

    app2.unmount();
    root2.remove();
    unregPresent();
    pipelineWithTypeset.dispose();
  });

  it('exposes preview_import (read) and run_import (write proposal) for Agent workflows', async () => {
    const pipeline = createImportPipelineService({ getAdapter: () => adapter });

    // preview_import does NOT write to workspace.
    const previewOutcome = await executeImportAssistantTool(
      pipeline,
      'preview_import',
      { files: [{ path: 'AgentNote.md', content: '# From Agent\n' }] },
      { workspaceId: 'demo', runId: 'run-1', readOnly: false },
    );
    expect(previewOutcome.kind).toBe('result');
    if (previewOutcome.kind !== 'result') throw new Error('expected preview result');
    const data = previewOutcome.data as { previewId: string; documents: { path: string }[] };
    expect(data.documents[0]!.path).toBe('AgentNote.md');
    expect((await adapter.refresh()).files.some((f) => f.path === 'AgentNote.md')).toBe(false);

    // run_import returns an extension proposal (never writes immediately).
    const runOutcome = await executeImportAssistantTool(
      pipeline,
      'run_import',
      { previewId: data.previewId, destination: 'root' },
      { workspaceId: 'demo', runId: 'run-1', readOnly: false },
    );
    expect(runOutcome.kind).toBe('proposal');
    expect((await adapter.refresh()).files.some((f) => f.path === 'AgentNote.md')).toBe(false);

    // Only after user confirms proposal does applyImportProposal write to workspace.
    if (runOutcome.kind === 'proposal') {
      const applied = await applyImportProposal(pipeline, runOutcome.proposal.extensionAction?.payload);
      expect(applied.fileId).toBe('AgentNote.md');
      expect((await adapter.read('AgentNote.md')).content).toBe('# From Agent\n');
    }
    pipeline.dispose();
  });

  it('routes simulated account import JSON through sandboxed import-source-accounts and writes after confirm', async () => {
    let pipeline!: ReturnType<typeof createImportPipelineService>;
    const sandboxHost = await createInProcessSandboxPluginHost(
      { 'import-source-accounts': activateAccounts },
      () => pipeline,
    );
    pipeline = createImportPipelineService({
      getAdapter: () => adapter,
      sandboxSourceBridge: sandboxHost.bridge,
    });
    await pipeline.refreshSandboxSources();

    // Simulated Notion API host
    const mockAccountHost: ImportAccountHost = {
      capabilities: vi.fn(async () => [{ provider: 'notion' as const, oauth: true, token: true }]),
      accounts: vi.fn(async () => []),
      connect: vi.fn(async () => ({ id: 'acct-1', provider: 'notion' as const, label: 'Simulated Notion', context: '' })),
      cancel: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
      request: vi.fn(async (_account, req) => {
        if (req.path === '/v1/search') {
          return {
            status: 200,
            body: JSON.stringify({
              results: [
                { id: 'p1', properties: { title: { type: 'title', title: [{ plain_text: 'Mock Notion Spec' }] } } },
              ],
              has_more: false,
            }),
          };
        }
        return {
          status: 200,
          body: JSON.stringify({
            results: [
              { type: 'heading_2', heading_2: { rich_text: [{ plain_text: 'Architecture' }] }, has_children: false },
              { type: 'to_do', to_do: { checked: true, rich_text: [{ plain_text: 'Sandbox JSON convert' }] }, has_children: false },
            ],
            has_more: false,
          }),
        };
      }),
    };

    const convertSpy = vi.fn(async (provider: string, payload: Record<string, unknown>) => {
      const preview = await pipeline.preview({
        sourceId: `account-${provider}`,
        accountPayload: payload as PluginJson,
      });
      const docs = preview.prepared.pages.map((p) => ({
        name: p.sourcePath.replace(/\.md$/i, ''),
        content: p.content,
      }));
      pipeline.cancel(preview.previewId);
      return { documents: docs };
    });

    const svc = createAccountImportService(mockAccountHost, { convertAccountData: convertSpy });
    const connected = await mockAccountHost.connect({
      provider: 'notion',
      label: 'Simulated Notion',
      context: '',
      token: '',
      apiKey: '',
      flowId: 'f1',
      oauth: true,
    });
    const resources = await svc.resources(connected, new AbortController().signal);
    expect(resources).toEqual([{ id: 'p1', name: 'Mock Notion Spec' }]);

    const prepared = await svc.prepare(connected, resources, new AbortController().signal, vi.fn());
    expect(convertSpy).toHaveBeenCalledOnce();
    expect(prepared.pages[0]!.content).toContain('## Architecture');
    expect(prepared.pages[0]!.content).toContain('- [x] Sandbox JSON convert');

    // Confirm write into workspace
    const receipt = await useWorkspaceStore().importDocuments(prepared, 'NotionImport', 'demo', {
      destination: 'new',
    });
    expect(receipt.paths).toEqual(['NotionImport/1-Mock Notion Spec.md']);
    expect((await adapter.read(receipt.paths[0]!)).content).toContain('Sandbox JSON convert');
    pipeline.dispose();
  });
});
