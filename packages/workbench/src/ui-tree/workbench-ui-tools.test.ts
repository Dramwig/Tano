// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import type { WorkspaceLayout } from '@tano.page/protocol';
import { buildAssistantPluginBridge } from '@tano.page/distro-docs/assistant/agents/plugin-bridge-builder';
import { registerWorkbenchUiTreeCaptureHandler, registerWorkbenchUiTreeHost } from '../runtime';
import {
  createWorkbenchShellProvider,
  WorkbenchUiTreeHost,
  type WorkbenchUiTabSnapshot,
} from './index';

let pinia: ReturnType<typeof createPinia> | undefined;

afterEach(() => {
  if (pinia) {
    disposePinia(pinia);
    pinia = undefined;
  }
});

function setupBridgeTest(options: { eagerUiTree: boolean; withCapture: boolean; supportsImageAttachments: boolean }) {
  pinia = createPinia();
  setActivePinia(pinia);

  let sidebarOpen = true;
  let activeTabId = 'doc-1';
  const layout: WorkspaceLayout = {
    kind: 'pane',
    id: 'p1',
    tabs: ['doc-1', 'doc-2'],
    activeId: 'doc-1',
  };
  const tabs = new Map<string, WorkbenchUiTabSnapshot>([
    ['doc-1', { id: 'doc-1', label: '文档A.md', kind: 'document', path: '文档A.md', dirty: false, sourceMode: false, active: true }],
    ['doc-2', { id: 'doc-2', label: '文档B.md', kind: 'document', path: '文档B.md', dirty: false, sourceMode: false, active: false }],
  ]);

  const provider = createWorkbenchShellProvider({
    hostVersion: '0.18.0',
    supportsVisualFallback: true,
    getState: () => ({
      context: 'workspace',
      theme: 'light',
      sidebarOpen,
      sidebarSection: 'files',
      workspaceId: 'ws-test',
      workspaceName: '测试工作区',
      workspaceReadOnly: false,
      activePaneId: 'p1',
      activeTabId,
      layout,
      tabs,
      modals: [],
      commands: [],
      files: [],
    }),
    selectContext: vi.fn(),
    toggleSidebar: (open) => { sidebarOpen = open ?? !sidebarOpen; },
    selectSidebarSection: vi.fn(),
    openSettings: vi.fn(),
    openCalendar: vi.fn(),
    openMarketplace: vi.fn(),
    focusPane: vi.fn(),
    activateTab: (id) => { activeTabId = id; },
    closeTab: vi.fn(),
    saveTab: vi.fn(),
    setTabSourceMode: vi.fn(),
    dockTab: vi.fn(),
    resizeSplit: vi.fn(),
    openFile: vi.fn(),
    createBlankTab: vi.fn(),
    closeModal: vi.fn(),
  });

  const host = new WorkbenchUiTreeHost(provider);
  registerWorkbenchUiTreeHost(pinia, host);

  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  if (options.withCapture) {
    registerWorkbenchUiTreeCaptureHandler(pinia, async () => ({
      mime: 'image/png',
      base64: pngBase64,
      width: 640,
      height: 480,
      redacted: true,
    }));
  }

  const built = buildAssistantPluginBridge({
    runtime: { native: true, mobile: false, adapter: { mode: 'desktop' } } as never,
    workspace: {
      workspace: { id: 'ws-test', path: '/tmp/ws-test', readOnly: false, files: [] },
      installedPlugins: [],
      pluginRuntime: [],
    } as never,
    expected: { id: 'ws-test', path: '/tmp/ws-test' },
    runId: 'run-1',
    inline: false,
    background: false,
    eagerUiTree: options.eagerUiTree,
    supportsImageAttachments: options.supportsImageAttachments,
  });

  return { built, pngBase64, getSidebarOpen: () => sidebarOpen };
}

