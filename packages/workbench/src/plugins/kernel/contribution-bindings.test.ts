// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  TANO_DECLARATIVE_CAPABILITIES,
  parsePluginPackage,
  type ExecutablePluginManifest,
  type PluginPackage,
  type Workspace,
} from '@tano.page/protocol';
import { PluginPackageCache } from '../catalog/packages';
import { PluginExecutionHost, type PluginRuntimeState } from '../host';
import { mountOverlayKernelView } from '../../kernel-host/kernel/view-host';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makeRichPlugin(version: string, viewTitle: string): PluginPackage {
  const manifest: ExecutablePluginManifest = {
    manifestVersion: 2,
    apiVersion: 1,
    id: 'rich-contrib',
    name: `富贡献插件 ${version}`,
    version,
    description: 'Verifies start/stop, hot-reload, and rollback contribution lifecycle',
    objectTypes: [],
    relationTypes: [],
    permissions: ['documents.read', 'ui'],
    networkOrigins: [],
    nativeCommands: [],
    commands: [{ id: 'open', label: `打开 ${viewTitle}` }],
    views: [{ id: 'board', label: viewTitle, location: 'tab' }],
    codeBlockRenderers: [{ languages: ['rich'], view: 'board', height: 240 }],
    assistantTools: [
      {
        name: 'inspect_board',
        label: '检查看板',
        description: 'Reads board state',
        effect: 'read',
        parameters: { type: 'object', properties: {} },
      },
    ],
    assistantContextProviders: [{ id: 'summary', label: '看板摘要', description: 'Summary' }],
  };
  return parsePluginPackage(
    JSON.stringify({
      packageVersion: 1,
      manifest,
      source: `// version ${version}`,
      ui: {
        board: {
          html: `<div>${viewTitle}</div>`,
          css: '.b { color: inherit; }',
          source: 'void 0',
        },
      },
    }),
  );
}

