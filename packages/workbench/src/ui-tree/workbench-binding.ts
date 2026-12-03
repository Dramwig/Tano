// SPDX-License-Identifier: Apache-2.0
import { getActivePinia } from 'pinia';
import { onScopeDispose, type Ref } from 'vue';
import type { DataTable, FileEntry, PluginViewNode, WorkspaceLayout } from '@tano/protocol';
import { ASSISTANT_TAB_ID } from '../assistant/context/navigation';
import {
  getActiveTableViewId,
  isTableTab,
  setActiveTableViewId,
  tableFileId,
} from '../data-tables/data-tables';
import { documentDirty } from '../documents/document-session';
import { isFeatureEnabled } from '../features';
import { MAIL_TAB_ID } from '../mail/types';
import { registerWorkbenchUiTreeHost } from '../runtime';
import { SETTINGS_TAB_ID } from '../settings/settings-tab';
import type { DockSide } from '../shell/layout/pane-layout';
import type { WorkbenchCommand } from '../shell/navigation/command-palette';
import type { DocumentTab } from '../stores/workspace-types';
import {
  createWorkbenchShellProvider,
  type WorkbenchUiAssistantPanelSnapshot,
  type WorkbenchUiAuxWindowSnapshot,
  type WorkbenchUiHomePageSnapshot,
  type WorkbenchUiModalSnapshot,
  type WorkbenchUiSidebarAction,
  type WorkbenchUiStatusBarSnapshot,
  type WorkbenchUiTabSnapshot,
} from './host-provider';
import {
  createDataTableUiProvider,
  createDocumentOutlineProvider,
  createPluginViewUiProvider,
  createSidebarFilesProvider,
} from './providers';
import { WorkbenchUiTreeHost } from './registry';
import { createDefaultUiCaptureHandler, createDefaultUiVisualStateProvider } from './visual';
import { provideUiNodeRegistry } from './vue';

export interface WorkbenchUiTreeBindingDeps {
  appVersion: string;
  supportsVisualFallback: boolean;
  theme: Ref<string>;
  sidebar: Ref<boolean>;
  toggleSidebar: () => void;
  navigationContext: Ref<'home' | 'workspace'>;
  selectContext: (context: 'home' | 'workspace') => void;
  sidebarView: Ref<string>;
  workspaceView: Ref<string>;
  selectWorkspaceView: (view: string) => void;
  selectModule?: (moduleId: string) => void;
  openSettings: (page?: string) => void;
  openCalendar: () => void;
  openMarketplace: () => void;
  openSearch?: () => void;
  openGraph?: () => void;
  openMail?: () => void;
  toggleWorkspaceMenu?: () => void;
  createNewDocument?: () => Promise<void> | void;
  createNewFolder?: () => Promise<void> | void;
  mailEnabled?: boolean;
  assistantAvailable?: boolean;
  showGraph?: () => boolean;
  showPlan?: () => boolean;
  showPlugins?: () => boolean;
  getExtensionSidebarViews?: () => readonly { id: string; label: string }[];
  getHomePage?: () => WorkbenchUiHomePageSnapshot | null;
  calendarMode?: Ref<string>;
  selectCalendarMode?: (mode: string) => void;
  getAssistantPanel?: () => WorkbenchUiAssistantPanelSnapshot;
  setAssistantPanel?: (action: 'open' | 'close' | 'new_session', displayMode?: string) => void;
  getAuxiliaryWindows?: () => readonly WorkbenchUiAuxWindowSnapshot[];
  closeAuxiliaryWindow?: (windowId: string) => Promise<void> | void;
  getStatusBar?: () => WorkbenchUiStatusBarSnapshot;
  exitSafeMode?: () => void;
  runPinnedCommand?: (commandId: string) => Promise<void> | void;
  workbenchCommands: Ref<WorkbenchCommand[]>;
  paneSource: (paneId: string) => boolean;
  setPaneSource: (paneId: string, source: boolean) => void;
  jumpToHeading?: (index: number) => void;
  getModals: () => WorkbenchUiModalSnapshot[];
  closeModal: (modalId: string) => void;
  store: {
    workspace: { id: string; name: string; readOnly?: boolean; files: readonly FileEntry[] } | null;
    activePaneId: string;
    activeId: string;
    layout: WorkspaceLayout;
    tabs: readonly DocumentTab[];
    pluginViews?: readonly { key: string; label: string; location?: string }[];
    dataTableRecords?: readonly { fileId?: string; draft: DataTable }[];
    pluginRuntime?: readonly {
      id: string;
      instanceId: string;
      status: string;
      views: readonly { id: string; tree?: PluginViewNode; hasUiTreeProvider?: boolean }[];
    }[];
    queryPluginUiTree?: (pluginId: string, viewId: string) => Promise<unknown[]>;
    executePluginUiTreeAction?: (
      pluginId: string,
      viewId: string,
      nodeId: string,
      action: string,
      args: Record<string, unknown>,
    ) => Promise<{ message?: string }>;
    interactWithPlugin?: (interaction: {
      workspaceId: string;
      pluginId: string;
      instanceId: string;
      kind: 'command' | 'action' | 'message' | 'diagnostic';
      name: string;
      payload?: unknown;
    }) => Promise<void> | void;
    focusPane(paneId: string): void;
    close(tabId: string): Promise<void>;
    flush(): Promise<boolean>;
    dockTab(tabId: string, drop: { paneId: string; side: DockSide }): void;
    resizeSplit(splitId: string, ratio: number): void;
    openFile(file: FileEntry): Promise<void>;
    createBlankTab(): string | undefined;
  };
}

