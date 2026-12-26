import { computed, nextTick, onBeforeUnmount, onMounted, reactive, watch, type Ref } from 'vue';
import { ASSISTANT_TAB_ID } from '@tano.page/workbench/stores/ports/workspace-assistant-port';
import { resolveCompositionSession } from '@tano.page/workbench/distro/composition';
import { tableFileId } from '@tano.page/workbench/shell-workbench';
import { t } from '@tano.page/workbench/i18n';
import { nativeInvoke, nativeListen as listen } from '@tano.page/workbench/platform/native-bridge';
import { mobile } from '@tano.page/workbench/platform';
import type { WorkbenchExtensions } from '@tano.page/workbench/runtime';
import { preloadSettingsPanel } from '@tano.page/workbench/shell-workbench';
import type { retainWorkbenchSession } from '@tano.page/workbench/shell-workbench';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import type {
  WorkbenchAgentInboxHandle,
  WorkbenchAssistantHandle,
  WorkbenchInlineRunnerHandle,
  WorkbenchPlansService,
  WorkbenchUpdatesService,
} from '@tano.page/workbench/protocol-registry';
import type { WorkbenchLifecycleStorePort } from '@tano.page/workbench/protocol-registry';
import type { WindowContext } from '@tano.page/workbench/windows/context';
import type { useAuxiliaryWindows } from '@tano.page/workbench/shell-workbench';
import { native } from '@tano.page/workbench/platform';
import type { useDocumentActions } from './use-document-actions';
import type { useFileTreeController } from './use-file-tree-controller';
import type { useWorkbenchCalendar } from '@tano.page/workbench/shell-workbench';
import type { useWorkbenchHistory } from '@tano.page/workbench/shell-workbench';
import type { useWorkbenchModals } from './use-workbench-modals';
import type { useWorkbenchOutline } from './use-workbench-outline';

export interface WorkbenchLifecycleDeps {
  props: {
    initialWorkspace?: string;
    resolveInitialWorkspace?: () => Promise<string | undefined>;
    createWorkspace?: boolean;
  };
  emitReady: () => void;
  mainWindow: WindowContext;
  store: WorkbenchLifecycleStorePort;
  assistant: WorkbenchAssistantHandle;
  inlineRunner: WorkbenchInlineRunnerHandle;
  agentInbox: WorkbenchAgentInboxHandle;
  plans: WorkbenchPlansService;
  updates: WorkbenchUpdatesService;
  editing: WorkbenchExtensions['editing'];
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  workbenchSession: ReturnType<typeof retainWorkbenchSession>;
  localNative: boolean;
  minimizeToTray: Ref<boolean>;
  startupPending: Ref<boolean>;
  compactPanes: Ref<boolean>;
  sidebar: Ref<boolean>;
  navigationContext: Ref<'home' | 'workspace'>;
  navigationModule: Ref<string>;
  restoreNavigation: () => void;
  homeModule: Ref<string>;
  getPersonalPlanScope: () => WorkbenchPlansService['view'];
  extensionViews: NonNullable<WorkbenchExtensions['views']>;
  agentPanel: Ref<boolean>;
  selectedDiff: Ref<unknown>;
  recyclePanel: Ref<boolean>;
  workspaceMenu: Ref<boolean>;
  settingsPanel: Ref<boolean>;
  historyPanel: Ref<boolean>;
  menu: Ref<boolean>;
  calendar: ReturnType<typeof useWorkbenchCalendar>;
  docs: ReturnType<typeof useDocumentActions>;
  tree: ReturnType<typeof useFileTreeController>;
  outlineCtrl: ReturnType<typeof useWorkbenchOutline>;
  modals: ReturnType<typeof useWorkbenchModals>;
  history: ReturnType<typeof useWorkbenchHistory>;
}