describe('workbench_ui 4 tools integration (ui_inspect / ui_query / ui_act / ui_capture)', () => {
  it('exposes all 4 tools in deferred workbench_ui group and returns valid PNG image attachment via ui_capture', async () => {
    const { built, pngBase64, getSidebarOpen } = setupBridgeTest({
      eagerUiTree: false,
      withCapture: true,
      supportsImageAttachments: true,
    });

    const group = built.deferredToolGroups.find(g => g.id === 'workbench_ui');
    expect(group).toBeDefined();
    expect(group!.tools.map(t => t.function.name)).toEqual([
      'ui_inspect',
      'ui_query',
      'ui_act',
      'ui_visual_state',
      'ui_capture',
    ]);
    expect(built.pluginBridge).toBeDefined();
    const signal = new AbortController().signal;

    // 1. ui_inspect
    const inspectOut = await built.pluginBridge!.executeTool(
      { id: 'c1', type: 'function', function: { name: 'ui_inspect', arguments: JSON.stringify({ format: 'compact' }) } },
      signal,
    );
    expect(inspectOut.kind).toBe('result');
    if (inspectOut.kind !== 'result') return;
    const inspectData = inspectOut.data as { revision: number; compact: string };
    expect(inspectData.compact).toContain('document_tab#tab:doc-1 "文档A.md"');

    // 2. ui_query
    const queryOut = await built.pluginBridge!.executeTool(
      { id: 'c2', type: 'function', function: { name: 'ui_query', arguments: JSON.stringify({ kind: 'document_tab', labelContains: '文档B' }) } },
      signal,
    );
    expect(queryOut.kind).toBe('result');
    if (queryOut.kind !== 'result') return;
    expect((queryOut.data as { matches: { id: string }[] }).matches.map(m => m.id)).toEqual(['tab:doc-2']);

    // 3. ui_act
    const actOut = await built.pluginBridge!.executeTool(
      {
        id: 'c3',
        type: 'function',
        function: {
          name: 'ui_act',
          arguments: JSON.stringify({ nodeId: 'workbench', action: 'toggle_sidebar', expectedRevision: inspectData.revision }),
        },
      },
      signal,
    );
    expect(actOut.kind).toBe('result');
    expect(getSidebarOpen()).toBe(false);
    if (actOut.kind !== 'result') return;
    const actData = actOut.data as { ok: boolean; revision: number; diff: { updatedIds: string[] } };
    expect(actData.ok).toBe(true);
    expect(actData.diff.updatedIds).toContain('workbench');
    expect(actData.diff.updatedIds).toContain('sidebar');

    // 4. ui_visual_state (global and node-scoped)
    const visualOut = await built.pluginBridge!.executeTool(
      {
        id: 'c3b',
        type: 'function',
        function: {
          name: 'ui_visual_state',
          arguments: JSON.stringify({ nodeId: 'sidebar', expectedRevision: actData.revision }),
        },
      },
      signal,
    );
    expect(visualOut.kind).toBe('result');
    if (visualOut.kind !== 'result') return;
    expect(visualOut.data).toMatchObject({ ok: true, nodeId: 'sidebar', kind: 'sidebar' });

    // 5. ui_capture returns image attachment with valid PNG signature (works for any node, even without visualFallback)
    const capOut = await built.pluginBridge!.executeTool(
      {
        id: 'c4',
        type: 'function',
        function: {
          name: 'ui_capture',
          arguments: JSON.stringify({ nodeId: 'tab:doc-1', expectedRevision: actData.revision, maxDimension: 1200 }),
        },
      },
      signal,
    );
    expect(capOut.kind).toBe('result');
    if (capOut.kind !== 'result') return;
    expect(capOut.data).toMatchObject({ ok: true, nodeId: 'tab:doc-1', width: 640, height: 480, redacted: true });
    expect(capOut.attachments).toHaveLength(1);
    expect(capOut.attachments?.[0]).toEqual({
      name: 'autp-tab_doc-1.png',
      mime: 'image/png',
      data: pngBase64,
    });
    const headerHex = Buffer.from(capOut.attachments![0]!.data, 'base64').subarray(0, 8).toString('hex');
    expect(headerHex).toBe('89504e470d0a1a0a');
  });

  it('places all 5 tools in eagerTools when eagerUiTree=true and hides ui_capture when model lacks image support', () => {
    const { built: eager } = setupBridgeTest({
      eagerUiTree: true,
      withCapture: true,
      supportsImageAttachments: true,
    });
    expect(eager.deferredToolGroups.some(g => g.id === 'workbench_ui')).toBe(false);
    expect(eager.pluginBridge?.tools.map(t => t.function.name)).toEqual([
      'ui_inspect',
      'ui_query',
      'ui_act',
      'ui_visual_state',
      'ui_capture',
    ]);

    const { built: textOnly } = setupBridgeTest({
      eagerUiTree: true,
      withCapture: true,
      supportsImageAttachments: false,
    });
    expect(textOnly.pluginBridge?.tools.map(t => t.function.name)).toEqual([
      'ui_inspect',
      'ui_query',
      'ui_act',
      'ui_visual_state',
    ]);
  });
});
