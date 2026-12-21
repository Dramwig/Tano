// SPDX-License-Identifier: Apache-2.0
import { getActivePinia } from 'pinia';
import { onScopeDispose, watch, type Ref } from 'vue';
import type { DataTable, FileEntry, PluginViewNode, WorkspaceLayout } from '@tano.page/protocol';
import type { PluginUiTreeContext } from '@tano.page/protocol/plugin-sdk';
import { registerWorkbenchUiTreeHost } from '../runtime';
import { SETTINGS_TAB_ID } from '../settings/settings-tab';
import { useWorkbenchContributions } from '../shell/contributions/registry';
import type { DockSide } from '../shells/workbench/layout/pane-layout';
import type { WorkbenchCommand } from '../shells/workbench/navigation/command-palette';
import type { DocumentTab } from '../shell/contracts/workbench-session';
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
  mailEnabled?: () => boolean;
  assistantAvailable?: () => boolean;
  showGraph?: () => boolean;
  planAvailable?: () => boolean;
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
  paneSource: (tabId: string) => boolean;
  setPaneSource: (tabId: string, source: boolean) => void;
  paneReadonly?: (tabId: string) => boolean;
  jumpToHeading?: (index: number) => void;
  getModals: () => WorkbenchUiModalSnapshot[];
  closeModal: (modalId: string) => void;
  store: {
    workspace: { id: string; name: string; readOnly?: boolean; files: readonly FileEntry[] } | null;
    activePaneId: string;
    activeId: string;
    layout: WorkspaceLayout;
    tabs: readonly DocumentTab[];
    pluginViews?: readonly { key: string; label: string; location?: string; pluginId?: string; id?: string }[];
    pluginCodeBlockRenderers?: readonly {
      key: string;
      pluginId: string;
      pluginName: string;
      instanceId: string;
      languages: readonly string[];
      view: string;
      label?: string;
    }[];
    activePluginSidebar?: string;
    activeDocumentPluginSidebar?: string;
    dataTableRecords?: readonly { fileId?: string; draft: DataTable }[];
    pluginRuntime?: readonly {
      id: string;
      instanceId: string;
      status: string;
      views: readonly {
        id: string;
        tree?: PluginViewNode;
        hasUiTreeProvider?: boolean;
        custom?: { state: unknown };
      }[];
    }[];
    queryPluginUiTree?: (pluginId: string, viewId: string, context?: PluginUiTreeContext) => Promise<unknown[]>;
    executePluginUiTreeAction?: (
      pluginId: string,
      viewId: string,
      nodeId: string,
      action: string,
      args: Record<string, unknown>,
      context?: PluginUiTreeContext,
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

function toTabSnapshot(
  tab: DocumentTab,
  activeId: string,
  sourceMode: boolean,
  isBufferDirty?: (uri: string) => boolean,
): WorkbenchUiTabSnapshot {
  const isActive = tab.id === activeId;
  if (tab.document) {
    const fileName = tab.document.path.split('/').pop() || tab.document.path || tab.id;
    const dirty = isBufferDirty?.(`file:${tab.document.id}`)
      ?? (!!tab.document.creating || tab.document.content !== tab.document.base.content);
    return {
      id: tab.id,
      label: fileName,
      kind: 'document',
      path: tab.document.path,
      dirty,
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
  if (tab.id === 'view:mail') {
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
  if (tab.id === 'view:assistant') {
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
  const pinia = getActivePinia();
  if (!pinia) return undefined;

  const provider = createWorkbenchShellProvider({
    hostVersion: deps.appVersion,
    supportsVisualFallback: deps.supportsVisualFallback,
    getState() {
      const ws = deps.store.workspace;
      const context = deps.navigationContext.value;
      const activeSection = context === 'home' ? deps.sidebarView.value : deps.workspaceView.value;
      const home = deps.getHomePage?.();
      const retiredHome = (home?.kind === 'calendar' && deps.planAvailable?.() === false)
        || (home?.kind === 'mail' && deps.mailEnabled?.() === false);
      const tabMap = new Map<string, WorkbenchUiTabSnapshot>();
      const hasBuffers = contributions.entries('buffers').length > 0;
      const isBufferDirty = hasBuffers ? (uri: string) => contributions.isBufferDirty(uri) : undefined;
      for (const tab of deps.store.tabs) {
        tabMap.set(
          tab.id,
          toTabSnapshot(tab, deps.store.activeId, deps.paneSource(tab.id), isBufferDirty),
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
              ...(deps.planAvailable?.() !== false ? [{ id: 'plan', label: '计划', active: activeSection === 'plan' }] : []),
              ...(deps.mailEnabled?.()
                ? [{ id: 'view:mail', label: '邮箱', active: activeSection === 'view:mail' }]
                : []),
              ...extSidebars,
            ]
          : ws
            ? [
                { id: 'repository', label: '文件', active: activeSection === 'repository' },
                ...(deps.planAvailable?.() !== false && deps.showPlan?.() !== false
                  ? [{ id: 'events', label: '计划', active: activeSection === 'events' }]
                  : []),
                ...(deps.assistantAvailable?.() !== false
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
        planAvailable: deps.planAvailable?.() !== false,
        sidebarHeaderButtons: [
          ...(context === 'workspace' && ws && deps.openSearch ? [{ id: 'search', label: '查找文档' }] : []),
          ...(context === 'workspace' && ws && deps.openGraph && deps.showGraph?.() !== false
            ? [{ id: 'graph', label: '关系图谱' }]
            : []),
          ...(deps.mailEnabled?.() && deps.openMail ? [{ id: 'mail', label: '邮箱' }] : []),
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
        homePage: retiredHome ? null : home ?? null,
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
        if (section === 'view:mail' && deps.openMail) deps.openMail();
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
      deps.setPaneSource(tabId, source);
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

  const contributions = useWorkbenchContributions(pinia);
  // Expose stable `module:<id>` AUTP subtree roots for all registered modules (ADR 0007 S6).
  disposers.push(host.setModuleRootIdsProvider(() => contributions.groupIds()));
  disposers.push(watch(
    () => contributions.groupIds().join('|'),
    () => host.bumpRevision(),
    { flush: 'sync' },
  ));
  // The shell provider survives module replacement. Invalidate references
  // synchronously, even if a removed item reappears with the same id.
  disposers.push(watch(
    () => [deps.planAvailable?.(), deps.showPlan?.(), deps.assistantAvailable?.(),
      deps.showPlugins?.(), deps.mailEnabled?.(), deps.showGraph?.()],
    () => host.bumpRevision(),
    { flush: 'sync' },
  ));
  disposers.push(watch(
    () => contributions.entries('uiTreeProviders'),
    (providers, _, onCleanup) => {
      const removeProviders = providers.map(provider => host.registerProvider(provider.create(deps)));
      onCleanup(() => removeProviders.forEach(remove => remove()));
    },
    { immediate: true, flush: 'sync' },
  ));
  // Bump AUTP revision whenever plugin runtime, slots, code block renderers, or active document content changes
  // so stale refs/revisions are invalidated immediately upon deactivate, hot-swap, doc switch, or block deletion.
  disposers.push(watch(
    () => {
      const activeDoc = deps.store.tabs.find(tab => tab.id === deps.store.activeId)?.document;
      const runtimeSig = (deps.store.pluginRuntime ?? [])
        .map(rt =>
          `${rt.id}:${rt.instanceId}:${rt.status}:${rt.views.map(v => `${v.id}:${v.hasUiTreeProvider ? 1 : 0}:${v.tree ? 1 : 0}:${v.custom ? 1 : 0}`).join(',')}`,
        )
        .join('|');
      const blockSig = (deps.store.pluginCodeBlockRenderers ?? [])
        .map(r => `${r.key}:${r.instanceId}`)
        .join('|');
      return `${deps.store.activeId}|${deps.store.activePluginSidebar ?? ''}|${deps.store.activeDocumentPluginSidebar ?? ''}|${runtimeSig}|${blockSig}|${activeDoc?.content.length ?? -1}`;
    },
    () => {
      host.bumpRevision();
    },
    { flush: 'sync' },
  ));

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
