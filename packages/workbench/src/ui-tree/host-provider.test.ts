// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceLayout } from '@tano.page/protocol';
import { dockLayout } from '../shells/workbench/layout/pane-layout';
import {
  applyUiTreeProposal,
  createWorkbenchShellProvider,
  executeUiTreeAssistantTool,
  UI_TREE_EXTENSION_NAMESPACE,
  WorkbenchUiTreeHost,
  type WorkbenchUiTabSnapshot,
} from './index';

function createFixtureHost() {
  let context: 'home' | 'workspace' = 'workspace';
  let sidebarOpen = true;
  let sidebarSection = 'files';
  let activePaneId = 'p1';
  let activeTabId = 'doc-1';
  let layout: WorkspaceLayout = {
    kind: 'pane',
    id: 'p1',
    tabs: ['doc-1', 'doc-2'],
    activeId: 'doc-1',
  };
  const tabs = new Map<string, WorkbenchUiTabSnapshot>([
    ['doc-1', { id: 'doc-1', label: '架构设计.md', kind: 'document', path: '架构设计.md', dirty: true, sourceMode: false, active: true }],
    ['doc-2', { id: 'doc-2', label: '计划.md', kind: 'document', path: '计划.md', dirty: false, sourceMode: false, active: false }],
  ]);

  const closeSpy = vi.fn((tabId: string) => {
    tabs.delete(tabId);
    if (layout.kind === 'pane') {
      layout = { ...layout, tabs: layout.tabs.filter(id => id !== tabId) };
    }
  });

  const provider = createWorkbenchShellProvider({
    hostVersion: '0.18.0',
    supportsVisualFallback: true,
    getState: () => ({
      context,
      theme: 'dark',
      sidebarOpen,
      sidebarSection,
      workspaceId: 'ws-1',
      workspaceName: '测试工作区',
      workspaceReadOnly: false,
      activePaneId,
      activeTabId,
      layout,
      tabs,
      modals: [],
      commands: [{ id: 'demo.ping', label: '测试命令', category: '工具', run: vi.fn() }],
      files: [],
    }),
    selectContext: (next) => { context = next; },
    toggleSidebar: (open) => { sidebarOpen = open ?? !sidebarOpen; },
    selectSidebarSection: (sec) => { sidebarSection = sec; },
    openSettings: vi.fn(),
    openCalendar: vi.fn(),
    openMarketplace: vi.fn(),
    focusPane: (paneId) => { activePaneId = paneId; },
    activateTab: (tabId) => { activeTabId = tabId; },
    closeTab: closeSpy,
    saveTab: (tabId) => {
      const current = tabs.get(tabId);
      if (current) tabs.set(tabId, { ...current, dirty: false });
    },
    setTabSourceMode: (tabId, source) => {
      const current = tabs.get(tabId);
      if (current) tabs.set(tabId, { ...current, sourceMode: source });
    },
    dockTab: (tabId, paneId, side) => {
      layout = dockLayout(layout, tabId, { paneId, side });
    },
    resizeSplit: (splitId, ratio) => {
      if (layout.kind === 'split' && layout.id === splitId) {
        layout = { ...layout, ratio };
      }
    },
    openFile: vi.fn(),
    createBlankTab: () => 'blank:1',
    closeModal: vi.fn(),
  });

  return { host: new WorkbenchUiTreeHost(provider), closeSpy, getLayout: () => layout };
}

