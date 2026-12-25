// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { createApp, defineComponent, reactive, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { useWorkbenchLifecycle, type WorkbenchLifecycleDeps } from './use-workbench-lifecycle';

function mountLifecycle(overrides: Partial<WorkbenchLifecycleDeps> = {}) {
  const events: string[] = [];
  const reload = vi.fn(() => {
    events.push('reload');
  });
  const deps: WorkbenchLifecycleDeps = {
    props: {},
    emitReady: vi.fn(),
    mainWindow: {
      id: 'main',
      label: 'main',
      window: { location: { reload } } as unknown as Window,
      document,
      overlays: document.body,
      native: undefined,
    },
    store: reactive({
      workspace: null,
      activeId: '',
      activePaneId: 'pane-1',
      busy: false,
      tabs: [],
      panes: [{ kind: 'pane' as const, id: 'pane-1', tabs: [], activeId: '' }],
      documentForTab: vi.fn(() => undefined),
      initialize: vi.fn(async () => {}),
      enableWorkspacePolling: vi.fn(),
      flush: vi.fn(async () => {
        events.push('store.flush');
        return true;
      }),
      report: vi.fn(),
    }),
    assistant: {
      loading: false,
      settle: vi.fn(async () => {
        events.push('assistant.settle');
      }),
    } as unknown as WorkbenchLifecycleDeps['assistant'],
    inlineRunner: {
      settle: vi.fn(async () => {
        events.push('inlineRunner.settle');
      }),
    } as unknown as WorkbenchLifecycleDeps['inlineRunner'],
    agentInbox: {
      settle: vi.fn(async () => {
        events.push('agentInbox.settle');
      }),
      resume: vi.fn(() => {
        events.push('agentInbox.resume');
      }),
    } as unknown as WorkbenchLifecycleDeps['agentInbox'],
    plans: { view: 'workspace' } as unknown as WorkbenchLifecycleDeps['plans'],
    updates: {
      state: reactive({ phase: 'idle' }),
    } as unknown as WorkbenchLifecycleDeps['updates'],
    editing: {
      active: null,
      activeBusy: false,
      isManaging: () => false,
      flush: vi.fn(async () => {
        events.push('editing.flush');
      }),
      suspendAll: vi.fn(async () => {
        events.push('editing.suspendAll');
      }),
      dispose: vi.fn(async () => {}),
    },
    auxiliaryWindows: {
      entries: new Map(),
      open: vi.fn(),
      close: vi.fn(),
      closeAll: vi.fn(async () => {
        events.push('auxiliaryWindows.closeAll');
        return true;
      }),
    } as unknown as WorkbenchLifecycleDeps['auxiliaryWindows'],
    workbenchSession: {
      initialize: vi.fn(async () => {}),
      release: vi.fn(),
    } as unknown as WorkbenchLifecycleDeps['workbenchSession'],
    localNative: false,
    minimizeToTray: ref(false),
    startupPending: ref(true),
    compactPanes: ref(false),
    sidebar: ref(true),
    navigationContext: ref<'home' | 'workspace'>('workspace'),
    navigationModule: ref('workspace'),
    restoreNavigation: vi.fn(),
    homeModule: ref('plan'),
    getPersonalPlanScope: () => 'personal',
    extensionViews: [],
    agentPanel: ref(false),
    selectedDiff: ref(undefined),
    recyclePanel: ref(false),
    workspaceMenu: ref(false),
    settingsPanel: ref(false),
    historyPanel: ref(false),
    menu: ref(false),
    calendar: {
      calendarModeOpen: ref(false),
      rememberCalendar: vi.fn(),
      restoreCalendar: vi.fn(),
    } as unknown as WorkbenchLifecycleDeps['calendar'],
    docs: {
      closePageContextMenu: vi.fn(),
    } as unknown as WorkbenchLifecycleDeps['docs'],
    tree: {
      pendingTreeOpenIds: new Set<string>(),
      selectedEntryIds: ref(new Set<string>()),
      selectActiveFileInTree: vi.fn(),
      closeFileContextMenu: vi.fn(),
      closeDirectoryContextMenu: vi.fn(),
    } as unknown as WorkbenchLifecycleDeps['tree'],
    outlineCtrl: {
      closeOutlineContextMenu: vi.fn(),
      resetOnActiveChange: vi.fn(),
    } as unknown as WorkbenchLifecycleDeps['outlineCtrl'],
    modals: {
      createNewWorkspace: vi.fn(async () => {}),
    } as unknown as WorkbenchLifecycleDeps['modals'],
    history: {
      webPageRouting: false,
      initialPageRoute: null,
      initializePageHistory: vi.fn(),
      handlePagePopState: vi.fn(),
      finishInitialPageRouting: vi.fn(async () => {}),
    } as unknown as WorkbenchLifecycleDeps['history'],
    ...overrides,
  };

  let api!: ReturnType<typeof useWorkbenchLifecycle>;
  const root = document.createElement('div');
  document.body.append(root);
  const app = createApp(
    defineComponent({
      setup() {
        api = useWorkbenchLifecycle(deps);
        return () => null;
      },
    }),
  );
  app.mount(root);
  return {
    api,
    deps,
    events,
    reload,
    unmount() {
      app.unmount();
      root.remove();
    },
  };
}

