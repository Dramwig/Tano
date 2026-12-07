// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia } from 'pinia';
import { createApp, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import { resolveWorkbenchUiTreeHost } from '../runtime';
import { bindWorkbenchUiTree, type WorkbenchUiTreeBindingDeps } from './workbench-binding';

it('reads and toggles the editor mode of the addressed document across focus changes', async () => {
  const tabs = ['first', 'second'].map(id => {
    const path = id + '.md';
    return {
      id, path, blank: false, graph: false, plugins: false, calendar: false, attachmentPreview: false,
      document: { id, path, content: '', base: { content: '', hash: '', modified: 0 }, missing: false, saving: false },
    };
  });
  const pane = { kind: 'pane' as const, id: 'pane-1', activeId: 'first', tabs: tabs.map(tab => tab.id) };
  const editorModes = new Map([['first', true]]);
  const deps: WorkbenchUiTreeBindingDeps = {
    appVersion: 'test', supportsVisualFallback: false, theme: ref('dark'), sidebar: ref(true),
    navigationContext: ref('workspace'), sidebarView: ref('files'), workspaceView: ref('files'),
    workbenchCommands: ref([]), getModals: () => [], closeModal: vi.fn(), toggleSidebar: vi.fn(),
    selectContext: vi.fn(), selectWorkspaceView: vi.fn(), openSettings: vi.fn(), openCalendar: vi.fn(),
    openMarketplace: vi.fn(), paneSource: id => editorModes.get(id) ?? false,
    setPaneSource: (id, value) => { editorModes.set(id, value); },
    store: {
      workspace: { id: 'ws', name: 'Workspace', files: [] }, activePaneId: pane.id,
      get activeId() { return pane.activeId; },
      set activeId(id) { pane.activeId = id; },
      layout: pane, tabs, focusPane: vi.fn(), close: vi.fn(), flush: vi.fn(), dockTab: vi.fn(),
      resizeSplit: vi.fn(), openFile: vi.fn(), createBlankTab: vi.fn(),
    },
  };
  const pinia = createPinia();
  const app = createApp({ setup() { bindWorkbenchUiTree(deps); return () => null; } }).use(pinia);
  app.mount(document.createElement('div'));
  try {
    const host = resolveWorkbenchUiTreeHost(pinia)!;
    const inspect = (id: string) => host.inspect({ nodeId: 'tab:' + id, format: 'json', depth: 0 });
    const first = await inspect('first');
    expect(first.root?.state?.mode).toBe('source');
    const second = await inspect('second');
    expect(second.root?.state?.mode).toBe('wysiwyg');
    expect(pane.activeId).toBe('first');

    const toggle = (id: string, revision: number) => host.act(
      { nodeId: 'tab:' + id, action: 'toggle_source_mode', expectedRevision: revision }, { access: 'review' },
    );
    const focus = async (id: string) => {
      if (pane.activeId !== id) {
        const current = await inspect(id);
        const result = await host.act(
          { nodeId: 'tab:' + id, action: 'activate', expectedRevision: current.revision }, { access: 'review' },
        );
        expect(result.status).toBe('executed');
      }
      expect(pane.activeId).toBe(id);
    };
    expect((await toggle('second', second.revision)).status).toBe('executed');
    expect(editorModes.get('second')).toBe(true);
    await focus('first');
    expect((await inspect('second')).root?.state?.mode).toBe('source');
    await focus('second');
    const background = await inspect('first');
    expect(background.root?.state?.mode).toBe('source');
    expect((await toggle('first', background.revision)).status).toBe('executed');
    expect(editorModes).toEqual(new Map([['first', false], ['second', true]]));
    await focus('second');
    expect((await inspect('first')).root?.state?.mode).toBe('wysiwyg');
    const foreground = await inspect('second');
    expect(foreground.root?.state?.mode).toBe('source');
    expect((await toggle('second', foreground.revision)).status).toBe('executed');
    expect(editorModes.get('second')).toBe(false);
  } finally {
    app.unmount();
  }
});
