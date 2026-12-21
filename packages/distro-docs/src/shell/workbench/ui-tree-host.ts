// SPDX-License-Identifier: Apache-2.0
import type { ComputedRef, Ref } from 'vue';
import type { useDocumentActions } from '../../composables/use-document-actions';
import type { useInlineAssistant } from '@tano.page/workbench/composables/use-inline-assistant';
import type { useWorkbenchModals } from '../../composables/use-workbench-modals';
import type { useWorkbenchOutline } from '../../composables/use-workbench-outline';
import type { useWorkbenchPreferences } from '@tano.page/workbench/composables/use-workbench-preferences';
import type { useWorkbenchSettings } from '../../composables/use-workbench-settings';
import type { useWorkbenchViews } from '@tano.page/workbench/composables/use-workbench-views';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { UiTreeHostStorePort } from '@tano.page/workbench/shell/contracts/workbench-store';
import type { ObjectRecord } from '@tano.page/workbench/shell/contracts/workbench-session';
import { bindWorkbenchUiTree } from '@tano.page/workbench/ui-tree';
import type { useAuxiliaryWindows } from '@tano.page/workbench/windows/manager';
import type { WorkbenchContributionRegistry } from '@tano.page/workbench/shell/contributions/registry';
import type { WorkbenchAssistantHandle, WorkbenchPlansService } from '@tano.page/workbench/shell/contributions/types';
import type { WorkbenchCommand } from '@tano.page/workbench/shell/navigation/command-palette';

export interface WorkbenchUiTreeHostDeps {
  appVersion: string;
  native: boolean;
  mobile: boolean;
  contributions: WorkbenchContributionRegistry;
  store: UiTreeHostStorePort;
  assistant: WorkbenchAssistantHandle;
  plans: WorkbenchPlansService;
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  prefs: ReturnType<typeof useWorkbenchPreferences>;
  views: ReturnType<typeof useWorkbenchViews>;
  docs: ReturnType<typeof useDocumentActions>;
  outlineCtrl: ReturnType<typeof useWorkbenchOutline>;
  inlineAssist: ReturnType<typeof useInlineAssistant>;
  modals: ReturnType<typeof useWorkbenchModals>;
  settingsCtrl: ReturnType<typeof useWorkbenchSettings>;
  sidebar: Ref<boolean>;
  workspaceMenu: Ref<boolean>;
  settingsPanel: Ref<boolean>;
  commandPaletteOpened: Ref<boolean>;
  importPanel: Ref<boolean>;
  recyclePanel: Ref<boolean>;
  agentPanel: Ref<boolean>;
  historyPanel: Ref<boolean>;
  selectedDiff: Ref<{ title: string; before: string; after: string } | undefined>;
  objectDetail: Ref<{ record?: ObjectRecord; initialType?: string } | undefined>;
  planArchiveOpen: Ref<boolean>;
  planDetail: Ref<ObjectRecord | undefined>;
  workbenchCommands: ComputedRef<WorkbenchCommand[]>;
  openMarketplace: () => void;
  toggleWorkspaceMenu: () => void;
}