describe('useWorkbenchLifecycle reloadWorkbench', () => {
  let mounted: ReturnType<typeof mountLifecycle> | undefined;

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = undefined;
  });

  it('flushes edits, settles tasks, closes auxiliary windows, and reloads main window in order', async () => {
    mounted = mountLifecycle();
    await mounted.api.reloadWorkbench();
    expect(mounted.events).toEqual([
      'editing.flush',
      'store.flush',
      'assistant.settle',
      'inlineRunner.settle',
      'agentInbox.settle',
      'auxiliaryWindows.closeAll',
      'editing.suspendAll',
      'reload',
    ]);
    expect(mounted.deps.store.report).not.toHaveBeenCalled();
  });

  it('cancels reload and reports when store.flush returns false', async () => {
    mounted = mountLifecycle();
    vi.mocked(mounted.deps.store.flush).mockResolvedValueOnce(false);
    await mounted.api.reloadWorkbench();
    expect(mounted.reload).not.toHaveBeenCalled();
    expect(mounted.deps.assistant.settle).not.toHaveBeenCalled();
    expect(mounted.deps.agentInbox.resume).not.toHaveBeenCalled();
    expect(mounted.deps.store.report).toHaveBeenCalledWith(
      '还有未保存的内容，刷新已取消。请先保存或另存副本。',
    );
  });

  it('cancels reload and reports when editing.flush returns false', async () => {
    mounted = mountLifecycle();
    vi.mocked(mounted.deps.editing.flush).mockResolvedValueOnce(false);
    await mounted.api.reloadWorkbench();
    expect(mounted.reload).not.toHaveBeenCalled();
    expect(mounted.deps.store.flush).not.toHaveBeenCalled();
    expect(mounted.deps.store.report).toHaveBeenCalledWith(
      '还有未保存的内容，刷新已取消。请先保存或另存副本。',
    );
  });

  it('resumes agent inbox and cancels reload when closing auxiliary windows fails', async () => {
    mounted = mountLifecycle();
    vi.mocked(mounted.deps.auxiliaryWindows.closeAll).mockResolvedValueOnce(false);
    await mounted.api.reloadWorkbench();
    expect(mounted.reload).not.toHaveBeenCalled();
    expect(mounted.deps.agentInbox.resume).toHaveBeenCalledOnce();
    expect(mounted.deps.editing.suspendAll).not.toHaveBeenCalled();
    expect(mounted.deps.store.report).toHaveBeenCalledWith(
      '还有未保存的内容，刷新已取消。请先保存或另存副本。',
    );
  });

  it('skips reload while an update is installing', async () => {
    mounted = mountLifecycle();
    mounted.deps.updates.state.phase = 'installing';
    await mounted.api.reloadWorkbench();
    expect(mounted.deps.editing.flush).not.toHaveBeenCalled();
    expect(mounted.reload).not.toHaveBeenCalled();
  });
});

describe('useWorkbenchLifecycle refreshTab', () => {
  let mounted: ReturnType<typeof mountLifecycle> | undefined;

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    mounted?.unmount();
    mounted = undefined;
  });

  it('invokes matching view refresh and bumps only that pane/tab revision without reloading the window', async () => {
    const contributions = useWorkbenchContributions();
    const viewRefresh = vi.fn(async () => {});
    contributions.register({
      id: 'test-graph',
      contributions: {
        views: [{ id: 'graph', component: defineComponent(() => () => null), refresh: viewRefresh }],
      },
    });
    mounted = mountLifecycle();
    await mounted.api.refreshTab('graph', 'pane-1');
    expect(viewRefresh).toHaveBeenCalledOnce();
    expect(mounted.api.tabRefreshRevisions['pane-1:graph']).toBe(1);
    expect(mounted.api.tabRefreshRevisions['pane-1:other']).toBeUndefined();
    expect(mounted.reload).not.toHaveBeenCalled();
  });

  it('skips remount when a view refresh hook returns handled', async () => {
    const contributions = useWorkbenchContributions();
    const browserRefresh = vi.fn(async () => 'handled' as const);
    contributions.register({
      id: 'test-browser',
      contributions: {
        views: [{
          id: 'view:browser',
          component: defineComponent(() => () => null),
          matches: ({ tabId }) => tabId.startsWith('browser:'),
          refresh: browserRefresh,
        }],
      },
    });
    mounted = mountLifecycle();
    await mounted.api.refreshTab('browser:1', 'pane-1');
    expect(browserRefresh).toHaveBeenCalledOnce();
    expect(mounted.api.tabRefreshRevisions['pane-1:browser:1']).toBeUndefined();
  });

  it('flushes managed collaborative editing before refreshing a document tab and aborts on flush failure', async () => {
    const contributions = useWorkbenchContributions();
    const docRefresh = vi.fn(async () => {});
    contributions.register({
      id: 'test-editor',
      contributions: {
        fileHandlers: [{
          id: 'editor.markdown',
          component: defineComponent(() => () => null),
          matches: ({ document }) => !!document,
          refresh: docRefresh,
        }],
      },
    });
    const doc = { id: 'doc-1', path: 'note.md' } as never;
    mounted = mountLifecycle();
    vi.mocked(mounted.deps.store.documentForTab!).mockReturnValue(doc);
    mounted.deps.editing.isManaging = () => true;
    vi.mocked(mounted.deps.editing.flush).mockResolvedValueOnce(false);

    await mounted.api.refreshTab('doc-1', 'pane-1');
    expect(docRefresh).not.toHaveBeenCalled();
    expect(mounted.api.tabRefreshRevisions['pane-1:doc-1']).toBeUndefined();
    expect(mounted.deps.store.report).toHaveBeenCalledWith(
      '还有未保存的内容，刷新已取消。请先保存或另存副本。',
    );

    vi.mocked(mounted.deps.editing.flush).mockResolvedValueOnce(undefined);
    await mounted.api.refreshTab('doc-1', 'pane-1');
    expect(docRefresh).toHaveBeenCalledOnce();
    expect(mounted.api.tabRefreshRevisions['pane-1:doc-1']).toBe(1);
  });
});