function toTabSnapshot(tab: DocumentTab, activeId: string, sourceMode: boolean): WorkbenchUiTabSnapshot {
  const isActive = tab.id === activeId;
  if (tab.document) {
    const fileName = tab.document.path.split('/').pop() || tab.document.path || tab.id;
    return {
      id: tab.id,
      label: fileName,
      kind: 'document',
      path: tab.document.path,
      dirty: documentDirty(tab.document),
      sourceMode,
      active: isActive,
    };
  }
  if (tab.dataTable) {
    return {
      id: tab.id,
      label: tab.dataTable.name || tab.path || tab.id,
      kind: 'table',
      path: tab.path,
      dirty: tab.dataTable.dirty,
      active: isActive,
    };
  }
  if (tab.pluginView || tab.pluginDetail) {
    return {
      id: tab.id,
      label: tab.pluginView?.label ?? tab.pluginDetail?.name ?? tab.id,
      kind: 'plugin',
      active: isActive,
    };
  }
  if (tab.calendar) {
    return { id: tab.id, label: '计划', kind: 'calendar', active: isActive };
  }
  if (tab.id === MAIL_TAB_ID) {
    return { id: tab.id, label: '邮箱', kind: 'mail', active: isActive };
  }
  if (tab.graph) {
    return { id: tab.id, label: '关系图谱', kind: 'graph', active: isActive };
  }
  if (tab.directory) {
    return {
      id: tab.id,
      label: tab.directory.name || tab.directory.path || '文件夹',
      kind: 'folder',
      path: tab.directory.path,
      active: isActive,
    };
  }
  if (tab.attachmentPreview && tab.attachment) {
    return {
      id: tab.id,
      label: tab.attachment.name || tab.attachment.path,
      kind: 'attachment',
      path: tab.attachment.path,
      active: isActive,
    };
  }
  if (tab.id === SETTINGS_TAB_ID) {
    return { id: tab.id, label: '设置', kind: 'settings', active: isActive };
  }
  if (tab.id === ASSISTANT_TAB_ID) {
    return { id: tab.id, label: 'Tano 助手', kind: 'assistant', active: isActive };
  }
  if (tab.blank) {
    return { id: tab.id, label: '新建标签页', kind: 'blank', active: isActive };
  }
  return {
    id: tab.id,
    label: tab.view?.label ?? (tab.plugins ? '插件中心' : tab.path || tab.id),
    kind: 'view',
    active: isActive,
  };
}