export function useWorkbenchLifecycle(deps: WorkbenchLifecycleDeps) {
  const {
    props,
    emitReady,
    mainWindow,
    store,
    assistant,
    inlineRunner,
    agentInbox,
    plans,
    updates,
    editing,
    auxiliaryWindows,
    workbenchSession,
    localNative,
    minimizeToTray,
    startupPending,
    compactPanes,
    sidebar,
    navigationContext,
    navigationModule,
    restoreNavigation,
    homeModule,
    getPersonalPlanScope,
    extensionViews,
    agentPanel,
    selectedDiff,
    recyclePanel,
    workspaceMenu,
    settingsPanel,
    historyPanel,
    menu,
    calendar,
    docs,
    tree,
    outlineCtrl,
    modals,
    history,
  } = deps;
  const contributions = useWorkbenchContributions();
  const activeId = computed(() => store.activeId);

  let unmounted = false;
  let reloading = false;
  const tabRefreshRevisions = reactive<Record<string, number>>({});
  const refreshingTabs = new Set<string>();
  let cancelSettingsPreload: (() => void) | undefined;
  let unlistenClose: (() => void) | undefined;
  let unlistenTrayQuit: (() => void) | undefined;
  let unlistenWatchError: (() => void) | undefined;

  async function refreshTab(tabId: string, paneId?: string) {
    if (!tabId) return;
    const targetPaneId =
      paneId ??
      store.panes?.find((pane) => pane.activeId === tabId)?.id ??
      store.activePaneId ??
      'main';
    const key = `${targetPaneId}:${tabId}`;
    if (refreshingTabs.has(key)) return;
    refreshingTabs.add(key);
    try {
      const tab = store.tabs?.find((item) => item.id === tabId);
      const doc = store.documentForTab?.(tabId) ?? tab?.document;
      const context = { tabId, tab, document: doc, file: tab?.file };
      const view = contributions.resolveTabView(context);
      const handler = view ? undefined : contributions.resolveFileHandler(context);
      if (doc && editing.isManaging(doc.id)) {
        if ((await editing.flush()) === false) {
          store.report(t('还有未保存的内容，刷新已取消。请先保存或另存副本。'));
          return;
        }
      }
      const outcome = await (view?.refresh?.(context) ?? handler?.refresh?.(context));
      if (outcome === 'handled') return;
      tabRefreshRevisions[key] = (tabRefreshRevisions[key] ?? 0) + 1;
    } catch (error) {
      store.report(error);
    } finally {
      refreshingTabs.delete(key);
    }
  }

  async function reloadWorkbench() {
    if (reloading || updates.state.phase === 'installing') return;
    reloading = true;
    let inboxSettled = false;
    try {
      if ((await editing.flush()) === false || !(await store.flush())) {
        store.report(t('还有未保存的内容，刷新已取消。请先保存或另存副本。'));
        return;
      }
      await assistant.settle();
      await inlineRunner.settle();
      await agentInbox.settle();
      inboxSettled = true;
      if (!(await auxiliaryWindows.closeAll())) {
        agentInbox.resume();
        store.report(t('还有未保存的内容，刷新已取消。请先保存或另存副本。'));
        return;
      }
      await editing.suspendAll();
      mainWindow.window.location.reload();
    } catch (error) {
      if (inboxSettled) agentInbox.resume();
      store.report(error);
    } finally {
      reloading = false;
    }
  }

  watch(
    () => store.workspace?.id,
    (id, previous) => {
      agentPanel.value = false;
      selectedDiff.value = undefined;
      recyclePanel.value = false;
      if (navigationModule.value === 'workspace') {
        if (previous) calendar.rememberCalendar(previous);
        calendar.restoreCalendar(id);
      }
      calendar.calendarModeOpen.value = false;
      workspaceMenu.value = false;
      settingsPanel.value = false;
    },
  );

  watch(activeId, (id) => {
    calendar.calendarModeOpen.value = false;
    if (id === ASSISTANT_TAB_ID && compactPanes.value) sidebar.value = false;
    docs.closePageContextMenu();
    const treeId = activeId.value.startsWith('table:')
      ? tableFileId(activeId.value)
      : activeId.value;
    if (!tree.pendingTreeOpenIds.has(treeId) || !tree.selectedEntryIds.value.has(treeId))
      tree.selectActiveFileInTree();
    historyPanel.value = false;
    menu.value = false;
    outlineCtrl.resetOnActiveChange();
  });

  watch(
    () => [store.activeId, assistant.loading, store.busy] as const,
    ([id, loading, switching]) => {
      if (id === ASSISTANT_TAB_ID && !loading && !switching) {
        contributions.service('assistant')?.openPage(store);
      }
    },
  );

  watch(sidebar, (visible) => {
    if (!visible) {
      tree.closeFileContextMenu();
      tree.closeDirectoryContextMenu();
      outlineCtrl.closeOutlineContextMenu();
    }
  });

  const composition = resolveCompositionSession();
  onMounted(async () => {
    if (history.webPageRouting) {
      history.initializePageHistory();
      window.addEventListener('popstate', history.handlePagePopState);
    }
    try {
      await workbenchSession.initialize(async () => {
        if (composition && (!composition.enabled.includes('tano.workspace') || store.workspace)) return;
        if (props.createWorkspace) await modals.createNewWorkspace();
        else
          await store.initialize(
            history.initialPageRoute?.workspaceId ??
              (props.resolveInitialWorkspace
                ? await props.resolveInitialWorkspace()
                : props.initialWorkspace),
          );
      });
    } finally {
      restoreNavigation();
      if (
        homeModule.value !== 'plan' &&
        !extensionViews.some((view) => view.id === homeModule.value && view.sidebar)
      )
        homeModule.value = 'plan';
      plans.view = navigationContext.value === 'home' ? getPersonalPlanScope() : 'workspace';
      startupPending.value = false;
    }
    if (unmounted) return;
    emitReady();
    await nextTick();

    await history.finishInitialPageRouting(props.createWorkspace);
    if (unmounted) return;
    const scheduleIdle = (task: () => void, delayMs: number) => {
      if (typeof requestIdleCallback === 'function') {
        const idleId = requestIdleCallback(task, { timeout: delayMs });
        return () => cancelIdleCallback(idleId);
      }
      const timerId = setTimeout(task, delayMs);
      return () => clearTimeout(timerId);
    };
    cancelSettingsPreload = scheduleIdle(() => {
      if (unmounted) return;
      void preloadSettingsPanel().finally(() => {
        if (unmounted) return;
        cancelSettingsPreload = scheduleIdle(() => {
          if (!unmounted) void contributions.service('assistant')?.preloadPanel();
        }, 2000);
      });
    }, 2000);
    if (native) {
      if (localNative)
        unlistenWatchError = await listen<string>('workspace-watch-error', (event) => {
          store.enableWorkspacePolling();
          store.report(t('文件监听遇到错误：{0}。目录仍会定期自动检查。', [event.payload]));
        });
      if (!mobile) {
        const shutdownMainWindow = async (restoreOnFailure = false) => {
          if (updates.state.phase === 'installing') return;
          try {
            await editing.flush();
            if (await store.flush()) {
              await assistant.settle();
              await inlineRunner.settle();
              await agentInbox.settle();
              if (!(await auxiliaryWindows.closeAll())) {
                agentInbox.resume();
                if (restoreOnFailure) {
                  await mainWindow.native!.show().catch(() => {});
                  await mainWindow.native!.setFocus().catch(() => {});
                }
                return;
              }
              await editing.suspendAll();
              await mainWindow.native!.destroy();
            } else {
              if (restoreOnFailure) {
                await mainWindow.native!.show().catch(() => {});
                await mainWindow.native!.setFocus().catch(() => {});
              }
              store.report(t('还有未保存的内容，窗口已保留。请先保存或另存副本。'));
            }
          } catch (error) {
            agentInbox.resume();
            if (restoreOnFailure) {
              await mainWindow.native!.show().catch(() => {});
              await mainWindow.native!.setFocus().catch(() => {});
            }
            store.report(error);
          }
        };
        unlistenTrayQuit = await listen('tano:tray-quit', () => {
          void shutdownMainWindow(true);
        });
        unlistenClose = await mainWindow.native!.onCloseRequested(async (event) => {
          event.preventDefault();
          if (updates.state.phase === 'installing') return;
          if (minimizeToTray.value) {
            try {
              await nativeInvoke('window_hide_to_tray');
            } catch {
              await mainWindow.native!.hide().catch(() => {});
            }
            return;
          }
          await shutdownMainWindow(false);
        });
      }
    }
  });

  onBeforeUnmount(() => {
    unmounted = true;
    cancelSettingsPreload?.();
    document.documentElement.style.removeProperty('--sidebar-width');
    workbenchSession.release();
    window.removeEventListener('popstate', history.handlePagePopState);
    unlistenClose?.();
    unlistenTrayQuit?.();
    unlistenWatchError?.();
  });

  return { reloadWorkbench, refreshTab, tabRefreshRevisions };
}
