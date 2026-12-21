// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { useWorkbenchContributions } from '../shell/contributions/registry';
import { createPinia } from 'pinia';
import { createApp, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import { resolveWorkbenchUiTreeHost } from '../runtime';
import { bindWorkbenchUiTree, type WorkbenchUiTreeBindingDeps } from './workbench-binding';
import { createModuleAutpSubtreeProvider } from './module-roots';

function mountDocumentHost(overrides: Partial<WorkbenchUiTreeBindingDeps> = {}) {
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
  Object.assign(deps, overrides);
  const pinia = createPinia();
  const app = createApp({ setup() { bindWorkbenchUiTree(deps); return () => null; } }).use(pinia);
  app.mount(document.createElement('div'));
  return { pinia, app, editorModes, pane, deps };
}

it('reads and toggles the editor mode of the addressed document across focus changes', async () => {
  const { pinia, app, editorModes, pane } = mountDocumentHost();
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

it('withdraws a pending subtree through the live contribution registry and rebinds only the new instance', async () => {
  const { pinia, app } = mountDocumentHost();
  try {
    const host = resolveWorkbenchUiTreeHost(pinia)!;
    const registry = useWorkbenchContributions(pinia);
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    const mount = (label: string, replace: boolean) => registry.register({
      id: 'test.outline', contributions: { uiTreeProviders: [{ id: 'outline', create: () => ({
        id: 'outline', mountNodeId: 'tab:first',
        async provideChildren() {
          if (!replace) { entered(); await pending; }
          return [{ id: 'tab:first:h', kind: 'heading', label }];
        },
      }) }] },
    }, replace);
    const withdrawOld = mount('old-outline', false);
    const inspect = () => host.inspect({ nodeId: 'tab:first', format: 'json', depth: 2 });
    const read = inspect();
    await started;
    const withdrawNew = mount('new-outline', true);
    await withdrawOld();
    release();
    const output = JSON.stringify((await read).root);
    expect(output).not.toContain('old-outline');
    expect(output).toContain('new-outline');
    await withdrawNew();
    expect(JSON.stringify((await inspect()).root)).not.toContain('tab:first:h');
  } finally { app.unmount(); }
});

it.each([
  ['workspace','events','plan'],
  ['workspace','assistant','assistant'],
  ['workspace','plugin-views','plugins'],
  ['home','plan','plan'],
  ['home','view:mail','mail'],
] as const)('withdraws %s %s actions before the sidebar selection catches up', async (context, section, node) => {
  const enabled = ref(true);
  const available = () => enabled.value;
  const open = vi.fn();
  const { pinia, app } = mountDocumentHost({
    navigationContext: ref(context), sidebarView: ref(section), workspaceView: ref(section),
    showPlan: available, planAvailable: available, assistantAvailable: available,
    showPlugins: available, mailEnabled: available, openCalendar: open, openMail: open,
    selectWorkspaceView: open, selectModule: open,
  });
  try {
    const host = resolveWorkbenchUiTreeHost(pinia)!;
    const inspect = () => host.inspect({ nodeId: 'workbench', format: 'json', depth: 8 });
    const before = await inspect();
    expect(JSON.stringify(before.root)).toContain('"sidebar:' + node + '"');
    enabled.value = false;
    const after = await inspect();
    const json = JSON.stringify(after.root);
    expect(json).not.toContain('"sidebar:' + node + '"');
    expect(json).not.toContain('"sidebar:nav:' + section + '"');
    expect(json).not.toContain('open_calendar');
    expect(after.revision).toBeGreaterThan(before.revision);
    const forced = await host.act({
      nodeId: 'sidebar', action: 'switch_section', args: { section }, expectedRevision: after.revision,
    }, { access: 'review' });
    expect(open).not.toHaveBeenCalled();
    expect(forced.status).not.toBe('executed');
    enabled.value = true;
    const restored = await inspect();
    expect(JSON.stringify(restored.root)).toContain('"sidebar:' + node + '"');
    expect(restored.revision).toBeGreaterThan(after.revision);
    await host.act({ nodeId: 'workbench', action: 'open_calendar', expectedRevision: before.revision }, { access: 'review' });
    expect(open).not.toHaveBeenCalled();
  } finally { app.unmount(); }
});

it.each(['calendar', 'mail'] as const)('withdraws a retained home %s selection', async kind => {
  const enabled = ref(true);
  const { pinia, app, deps, pane } = mountDocumentHost({
    navigationContext: ref('home'), mailEnabled: () => enabled.value, planAvailable: () => enabled.value,
    getHomePage: () => ({ kind, id: kind, label: kind }), selectCalendarMode: vi.fn(),
  });
  try {
    deps.store.workspace = null;
    deps.store.tabs = [];
    pane.tabs = [];
    pane.activeId = '';
    const host = resolveWorkbenchUiTreeHost(pinia)!;
    const inspect = async () => JSON.stringify((await host.inspect({ format: 'json', depth: 8 })).root);
    expect(await inspect()).toContain('"home:' + kind + '"');
    enabled.value = false;
    expect(await inspect()).not.toContain('"home:' + kind + '"');
    enabled.value = true;
    expect(await inspect()).toContain('"home:' + kind + '"');
  } finally { app.unmount(); }
});

it('keeps a stale calendar tab closable without its contributed operation', async () => {
  const enabled = ref(true);
  const { pinia, app, deps } = mountDocumentHost({
    planAvailable: () => enabled.value, selectCalendarMode: vi.fn(),
  });
  try {
    deps.store.tabs = deps.store.tabs.map(tab => ({ ...tab, calendar: true, document: undefined }));
    const host = resolveWorkbenchUiTreeHost(pinia)!;
    const inspect = async () => JSON.stringify((await host.inspect({ nodeId: 'tab:first', format: 'json', depth: 0 })).root);
    expect(await inspect()).toContain('set_calendar_mode');
    enabled.value = false;
    expect(await inspect()).not.toContain('set_calendar_mode');
    expect(await inspect()).toContain('"close"');
  } finally { app.unmount(); }
});

it('retains the displayed plan when only its workspace switch is hidden', async () => {
  const { pinia, app } = mountDocumentHost({
    workspaceView: ref('events'), planAvailable: () => true, showPlan: () => false,
  });
  try {
    const host = resolveWorkbenchUiTreeHost(pinia)!;
    const json = JSON.stringify((await host.inspect({ format: 'json', depth: 8 })).root);
    expect(json).toContain('"sidebar:plan"');
    expect(json).not.toContain('"sidebar:nav:events"');
  } finally { app.unmount(); }
});

it('exposes stable module:<id> AUTP subtree roots for registered modules in the live host', async () => {
  const { pinia, app } = mountDocumentHost();
  try {
    const host = resolveWorkbenchUiTreeHost(pinia)!;
    const detach = host.registerProvider(
      createModuleAutpSubtreeProvider({
        moduleId: 'board.kanban',
        provideNodes: () => [
          { id: 'module:board.kanban/card-1', kind: 'card', label: '任务 A', actions: [] },
        ],
      }),
    );
    try {
      const res = await host.inspect({ nodeId: 'module:board.kanban', format: 'json' });
      expect(res.root?.id).toBe('module:board.kanban');
      expect(res.root?.children?.[0]?.id).toBe('module:board.kanban/card-1');
    } finally {
      detach();
    }
  } finally { app.unmount(); }
});