export function bindWorkbenchUiTree(deps: WorkbenchUiTreeBindingDeps): WorkbenchUiTreeHost | undefined {
  if (!isFeatureEnabled('workbenchUiTree')) return undefined;
  const pinia = getActivePinia();
  if (!pinia) return undefined;

  const provider = createWorkbenchShellProvider({
    hostVersion: deps.appVersion,
    supportsVisualFallback: deps.supportsVisualFallback,
    getState() {
      const ws = deps.store.workspace;
      const context = deps.navigationContext.value;
      const activeSection = context === 'home' ? deps.sidebarView.value : deps.workspaceView.value;
      const tabMap = new Map<string, WorkbenchUiTabSnapshot>();
      const activePaneSource = deps.paneSource(deps.store.activePaneId);
      for (const tab of deps.store.tabs) {
        tabMap.set(
          tab.id,
          toTabSnapshot(tab, deps.store.activeId, tab.id === deps.store.activeId ? activePaneSource : false),
        );
      }

      const pluginSidebars: WorkbenchUiSidebarAction[] = (deps.store.pluginViews ?? [])
        .filter(v => v.location === 'sidebar')
        .map(v => ({
          id: `plugin-sidebar:${v.key}`,
          label: v.label,
          active: activeSection === `plugin-sidebar:${v.key}`,
        }));

      const extSidebars: WorkbenchUiSidebarAction[] = (deps.getExtensionSidebarViews?.() ?? []).map(v => ({
        id: v.id,
        label: v.label,
        active: activeSection === v.id,
      }));

      const sidebarNavItems: WorkbenchUiSidebarAction[] =
        context === 'home'
          ? [
              { id: 'plan', label: '计划', active: activeSection === 'plan' },
              ...(deps.mailEnabled
                ? [{ id: MAIL_TAB_ID, label: '邮箱', active: activeSection === MAIL_TAB_ID }]
                : []),
              ...extSidebars,
            ]
          : ws
            ? [
                { id: 'repository', label: '文件', active: activeSection === 'repository' },
                ...(deps.showPlan?.() !== false
                  ? [{ id: 'events', label: '计划', active: activeSection === 'events' }]
                  : []),
                ...(deps.assistantAvailable !== false
                  ? [{ id: 'assistant', label: '助手', active: activeSection === 'assistant' }]
                  : []),
                ...(deps.showPlugins?.() !== false
                  ? [{ id: 'plugin-views', label: '插件', active: activeSection === 'plugin-views' }]
                  : []),
                ...pluginSidebars,
              ]
            : [];

      return {
        context,
        theme: deps.theme.value,
        sidebarOpen: deps.sidebar.value,
        sidebarSection: activeSection,
        sidebarHeaderButtons: [
          ...(context === 'workspace' && ws && deps.openSearch ? [{ id: 'search', label: '查找文档' }] : []),
          ...(context === 'workspace' && ws && deps.openGraph && deps.showGraph?.() !== false
            ? [{ id: 'graph', label: '关系图谱' }]
            : []),
          ...(deps.mailEnabled && deps.openMail ? [{ id: 'mail', label: '邮箱' }] : []),
        ],
        sidebarNavItems,
        // Live Vue workbench relies on Tier 0 real DOM controls in `.sidebar-bottom` (no phantom shadow buttons).
        sidebarFooterButtons: [],
        workspaceId: ws?.id,
        workspaceName: ws?.name,
        workspaceReadOnly: ws?.readOnly,
        activePaneId: deps.store.activePaneId,
        activeTabId: deps.store.activeId,
        layout: deps.store.layout,
        tabs: tabMap,
        homePage: deps.getHomePage?.() ?? null,
        calendarMode: deps.calendarMode?.value,
        auxiliaryWindows: deps.getAuxiliaryWindows?.() ?? [],
        assistantPanel: deps.getAssistantPanel?.(),
        statusBar: deps.getStatusBar?.(),
        modals: deps.getModals(),
        commands: deps.workbenchCommands.value,
        files: ws?.files ?? [],
      };
    },
    selectContext(context) {
      deps.selectContext(context);
    },
    toggleSidebar(open) {
      if (open === undefined || open !== deps.sidebar.value) {
        deps.toggleSidebar();
      }
    },
    selectSidebarSection(section) {
      if (deps.navigationContext.value === 'home' && deps.selectModule) {
        if (section === MAIL_TAB_ID && deps.openMail) deps.openMail();
        else deps.selectModule(section);
      } else {
        deps.selectWorkspaceView(section);
      }
    },
    openSettings(page) {
      deps.openSettings(page);
    },
    openCalendar() {
      deps.openCalendar();
    },
    openMarketplace() {
      deps.openMarketplace();
    },
    openSearch: deps.openSearch,
    openGraph: deps.openGraph,
    openMail: deps.openMail,
    toggleWorkspaceMenu: deps.toggleWorkspaceMenu,
    createNewDocument: deps.createNewDocument,
    createNewFolder: deps.createNewFolder,
    setCalendarMode: deps.selectCalendarMode,
    setAssistantPanel: deps.setAssistantPanel,
    closeAuxiliaryWindow: deps.closeAuxiliaryWindow,
    exitSafeMode: deps.exitSafeMode,
    runPinnedCommand: deps.runPinnedCommand,
    focusPane(paneId) {
      deps.store.focusPane(paneId);
    },
    activateTab(tabId) {
      deps.store.activeId = tabId;
    },
    async closeTab(tabId) {
      await deps.store.close(tabId);
    },
    async saveTab() {
      await deps.store.flush();
    },
    setTabSourceMode(tabId, source) {
      deps.store.activeId = tabId;
      deps.setPaneSource(deps.store.activePaneId, source);
    },
    dockTab(tabId, paneId, side) {
      deps.store.dockTab(tabId, { paneId, side });
    },
    resizeSplit(splitId, ratio) {
      deps.store.resizeSplit(splitId, ratio);
    },
    async openFile(file) {
      await deps.store.openFile(file);
    },
    createBlankTab() {
      return deps.store.createBlankTab();
    },
    closeModal(modalId) {
      deps.closeModal(modalId);
    },
  });

  const host = new WorkbenchUiTreeHost(provider);
  host.getLiveRegistry().setCommandResolver((commandId) => {
    const cmd = deps.workbenchCommands.value.find((item) => item.id === commandId);
    if (!cmd) return undefined;
    return {
      id: cmd.id,
      label: cmd.label,
      available: cmd.available,
      run: async () => {
        await cmd.run();
      },
    };
  });
  const disposers: (() => void)[] = [];

  disposers.push(
    host.registerProvider(
      createDocumentOutlineProvider({
        getDocumentContent: (tabId) => deps.store.tabs.find(t => t.id === tabId)?.document?.content,
        isActiveTab: (tabId) => deps.store.activeId === tabId,
        activateTab: (tabId) => { deps.store.activeId = tabId; },
        jumpToHeading: (index) => { deps.jumpToHeading?.(index); },
      }),
    ),
  );

  disposers.push(
    host.registerProvider(
      createDataTableUiProvider({
        getTableByTabId: (tabId) => {
          if (!isTableTab(tabId)) return undefined;
          const fileId = tableFileId(tabId);
          return deps.store.dataTableRecords?.find(
            rec => rec.fileId === fileId || rec.draft.id === fileId,
          )?.draft;
        },
        getActiveViewId: (tabId) => {
          if (!isTableTab(tabId)) return undefined;
          return getActiveTableViewId(tableFileId(tabId));
        },
        switchView: (tabId, viewId) => {
          if (!isTableTab(tabId)) return;
          deps.store.activeId = tabId;
          setActiveTableViewId(tableFileId(tabId), viewId);
        },
      }),
    ),
  );

  disposers.push(
    host.registerProvider(
      createPluginViewUiProvider({
        getPluginView: (tabId) => {
          const tab = deps.store.tabs.find(t => t.id === tabId);
          const pv = tab?.pluginView;
          if (!pv) return undefined;
          const runtime = deps.store.pluginRuntime?.find(r => r.id === pv.pluginId);
          const viewState = runtime?.views.find(v => v.id === pv.id);
          return {
            pluginId: pv.pluginId,
            viewId: pv.id,
            instanceId: runtime?.instanceId ?? '',
            status: runtime?.status ?? 'idle',
            tree: viewState?.tree,
            hasUiTreeProvider: viewState?.hasUiTreeProvider,
          };
        },
        queryCustomUiTree: (pluginId, viewId) =>
          deps.store.queryPluginUiTree ? deps.store.queryPluginUiTree(pluginId, viewId) : Promise.resolve([]),
        executeCustomUiTreeAction: (pluginId, viewId, nodeId, action, args) =>
          deps.store.executePluginUiTreeAction
            ? deps.store.executePluginUiTreeAction(pluginId, viewId, nodeId, action, args)
            : Promise.reject(new Error('当前工作台未启用插件自定义 UI 树执行器')),
        triggerPluginAction: async (pluginId, instanceId, viewId, action, values) => {
          const workspaceId = deps.store.workspace?.id;
          if (!workspaceId) return;
          await deps.store.interactWithPlugin?.({
            workspaceId,
            pluginId,
            instanceId,
            kind: 'action',
            name: viewId,
            payload: { action, values: values ?? {} },
          });
        },
      }),
    ),
  );

  disposers.push(
    host.registerProvider(
      createSidebarFilesProvider({
        getFiles: () => deps.store.workspace?.files ?? [],
        openFile: (file) => deps.store.openFile(file),
      }),
    ),
  );

  const unregister = registerWorkbenchUiTreeHost(pinia, host);
  if (!host.hasVisualStateProvider()) {
    disposers.push(
      host.setVisualStateProvider(
        createDefaultUiVisualStateProvider({
          nativeDesktop: deps.supportsVisualFallback,
          getSafeMode: () => Boolean(deps.getStatusBar?.()?.safeMode),
        }),
      ),
    );
  }
  if (deps.supportsVisualFallback && !host.capabilities().supportsVisualFallback) {
    disposers.push(
      host.setCaptureHandler(
        createDefaultUiCaptureHandler({
          getSafeMode: () => Boolean(deps.getStatusBar?.()?.safeMode),
        }),
      ),
    );
  }
  try {
    provideUiNodeRegistry(host.getLiveRegistry());
  } catch {
    // Allow binding outside Vue component setup (e.g. headless unit tests).
  }
  onScopeDispose(() => {
    for (const dispose of disposers) dispose();
    unregister();
  });
  return host;
}