export function bindWorkbenchShellUiTree(deps: WorkbenchUiTreeHostDeps) {
  const {
    appVersion,
    native,
    mobile,
    contributions,
    store,
    assistant,
    plans,
    auxiliaryWindows,
    prefs,
    views,
    docs,
    outlineCtrl,
    inlineAssist,
    modals,
    settingsCtrl,
    sidebar,
    workspaceMenu,
    settingsPanel,
    commandPaletteOpened,
    importPanel,
    recyclePanel,
    agentPanel,
    historyPanel,
    selectedDiff,
    objectDetail,
    planArchiveOpen,
    planDetail,
    workbenchCommands,
    openMarketplace,
    toggleWorkspaceMenu,
  } = deps;
  const {
    extensionViews,
    navigationContext,
    workspaceView,
    sidebarView,
    calendar,
    selectContext,
    selectWorkspaceView,
    selectModule,
  } = views;

  bindWorkbenchUiTree({
    appVersion,
    supportsVisualFallback: native && !mobile,
    theme: prefs.theme,
    sidebar,
    toggleSidebar: () => {
      sidebar.value = !sidebar.value;
      workspaceMenu.value = false;
    },
    navigationContext,
    selectContext,
    sidebarView,
    workspaceView,
    selectWorkspaceView: (view) => selectWorkspaceView(view as Parameters<typeof selectWorkspaceView>[0]),
    selectModule: (moduleId) => selectModule(moduleId as Parameters<typeof selectModule>[0]),
    openSettings: (page) => settingsCtrl.openSettings(page as Parameters<typeof settingsCtrl.openSettings>[0]),
    openCalendar: calendar.openCalendar,
    openMarketplace,
    openSearch: () => modals.showModal('search'),
    openGraph: async () => {
      const command = contributions.get('commands', 'workbench.graph');
      if (!command || !('run' in command) || command.available === false) throw new Error(t('该模块已停用'));
      await command.run();
    },
    openMail: () => views.openHomeView('view:mail'),
    toggleWorkspaceMenu,
    createNewDocument: modals.createNewDocument,
    createNewFolder: () => modals.createNewEntry('folder'),
    mailEnabled: () => !!contributions.get('views', 'view:mail'),
    assistantAvailable: () => !!contributions.get('navigation', 'assistant')?.available,
    showGraph: () => contributions.entries('navigation').some(item => item.id === 'graph' && item.available !== false),
    planAvailable: () => !!contributions.get('navigation', 'plan'),
    showPlan: () => contributions.entries('navigation').some(item => item.id === 'events' && item.available !== false),
    showPlugins: () => contributions.entries('navigation').some(item => item.id === 'plugin-views' && item.available !== false),
    getExtensionSidebarViews: () =>
      extensionViews
        .filter((v) => v.sidebar && store.workspaceSettings.showCollaborationViews)
        .map((v) => ({ id: v.id, label: v.label })),
    getHomePage: () => {
      if (navigationContext.value !== 'home' || !views.homeContent.value) return null;
      const content = views.homeContent.value;
      if (content === 'calendar') return { id: 'calendar', label: t('计划与日历'), kind: 'calendar' };
      if (content === 'view:mail') return { id: 'mail', label: t('邮箱'), kind: 'mail' };
      const ext = views.homeExtension.value;
      if (ext) return { id: ext.id, label: ext.label, kind: 'extension' };
      return null;
    },
    calendarMode: calendar.calendarMode,
    selectCalendarMode: (mode) =>
      calendar.selectCalendarMode(mode as Parameters<typeof calendar.selectCalendarMode>[0]),
    getAssistantPanel: () => ({
      available: !!contributions.get('regions', 'assistant-panel') && assistant.available,
      opened: !!contributions.get('regions', 'assistant-panel') && assistant.opened,
      displayMode: assistant.displayMode,
      busy: assistant.busy,
      sessionTitle: assistant.session?.title,
    }),
    setAssistantPanel: (action, displayMode) => {
      if (action === 'close') {
        assistant.opened = false;
        return;
      }
      if (action === 'new_session') {
        assistant.opened = true;
        assistant.newSession();
        return;
      }
      if (displayMode && ['floating', 'sidebar', 'fullscreen', 'window'].includes(displayMode)) {
        assistant.setDisplayMode(displayMode as Parameters<typeof assistant.setDisplayMode>[0]);
      }
      assistant.opened = true;
    },
    getAuxiliaryWindows: () =>
      [...auxiliaryWindows.entries.values()]
        .filter((entry) => entry.kind !== 'devtools')
        .map((entry) => {
          const layoutEntry = entry.kind === 'tab' ? store.windowLayouts[entry.id] : undefined;
          return {
            id: entry.id,
            kind: entry.kind as 'tab' | 'settings' | 'assistant',
            title: entry.aux.document.title || entry.id,
            ...(layoutEntry
              ? { layout: layoutEntry.layout, activePaneId: layoutEntry.activePaneId }
              : {}),
          };
        }),
    closeAuxiliaryWindow: async (windowId) => {
      await auxiliaryWindows.close(windowId);
    },
    getStatusBar: () => ({
      safeMode: store.overlaySnapshot?.safeMode,
      items: (store.pluginStatusBarItems ?? []).map((item) => ({
        id: item.id,
        pluginId: item.pluginId,
        text: item.text,
        tooltip: item.tooltip,
      })),
      pinnedCommands: (store.overlaySnapshot?.pinnedCommands ?? []).map((cmd) => ({
        id: cmd.id,
        label: cmd.label,
        command: cmd.command,
      })),
    }),
    exitSafeMode: () => store.setSafeMode(false),
    runPinnedCommand: async (commandId) => {
      const cmd = workbenchCommands.value.find((item) => item.id === commandId && item.available !== false);
      if (cmd) await cmd.run();
    },
    workbenchCommands,
    paneSource: docs.paneSource,
    setPaneSource: docs.setPaneSource,
    paneReadonly: (tabId) => {
      const doc = store.tabs.find((tab) => tab.id === tabId)?.document;
      return doc ? docs.paneReadonly(doc) : false;
    },
    jumpToHeading: outlineCtrl.jumpToHeading,
    getModals: () => {
      const list: { id: string; label: string }[] = [];
      if (modals.modal.value) list.push({ id: String(modals.modal.value), label: modals.modalTitle.value || String(modals.modal.value) });
      if (settingsPanel.value) list.push({ id: 'settings', label: t('设置') });
      if (commandPaletteOpened.value) list.push({ id: 'command-palette', label: t('命令面板') });
      if (importPanel.value) list.push({ id: 'import', label: t('导入文档') });
      if (recyclePanel.value) list.push({ id: 'recycle', label: t('回收站') });
      if (agentPanel.value) list.push({ id: 'agent', label: t('Agent 面板') });
      if (selectedDiff.value) list.push({ id: 'diff', label: selectedDiff.value.title || t('差异对比') });
      if (historyPanel.value) list.push({ id: 'history', label: t('文档历史') });
      if (objectDetail.value) list.push({ id: 'object-detail', label: objectDetail.value.record?.object.name || t('对象详情') });
      if (planArchiveOpen.value) list.push({ id: 'plan-archive', label: t('计划归档') });
      if (plans.syncDialogOpen) list.push({ id: 'plan-connections', label: t('日历与计划同步') });
      if (planDetail.value) list.push({ id: 'plan-detail', label: planDetail.value.object.name || t('计划详情') });
      if (inlineAssist.selectionTodo.value) list.push({ id: 'selection-todo', label: t('划词待办') });
      if (docs.referenceGraphOpened.value) list.push({ id: 'reference-graph', label: t('引用关系浮层') });
      if (store.activePluginDialog) {
        const dialogTitle = 'title' in store.activePluginDialog.options && typeof store.activePluginDialog.options.title === 'string'
          ? store.activePluginDialog.options.title
          : store.activePluginDialog.pluginName;
        list.push({ id: 'plugin-dialog', label: dialogTitle || t('插件对话框') });
      }
      if (workspaceMenu.value) list.push({ id: 'workspace-menu', label: t('工作区菜单') });
      return list;
    },
    closeModal: (modalId) => {
      if (modalId === 'settings') settingsPanel.value = false;
      else if (modalId === 'command-palette') commandPaletteOpened.value = false;
      else if (modalId === 'import') importPanel.value = false;
      else if (modalId === 'recycle') recyclePanel.value = false;
      else if (modalId === 'agent') agentPanel.value = false;
      else if (modalId === 'diff') selectedDiff.value = undefined;
      else if (modalId === 'history') historyPanel.value = false;
      else if (modalId === 'object-detail') objectDetail.value = undefined;
      else if (modalId === 'plan-archive') planArchiveOpen.value = false;
      else if (modalId === 'plan-connections') plans.closeSyncDialog();
      else if (modalId === 'plan-detail') planDetail.value = undefined;
      else if (modalId === 'selection-todo') inlineAssist.selectionTodo.value = undefined;
      else if (modalId === 'reference-graph') docs.referenceGraphOpened.value = false;
      else if (modalId === 'plugin-dialog') {
        if (store.activePluginDialog) {
          store.resolvePluginDialog(
            store.activePluginDialog.id,
            store.activePluginDialog.kind === 'confirm' ? false : null,
          );
        }
      }
      else if (modalId === 'workspace-menu') workspaceMenu.value = false;
      else if (modals.modal.value && String(modals.modal.value) === modalId) modals.modal.value = '';
    },
    store,
  });
}