describe('WorkbenchUiTreeHost & shell provider (AUTP)', () => {
  it('inspects compact tree, executes reversible actions by ref, and returns diff', async () => {
    const { host, getLayout } = createFixtureHost();
    const snap = await host.inspect({ format: 'compact', depth: 6 });
    expect(snap.compact).toContain('# AUTP/0.1 rev=1 focus=tab:doc-1');
    expect(snap.compact).toContain('document_tab#tab:doc-1 "架构设计.md"');
    expect(snap.compact).toContain('close!confirm');
    expect(snap.compact).toContain('*visual');

    // Toggle source mode on doc-1
    const toggleRes = await host.act(
      { nodeId: 'tab:doc-1', action: 'toggle_source_mode', expectedRevision: snap.revision },
      { access: 'review' },
    );
    expect(toggleRes.ok).toBe(true);
    expect(toggleRes.status).toBe('executed');
    expect(toggleRes.revision).toBe(2);
    expect(toggleRes.diff?.updatedIds).toContain('tab:doc-1');
    expect(toggleRes.updatedCompact).toContain('mode=source');

    // Stale revision is rejected safely
    const staleRes = await host.act(
      { nodeId: 'tab:doc-1', action: 'split_right', expectedRevision: 1 },
      { access: 'review' },
    );
    expect(staleRes.ok).toBe(false);
    expect(staleRes.code).toBe('stale_revision');

    // Split doc-2 to the right
    const splitRes = await host.act(
      { nodeId: 'tab:doc-2', action: 'split_right', expectedRevision: toggleRes.revision },
      { access: 'review' },
    );
    expect(splitRes.ok).toBe(true);
    expect(getLayout().kind).toBe('split');
  });

  it('stages a confirmation card proposal for dirty tab close and executes upon approval', async () => {
    const { host, closeSpy } = createFixtureHost();
    const res = await executeUiTreeAssistantTool({
      host,
      toolName: 'ui_act',
      args: { nodeId: 'tab:doc-1', action: 'close', reason: '关闭草稿标签' },
      workspaceId: 'ws-1',
      runId: 'run-1',
      readOnly: false,
    });
    expect(res.kind).toBe('proposal');
    if (res.kind !== 'proposal') return;
    expect(res.proposal.kind).toBe('extension');
    expect(res.proposal.extensionAction?.namespace).toBe(UI_TREE_EXTENSION_NAMESPACE);
    expect(closeSpy).not.toHaveBeenCalled();

    // User clicks Apply on confirmation card
    const applied = await applyUiTreeProposal(host, res.proposal);
    expect(closeSpy).toHaveBeenCalledWith('doc-1');
    expect(applied.hash).toMatch(/^ui-rev-/);
  });

  it('enforces read-only access and supports query + composable subtree providers', async () => {
    const { host } = createFixtureHost();
    const denied = await host.act({ nodeId: 'workbench', action: 'toggle_sidebar' }, { access: 'read' });
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe('access_denied');

    const queried = await host.query({ kind: 'document_tab', labelContains: '计划' });
    expect(queried.matches.map(m => m.id)).toEqual(['tab:doc-2']);

    // Composable Layer 3 mount point
    const unregister = host.registerProvider({
      id: 'test-outline',
      mountNodeId: 'tab:doc-1',
      provideChildren: () => [{ id: 'tab:doc-1:h1', kind: 'heading', label: '1. 背景' }],
    });
    const overview = await host.inspect({ format: 'json', depth: 6 });
    expect(JSON.stringify(overview.root)).toContain('"hasMore":true');

    const drilled = await host.inspect({ nodeId: 'tab:doc-1', format: 'compact', depth: 2 });
    expect(drilled.compact).toContain('heading#tab:doc-1:h1 "1. 背景"');
    unregister();
  });

  it('does not redirect an earlier short ref when a second client drills into a sibling', async () => {
    const { host } = createFixtureHost();
    const first = await host.inspect({ nodeId: 'tab:doc-1', format: 'json' });
    const next = await host.inspect({ nodeId: 'tab:doc-2', format: 'json' });
    expect(next.revision).toBe(first.revision);
    const result = await host.act({
      nodeId: first.root!.ref!, action: 'toggle_source_mode', expectedRevision: first.revision,
    }, { access: 'review' });
    expect(result.ok).toBe(true);
    expect(result.nodeId).toBe('tab:doc-1');
    expect(result.diff?.updatedIds).not.toContain('tab:doc-2');
    expect(next.root?.ref).not.toBe(first.root?.ref);
  });

  it('keeps query, lazy expansion, shallow views and direct inspection on the same ref mapping', async () => {
    const { host } = createFixtureHost();
    const remove = host.registerProvider({
      id: 'outline', mountNodeId: 'tab:doc-1',
      provideChildren: () => [{ id: 'tab:doc-1:h', kind: 'heading', label: '当前标题' }],
    });
    const found = await host.query({ kind: 'heading', labelContains: '当前标题' });
    const ref = found.matches[0].ref!;
    await host.inspect({ depth: 0 });
    const byRef = await host.inspect({ nodeId: ref, format: 'json' });
    expect(byRef.root?.id).toBe('tab:doc-1:h');
    expect(byRef.root?.ref).toBe(ref);
    const direct = await host.inspect({ nodeId: 'tab:doc-1:h', format: 'json' });
    expect(direct.root?.ref).toBe(ref);
    expect(direct.revision).toBe(found.revision);
    remove();
    const action = await host.act({ nodeId: ref, action: 'activate', expectedRevision: found.revision }, { access: 'review' });
    expect(action.code).toBe('stale_revision');
  });

  it('drops capture and visual results when the UI revision changes without replacing the handler', async () => {
    const { host } = createFixtureHost();
    host.setCaptureHandler(async () => {
      await Promise.resolve();
      host.bumpRevision();
      return { mime: 'image/png', base64: 'obsolete', width: 1, height: 1 };
    });
    host.setVisualStateProvider(async () => {
      await Promise.resolve();
      host.bumpRevision();
      return { label: 'obsolete' };
    });
    const first = await host.inspect({ nodeId: 'tab:doc-1', format: 'json' });
    const image = await host.capture({ nodeId: first.root!.ref!, expectedRevision: first.revision });
    const state = await host.visualState({ nodeId: 'tab:doc-1' });
    expect([image.code, state.code]).toEqual(['stale_revision', 'stale_revision']);
    expect(image.base64).toBeUndefined();
    expect(state.data).toBeUndefined();
  });

  it('refreshes a lazy query once on a concurrent revision change, then fails closed under churn', async () => {
    const { host } = createFixtureHost();
    let reads = 0;
    host.registerProvider({
      id: 'changing', mountNodeId: 'tab:doc-1',
      async provideChildren() {
        const step = ++reads;
        await Promise.resolve();
        if (step !== 2) host.bumpRevision();
        return [{ id: 'tab:doc-1:lazy', kind: 'heading' as const, label: 'read-' + step }];
      },
    });
    const query = await host.query({ kind: 'heading' });
    expect(query.matches.map(m => m.label)).toEqual(['read-2']);
    expect(query.revision).toBe(host.getRevision());
    await expect(host.inspect({ nodeId: 'tab:doc-1', format: 'json' })).rejects.toMatchObject({ code: 'stale_revision' });
    expect(reads).toBe(4);
  });

  it('does not stamp a pending base tree with a newer revision or retry an operation', async () => {
    let builds = 0;
    let change = true;
    const executeAction = vi.fn();
    const host = new WorkbenchUiTreeHost({
      buildRoot() {
        const label = 'build-' + ++builds;
        if (change) {
          change = false;
          queueMicrotask(() => host.bumpRevision());
        }
        return { root: { id: 'base', kind: 'button', label,
          actions: [{ name: 'activate', description: '选择', risk: 'reversible' }] } };
      },
      executeAction,
    });
    const snapshot = await host.inspect({ format: 'json' });
    expect(snapshot.root?.label).toBe('build-2');
    expect(snapshot.revision).toBe(host.getRevision());
    change = true;
    const result = await host.act({ nodeId: 'base', action: 'activate' }, { access: 'review' });
    expect(result.code).toBe('stale_revision');
    expect(executeAction).not.toHaveBeenCalled();
    expect(builds).toBe(3);
  });

  it('expires refs before recycling their bounded namespace and signals a truncated upstream index', async () => {
    const { host } = createFixtureHost();
    let batch = 0;
    host.registerProvider({
      id: 'long-list', mountNodeId: 'tab:doc-1',
      provideChildren: () => Array.from({ length: 510 }, (_, index) => ({
        id: 'tab:doc-1:item-' + batch + '-' + index,
        kind: 'heading' as const, label: 'entry-' + index,
      })),
    });
    const first = await host.query({ labelContains: 'entry-0' });
    expect(first.matches.length).toBe(1);
    expect(first.truncated).toBe(true);
    batch++;
    const second = await host.query({ labelContains: 'entry-0' });
    expect(second.matches[0].ref).not.toBe(first.matches[0].ref);
    batch++;
    const third = await host.query({ labelContains: 'entry-0' });
    expect(third.revision).toBeGreaterThan(first.revision);
    const old = await host.visualState({ nodeId: first.matches[0].ref, expectedRevision: first.revision });
    expect(old.code).toBe('stale_revision');
  });

  it('discards children returned after provider withdrawal, including pending errors', async () => {
    for (const fail of [false, true]) {
      const { host } = createFixtureHost();
      const remove = host.registerProvider({
        id: 'outline', mountNodeId: 'tab:doc-1',
        async provideChildren() {
          await Promise.resolve();
          remove();
          if (fail) throw new Error('retired-provider');
          return [{ id: 'tab:doc-1:retired-provider', kind: 'heading' as const, label: 'old' }];
        },
      });
      const view = await host.inspect({ nodeId: 'tab:doc-1', format: 'json' });
      expect(JSON.stringify(view.root)).not.toContain('retired-provider');
    }
  });

  it('never dispatches an action inspected on a retired provider to its replacement', async () => {
    const { host } = createFixtureHost();
    const route = { id: 'outline', mountNodeId: 'tab:doc-1' };
    const executeAction = vi.fn();
    const children = () => [{ id: 'tab:doc-1:h', kind: 'heading' as const, label: 'current',
      actions: [{ name: 'activate', description: '定位', risk: 'reversible' as const }] }];
    host.registerProvider({
      ...route, async provideChildren() {
        await Promise.resolve();
        host.registerProvider({ ...route, provideChildren: children, executeAction });
        return children();
      },
    });
    const request = { nodeId: 'tab:doc-1:h', action: 'activate' };
    const result = await host.act(request, { access: 'review' });
    expect(executeAction).not.toHaveBeenCalled();
    expect(result.code).toBe('stale_revision');
    expect((await host.act(request, { access: 'review' })).ok).toBe(true);
    expect(executeAction).toHaveBeenCalledTimes(1);
  });

  it('does not expose late screenshots or visual state after revocation', async () => {
    const { host } = createFixtureHost();
    const remove = host.setCaptureHandler(async () => {
      remove();
      return { mime: 'image/png', base64: 'retired', width: 1, height: 1, redacted: true };
    });
    const response = await host.capture({ nodeId: 'tab:doc-1' });
    expect(response.code).toBe('stale_revision');
    expect(response.base64).toBeUndefined();
    const stop = host.setVisualStateProvider(async () => {
      stop();
      return { label: 'retired' };
    });
    const state = await host.visualState();
    expect(state.code).toBe('stale_revision');
    expect(state.data).toBeUndefined();
  });

  it('invalidates old visual handlers and discards exceptions after withdrawal', async () => {
    const { host } = createFixtureHost();
    const capture = vi.fn(async () => { throw new Error('retired-secret'); });
    const old = host.setCaptureHandler(capture);
    const expectedRevision = host.getRevision();
    const current = host.setCaptureHandler(capture);
    old();
    expect((await host.capture({ nodeId: 'tab:doc-1', expectedRevision })).code).toBe('stale_revision');
    expect(capture).not.toHaveBeenCalled();
    capture.mockImplementationOnce(async () => { current(); throw new Error('retired-secret'); });
    const result = await host.capture({ nodeId: 'tab:doc-1' });
    expect(result.code).toBe('stale_revision');
    expect(JSON.stringify(result)).not.toContain('retired-secret');
    const stop = host.setVisualStateProvider(async () => { stop(); throw new Error('retired-secret'); });
    const state = await host.visualState();
    expect(state.code).toBe('stale_revision');
    expect(JSON.stringify(state)).not.toContain('retired-secret');
  });

  it('does not replay a dispatched action or forward messages after removal', async () => {
    for (const fail of [true, false]) {
      const { host } = createFixtureHost();
      const effect = vi.fn();
      const stop = host.registerProvider({
        id: 'outline', mountNodeId: 'tab:doc-1',
        provideChildren: () => [{ id: 'tab:doc-1:h', kind: 'heading', label: 'old',
          actions: [{ name: 'activate', description: '定位', risk: 'reversible' }] }],
        async executeAction() {
          effect();
          stop();
          if (fail) throw new Error('retired-secret');
          return { message: 'retired-secret' };
        },
      });
      const result = await host.act({ nodeId: 'tab:doc-1:h', action: 'activate' }, { access: 'review' });
      expect(effect).toHaveBeenCalledTimes(1);
      expect(result.ok).toBe(!fail);
      expect(result.message).toContain('勿重复执行');
      expect(JSON.stringify(result)).not.toContain('retired-secret');
    }
  });

  it('bounds read retries and rejects an operation during repeated provider replacement', async () => {
    const { host } = createFixtureHost();
    let calls = 0;
    const register = () => {
      host.registerProvider({
        id: 'outline', mountNodeId: 'tab:doc-1',
        provideChildren() {
          calls++;
          register();
          return [];
        },
      });
    };
    register();
    await expect(host.inspect({ nodeId: 'tab:doc-1' })).rejects.toMatchObject({ code: 'stale_revision' });
    expect(calls).toBe(2);
    const result = await host.act({ nodeId: 'tab:doc-1:h', action: 'activate' }, { access: 'review' });
    expect(result.code).toBe('stale_revision');
    expect(calls).toBe(3);
  });

  it('rechecks expectedRevision on stable IDs after asynchronous subtree expansion', async () => {
    const { host } = createFixtureHost();
    const executeAction = vi.fn();
    host.registerProvider({
      id: 'outline', mountNodeId: 'tab:doc-1', executeAction,
      async provideChildren() {
        await Promise.resolve();
        host.bumpRevision();
        return [{ id: 'tab:doc-1:h', kind: 'heading', label: 'current',
          actions: [{ name: 'activate', description: '定位', risk: 'reversible' }] }];
      },
    });
    const request = () => ({ nodeId: 'tab:doc-1:h', expectedRevision: host.getRevision() });
    const capture = vi.fn();
    host.setCaptureHandler(capture);
    host.setVisualStateProvider(capture);
    expect((await host.act({ ...request(), action: 'activate' }, { access: 'review' })).code).toBe('stale_revision');
    expect((await host.capture(request())).code).toBe('stale_revision');
    expect((await host.visualState(request())).code).toBe('stale_revision');
    expect(executeAction).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });

  it('supports optional ui.capture escape hatch when host registers a capture handler', async () => {
    const { host } = createFixtureHost();
    expect(host.capabilities().supportsVisualFallback).toBe(false);
    const unavailable = await host.capture({ nodeId: 'tab:doc-1' });
    expect(unavailable.ok).toBe(false);
    expect(unavailable.code).toBe('capture_unavailable');

    const captureSpy = vi.fn(async () => ({
      mime: 'image/png' as const,
      base64: 'iVBORw0KGgo=',
      width: 800,
      height: 600,
      redacted: true,
    }));
    const unregister = host.setCaptureHandler(captureSpy);
    expect(host.capabilities().supportsVisualFallback).toBe(true);

    const toolRes = await executeUiTreeAssistantTool({
      host,
      toolName: 'ui_capture',
      args: { nodeId: 'tab:doc-1', padding: 8, maxDimension: 1200 },
      workspaceId: 'ws-1',
      runId: 'run-cap',
      readOnly: true,
    });
    expect(toolRes.kind).toBe('result');
    if (toolRes.kind === 'result') {
      expect(toolRes.attachments).toHaveLength(1);
      expect(toolRes.attachments?.[0]?.mime).toBe('image/png');
      expect(toolRes.attachments?.[0]?.data).toBe('iVBORw0KGgo=');
    }
    expect(captureSpy).toHaveBeenCalledTimes(1);

    // Any visible semantic node (even without visualFallback) can now be captured via host captureHandler
    const otherNode = await host.capture({ nodeId: 'modals' });
    expect(otherNode.ok).toBe(true);
    expect(captureSpy).toHaveBeenCalledTimes(2);
    unregister();

    // After unregistering capture handler, capture returns capture_unavailable
    const afterUnregister = await host.capture({ nodeId: 'tab:doc-1' });
    expect(afterUnregister.ok).toBe(false);
    expect(afterUnregister.code).toBe('capture_unavailable');
  });

  it('covers home context, all sidebar sections, refined tabs, assistant panel, aux windows, status bar, and modals', async () => {
    let context: 'home' | 'workspace' = 'home';
    let sidebarSection = 'plan';
    let calendarMode = 'month';
    let assistantOpened = false;
    let assistantDisplayMode = 'floating';
    let safeMode = true;
    const modals = [
      { id: 'import', label: '导入文件' },
      { id: 'plugin-dialog', label: '插件对话框' },
    ];
    let auxWindows = [
      {
        id: 'aux-1',
        kind: 'tab' as const,
        title: '独立文档窗口',
        layout: { kind: 'pane' as const, id: 'p-aux', tabs: ['cal-1'], activeId: 'cal-1' },
        activePaneId: 'p-aux',
      },
    ];
    const openSearchSpy = vi.fn();
    const openCalendarSpy = vi.fn();
    const runPinnedSpy = vi.fn();
    const closeModalSpy = vi.fn((id: string) => {
      const idx = modals.findIndex(m => m.id === id);
      if (idx >= 0) modals.splice(idx, 1);
    });
    const newSessionSpy = vi.fn();

    const tabs = new Map<string, WorkbenchUiTabSnapshot>([
      ['cal-1', { id: 'cal-1', label: '计划日历', kind: 'calendar', active: false }],
      ['att-1', { id: 'att-1', label: '报表.xlsx', kind: 'attachment', path: '报表.xlsx', active: true }],
    ]);

    const provider = createWorkbenchShellProvider({
      hostVersion: '0.18.0',
      supportsVisualFallback: true,
      getState: () => ({
        context,
        theme: 'light',
        sidebarOpen: true,
        sidebarSection,
        workspaceId: context === 'workspace' ? 'ws-1' : undefined,
        workspaceName: context === 'workspace' ? '主工作区' : undefined,
        workspaceReadOnly: false,
        activePaneId: 'p1',
        activeTabId: context === 'workspace' ? 'att-1' : '',
        layout: { kind: 'pane', id: 'p1', tabs: context === 'workspace' ? ['att-1', 'cal-1'] : [], activeId: 'att-1' },
        tabs: context === 'workspace' ? tabs : new Map(),
        homePage: context === 'home' ? { id: 'calendar', label: '主页日历', kind: 'calendar' } : null,
        calendarMode,
        auxiliaryWindows: auxWindows,
        assistantPanel: {
          available: true,
          opened: assistantOpened,
          displayMode: assistantDisplayMode,
          busy: false,
          sessionTitle: '测试对话',
        },
        statusBar: {
          safeMode,
          pinnedCommands: [{ id: 'pin-1', label: '快捷导出', command: 'export.pdf' }],
          items: [{ id: 'sync', pluginId: 'acme.sync', text: '已同步', tooltip: '云端同步正常' }],
        },
        modals: [...modals],
        commands: [],
        files: [],
      }),
      selectContext: (next) => { context = next; },
      toggleSidebar: vi.fn(),
      selectSidebarSection: (sec) => { sidebarSection = sec; },
      openSettings: vi.fn(),
      openCalendar: openCalendarSpy,
      openMarketplace: vi.fn(),
      openSearch: openSearchSpy,
      setCalendarMode: (mode) => { calendarMode = mode; },
      setAssistantPanel: (action, mode) => {
        if (action === 'open') {
          assistantOpened = true;
          if (mode) assistantDisplayMode = mode;
        } else if (action === 'close') {
          assistantOpened = false;
        } else if (action === 'new_session') {
          newSessionSpy();
        }
      },
      closeAuxiliaryWindow: (winId) => {
        auxWindows = auxWindows.filter(w => w.id !== winId);
      },
      exitSafeMode: () => { safeMode = false; },
      runPinnedCommand: runPinnedSpy,
      focusPane: vi.fn(),
      activateTab: vi.fn(),
      closeTab: vi.fn(),
      saveTab: vi.fn(),
      setTabSourceMode: vi.fn(),
      dockTab: vi.fn(),
      resizeSplit: vi.fn(),
      openFile: vi.fn(),
      createBlankTab: () => undefined,
      closeModal: closeModalSpy,
    });

    const host = new WorkbenchUiTreeHost(provider);

    // 1. Home context: home:calendar + sidebar:plan + modals + assistant_panel + aux window + status_bar
    const homeSnap = await host.inspect({ format: 'compact', depth: 6 });
    expect(homeSnap.compact).toContain('section#home:calendar "主页日历"');
    expect(homeSnap.compact).toContain('section#sidebar:plan "计划与日历侧栏"');
    expect(homeSnap.compact).toContain('section#assistant_panel "同页助手面板"');
    expect(homeSnap.compact).toContain('window#window:aux-1 "独立文档窗口"');
    expect(homeSnap.compact).toContain('section#status_bar "底部状态栏"');
    expect(homeSnap.compact).toContain('*untrusted:acme.sync');
    expect(homeSnap.compact).toContain('modal#modal:import "导入文件"');
    expect(homeSnap.compact).toContain('modal#modal:plugin-dialog "插件对话框"');

    // Home calendar mode switch
    const calRes = await host.act(
      { nodeId: 'home:calendar', action: 'set_calendar_mode', args: { mode: 'week' } },
      { access: 'review' },
    );
    expect(calRes.ok).toBe(true);
    expect(calendarMode).toBe('week');

    // Assistant panel open + display mode + new session
    const openPanel = await host.act(
      { nodeId: 'assistant_panel', action: 'set_display_mode', args: { mode: 'sidebar' } },
      { access: 'review' },
    );
    expect(openPanel.ok).toBe(true);
    expect(assistantOpened).toBe(true);
    expect(assistantDisplayMode).toBe('sidebar');

    const newSess = await host.act({ nodeId: 'assistant_panel', action: 'new_session' }, { access: 'review' });
    expect(newSess.ok).toBe(true);
    expect(newSessionSpy).toHaveBeenCalledTimes(1);

    // Status bar pinned command & safe mode confirmation gate
    const pinRes = await host.act({ nodeId: 'status_bar:cmd:pin-1', action: 'run' }, { access: 'review' });
    expect(pinRes.ok).toBe(true);
    expect(runPinnedSpy).toHaveBeenCalledWith('export.pdf');

    const safeConfirm = await host.act({ nodeId: 'status_bar:safe-mode', action: 'exit_safe_mode' }, { access: 'review' });
    expect(safeConfirm.status).toBe('confirmation_required');
    expect(safeMode).toBe(true);

    const safeDone = await host.act({ nodeId: 'status_bar:safe-mode', action: 'exit_safe_mode' }, { access: 'review', allowConfirmed: true });
    expect(safeDone.ok).toBe(true);
    expect(safeMode).toBe(false);

    // Auxiliary window close requires confirmation
    const auxConfirm = await host.act({ nodeId: 'window:aux-1', action: 'close' }, { access: 'review' });
    expect(auxConfirm.status).toBe('confirmation_required');
    expect(auxWindows).toHaveLength(1);
    const auxDone = await host.act({ nodeId: 'window:aux-1', action: 'close' }, { access: 'review', allowConfirmed: true });
    expect(auxDone.ok).toBe(true);
    expect(auxWindows).toHaveLength(0);

    // Close modal
    const modalRes = await host.act({ nodeId: 'modal:plugin-dialog', action: 'close' }, { access: 'review' });
    expect(modalRes.ok).toBe(true);
    expect(closeModalSpy).toHaveBeenCalledWith('plugin-dialog');

    // 2. Switch to workspace context and verify refined tabs & sidebar buttons
    await host.act({ nodeId: 'workbench', action: 'switch_context', args: { context: 'workspace' } }, { access: 'review' });
    sidebarSection = 'assistant';
    const wsSnap = await host.inspect({ format: 'compact', depth: 6 });
    expect(wsSnap.compact).toContain('section#sidebar:header "顶部快捷栏"');
    expect(wsSnap.compact).toContain('section#sidebar:assistant "同页助手侧栏"');
    expect(wsSnap.compact).toContain('viewKind=attachment');
    expect(wsSnap.compact).toContain('viewKind=calendar');

    const searchRes = await host.act({ nodeId: 'sidebar:btn:search', action: 'activate' }, { access: 'review' });
    expect(searchRes.ok).toBe(true);
    expect(openSearchSpy).toHaveBeenCalledTimes(1);

    const tabCalRes = await host.act(
      { nodeId: 'tab:cal-1', action: 'set_calendar_mode', args: { mode: 'timeline' } },
      { access: 'review' },
    );
    expect(tabCalRes.ok).toBe(true);
    expect(calendarMode).toBe('timeline');
  });
});