describe('M6b Step C: declarative contribution disposers & overlay view lifecycle', () => {
  it('binds declarative contributions on start, updates cleanly on hot-reload/upgrade, restores on rollback, and clears everything on stop/unload', async () => {
    const storage = createMemoryStorage();
    const cache = new PluginPackageCache(storage);
    const v1 = makeRichPlugin('1.0.0', 'V1 看板');
    const v2 = makeRichPlugin('2.0.0', 'V2 看板');
    const h1 = await cache.put(v1);
    const h2 = await cache.put(v2);

    const workspace: Workspace = { id: 'ws-contrib', name: 'WS', path: '/ws', files: [] };
    let latestReceive: ((msg: unknown) => void) | undefined;
    const sent: Array<Record<string, unknown>> = [];
    let states: PluginRuntimeState[] = [];

    const host = new PluginExecutionHost(
      { call: async () => null },
      (next) => {
        states = next;
      },
      { host: { coreVersion: '0.19.0', platform: 'web' } },
      storage,
      (_source, receive) => {
        latestReceive = receive;
        return { send: (msg) => sent.push(msg as Record<string, unknown>), dispose: vi.fn() };
      },
    );

    // 1. Start v1 -> declarative bindings active + runtime dynamic contributions populated
    host.sync(workspace, [
      {
        manifest: v1.manifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: v1.manifest, integrity: h1, mode: 'recommended', settings: {} },
      },
    ]);
    await vi.waitFor(() => expect(latestReceive).toBeDefined());
    latestReceive!({ type: 'ready' });
    expect(states[0]?.status).toBe('running');

    const boundCapsV1 = host.activeDeclarativeBindings('rich-contrib').map((b) => b.capability);
    expect(boundCapsV1).toEqual(
      expect.arrayContaining([
        TANO_DECLARATIVE_CAPABILITIES.commands,
        TANO_DECLARATIVE_CAPABILITIES.views,
        TANO_DECLARATIVE_CAPABILITIES.codeBlockRenderers,
        TANO_DECLARATIVE_CAPABILITIES.assistantExtensions,
      ]),
    );

    const callRpc = async (id: number, method: string, params: Record<string, unknown>) => {
      latestReceive!({ type: 'call', id, method, params });
      await vi.waitFor(() => expect(sent.some((m) => m.type === 'result' && m.id === id)).toBe(true));
      expect(sent.find((m) => m.type === 'result' && m.id === id)!.error).toBeUndefined();
    };

    await callRpc(1, 'commands.register', { id: 'open' });
    await callRpc(2, 'views.setHeader', { id: 'board', header: { title: 'V1 标题', actions: [] } });
    await callRpc(3, 'views.renderCustom', { id: 'board', state: { rev: 1 } });
    await callRpc(4, 'ui.setStatusBar', { item: { id: 'sb', text: 'V1 状态' } });
    await callRpc(5, 'editor.setDecorations', {
      fileId: 'doc-1',
      decorations: [{ id: 'd1', from: 0, to: 4, badge: 'V1' }],
    });
    await callRpc(6, 'assistant.registerTool', { name: 'inspect_board' });
    await callRpc(7, 'assistant.registerContextProvider', { id: 'summary' });

    expect(states[0]?.commands.map((c) => c.label)).toEqual(['打开 V1 看板']);
    expect(states[0]?.views[0]?.header?.title).toBe('V1 标题');
    expect(states[0]?.views[0]?.custom?.state).toEqual({ rev: 1 });
    expect(states[0]?.statusBar?.[0]?.text).toBe('V1 状态');
    expect(states[0]?.decorations?.['doc-1']?.[0]?.badge).toBe('V1');
    expect(states[0]?.assistantTools?.map((t) => t.name)).toEqual(['inspect_board']);
    expect(states[0]?.assistantContextProviders?.map((p) => p.id)).toEqual(['summary']);
    expect(states[0]?.uiBundles?.board?.html).toContain('V1 看板');

    // 2. Hot-reload / upgrade to v2 -> old v1 contributions cleared via disposers, v2 appears cleanly
    latestReceive = undefined;
    sent.length = 0;
    host.sync(workspace, [
      {
        manifest: v2.manifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: v2.manifest, integrity: h2, mode: 'recommended', settings: {} },
      },
    ]);
    await vi.waitFor(() => expect(latestReceive).toBeDefined());
    latestReceive!({ type: 'ready' });
    await callRpc(1, 'commands.register', { id: 'open' });
    await callRpc(2, 'views.setHeader', { id: 'board', header: { title: 'V2 标题', actions: [] } });
    await callRpc(3, 'views.renderCustom', { id: 'board', state: { rev: 2 } });
    expect(states[0]?.commands.map((c) => c.label)).toEqual(['打开 V2 看板']);
    expect(states[0]?.views[0]?.header?.title).toBe('V2 标题');
    expect(states[0]?.views[0]?.custom?.state).toEqual({ rev: 2 });
    expect(states[0]?.statusBar).toEqual([]);
    expect(states[0]?.decorations).toBeUndefined();
    expect(states[0]?.uiBundles?.board?.html).toContain('V2 看板');

    // 3. Rollback to v1 -> v2 disposers run, v1 UI & contributions cleanly return
    latestReceive = undefined;
    sent.length = 0;
    host.sync(workspace, [
      {
        manifest: v1.manifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        rule: { manifest: v1.manifest, integrity: h1, mode: 'recommended', settings: {} },
      },
    ]);
    await vi.waitFor(() => expect(latestReceive).toBeDefined());
    latestReceive!({ type: 'ready' });
    await callRpc(1, 'commands.register', { id: 'open' });
    await callRpc(2, 'views.renderCustom', { id: 'board', state: { rev: 1 } });
    expect(states[0]?.commands.map((c) => c.label)).toEqual(['打开 V1 看板']);
    expect(states[0]?.uiBundles?.board?.html).toContain('V1 看板');

    // 4. Stop / disable -> all declarative bindings & dynamic UI contributions disappear
    host.sync(workspace, []);
    await vi.waitFor(() => expect(host.activeDeclarativeBindings('rich-contrib')).toEqual([]));
    expect(states).toEqual([]);

    host.dispose();
  });

  it('mounts plugin custom UI inside kernel sandbox overlay when .app-shell exists and suspends pointer events during drags', () => {
    document.body.innerHTML = '<div id="app"><div class="app-shell"><div class="anchor"></div></div></div>';
    const anchor = document.querySelector<HTMLElement>('.anchor')!;
    const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: undefined };
    const peer = { close: vi.fn() };
    vi.stubGlobal('MessageChannel', class { port1 = port; port2 = peer; });
    try {
      const view = mountOverlayKernelView(
        anchor,
        { html: '<p>Overlay UI</p>', css: '', source: 'void 0' },
        { ready: true },
        async () => {},
        () => {},
        undefined,
        { overlayId: 'plugin-view:demo:board:1', title: 'demo:board' },
      );

      const overlayEl = document.querySelector<HTMLElement>('[data-sandbox-tab-overlay="plugin-view:demo:board:1"]');
      expect(overlayEl).not.toBeNull();
      expect(overlayEl!.querySelector('iframe[title="插件界面隔离容器"]')).not.toBeNull();
      expect(anchor.dataset.sandboxTabAnchor).toBe('plugin-view:demo:board:1');
      expect(anchor.style.isolation).toBe('isolate');

      // Dragging suspends iframe pointer-events so tab/split drags are never swallowed
      document.dispatchEvent(new Event('dragstart', { bubbles: true }));
      expect(overlayEl!.hasAttribute('data-drag-suspended')).toBe(true);
      expect(overlayEl!.style.pointerEvents).toBe('none');

      window.dispatchEvent(new Event('dragend'));
      expect(overlayEl!.hasAttribute('data-drag-suspended')).toBe(false);

      view.dispose();
      expect(document.querySelector('[data-sandbox-tab-overlay="plugin-view:demo:board:1"]')).toBeNull();
      expect(document.querySelector('iframe[title="插件界面隔离容器"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      document.body.innerHTML = '';
    }
  });
});
