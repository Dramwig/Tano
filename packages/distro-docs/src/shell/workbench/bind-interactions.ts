// SPDX-License-Identifier: Apache-2.0
import type { ComputedRef, Ref } from 'vue';
import type { WorkspaceAdapter } from '@tano.page/protocol';
import type { useDocumentActions } from '../../composables/use-document-actions';
import type { useFileTreeController } from '../../composables/use-file-tree-controller';
import type { useInlineAssistant } from '@tano.page/workbench/composables/use-inline-assistant';
import { useWorkbenchHelp } from '@tano.page/workbench/composables/use-workbench-help';
import type { useWorkbenchHistory } from '@tano.page/workbench/composables/use-workbench-history';
import { useWorkbenchLifecycle } from '../../composables/use-workbench-lifecycle';
import type { useWorkbenchModals } from '../../composables/use-workbench-modals';
import type { useWorkbenchOutline } from '../../composables/use-workbench-outline';
import type { useWorkbenchPreferences } from '@tano.page/workbench/composables/use-workbench-preferences';
import type { useWorkbenchSettings } from '../../composables/use-workbench-settings';
import { useWorkbenchShortcuts } from '@tano.page/workbench/composables/use-workbench-shortcuts';
import type { useWorkbenchViews } from '@tano.page/workbench/composables/use-workbench-views';
import type { WorkbenchExtensions } from '@tano.page/workbench/runtime';
import type {
  WorkbenchHelpStorePort,
  WorkbenchLifecycleStorePort,
  WorkbenchShortcutsStorePort,
} from '@tano.page/workbench/shell/contracts/workbench-store';
import type { WindowContext } from '@tano.page/workbench/windows/context';
import type { useAuxiliaryWindows } from '@tano.page/workbench/windows/manager';
import type { retainWorkbenchSession } from '@tano.page/workbench/shell/workbench-session';
import type { useWorkbenchEntryNavigation } from './entry-navigation';
import type { createWorkbenchServiceBridges } from './service-bridges';

export interface BindWorkbenchInteractionsDeps {
  props: {
    initialWorkspace?: string;
    resolveInitialWorkspace?: () => Promise<string | undefined>;
    createWorkspace?: boolean;
  };
  emitReady: () => void;
  mainWindow: WindowContext;
  activeWindow: Ref<WindowContext>;
  modalWindow: Ref<WindowContext>;
  isAuxiliaryWindow: boolean;
  localNative: boolean;
  store: WorkbenchShortcutsStorePort & WorkbenchHelpStorePort & WorkbenchLifecycleStorePort;
  workspaceAdapter: WorkspaceAdapter;
  extensions: WorkbenchExtensions;
  editing: WorkbenchExtensions['editing'];
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  workbenchSession: ReturnType<typeof retainWorkbenchSession>;
  compactPanes: Ref<boolean>;
  sidebar: Ref<boolean>;
  startupPending: Ref<boolean>;
  menu: Ref<boolean>;
  workspaceMenu: Ref<boolean>;
  settingsPanel: Ref<boolean>;
  commandPaletteOpened: Ref<boolean>;
  importPanel: Ref<boolean>;
  agentPanel: Ref<boolean>;
  recyclePanel: Ref<boolean>;
  historyPanel: Ref<boolean>;
  historyPage: Ref<'versions' | 'updates'>;
  selectedDiff: Ref<{
    title: string;
    before: string;
    after: string;
    beforeLabel?: string;
    afterLabel?: string;
  } | undefined>;
  bridges: ReturnType<typeof createWorkbenchServiceBridges>;
  entryNav: ReturnType<typeof useWorkbenchEntryNavigation>;
  prefs: ReturnType<typeof useWorkbenchPreferences>;
  views: ReturnType<typeof useWorkbenchViews>;
  docs: ReturnType<typeof useDocumentActions>;
  outlineCtrl: ReturnType<typeof useWorkbenchOutline>;
  inlineAssist: ReturnType<typeof useInlineAssistant>;
  tree: ReturnType<typeof useFileTreeController>;
  modals: ReturnType<typeof useWorkbenchModals>;
  settingsCtrl: ReturnType<typeof useWorkbenchSettings>;
  history: ReturnType<typeof useWorkbenchHistory>;
  updateLock: ComputedRef<boolean>;
}

export function bindWorkbenchInteractions(deps: BindWorkbenchInteractionsDeps) {
  const {
    props,
    emitReady,
    mainWindow,
    activeWindow,
    modalWindow,
    isAuxiliaryWindow,
    localNative,
    store,
    workspaceAdapter,
    extensions,
    editing,
    auxiliaryWindows,
    workbenchSession,
    compactPanes,
    sidebar,
    startupPending,
    menu,
    workspaceMenu,
    settingsPanel,
    commandPaletteOpened,
    importPanel,
    agentPanel,
    recyclePanel,
    historyPanel,
    historyPage,
    selectedDiff,
    bridges,
    entryNav,
    prefs,
    views,
    docs,
    outlineCtrl,
    inlineAssist,
    tree,
    modals,
    settingsCtrl,
    history,
    updateLock,
  } = deps;
  const { assistant, inlineRunner, agentInbox, plans, updates } = bridges;
  const { extensionViews, navigation, navigationContext, navigationModule, sidebarView, calendar, selectContext, selectModule } = views;

  const { workbenchCommands } = useWorkbenchShortcuts({
    openUiTreeInspector: entryNav.openUiTreeInspector,
    store,
    assistant,
    extensions,
    editing,
    auxiliaryWindows,
    mainWindow,
    activeWindow,
    modalWindow,
    isAuxiliaryWindow,
    compactPanes,
    sidebar,
    sidebarView,
    navigationContext,
    shortcuts: prefs.shortcuts,
    updateLock,
    editorReadonly: docs.editorReadonly,
    source: docs.source,
    revealMarkdown: prefs.revealMarkdown,
    pageLocked: prefs.pageLocked,
    workspaceLocked: prefs.workspaceLocked,
    limitPageWidth: prefs.limitPageWidth,
    pageWidthWritable: prefs.pageWidthWritable,
    showOutline: outlineCtrl.showOutline,
    showDocumentProperties: prefs.showDocumentProperties,
    editor: docs.editor,
    paneEditors: docs.paneEditors,
    paneEditorScrolls: docs.paneEditorScrolls,
    paneSearches: docs.paneSearches,
    paneSelections: docs.paneSelections,
    documentUndoAvailable: docs.documentUndoAvailable,
    documentRedoAvailable: docs.documentRedoAvailable,
    exportBusy: docs.exportBusy,
    printBusy: docs.printBusy,
    menu,
    workspaceMenu,
    settingsPanel,
    commandPaletteOpened,
    importPanel,
    agentPanel,
    objectDetail: entryNav.objectDetail,
    planArchiveOpen: entryNav.planArchiveOpen,
    recyclePanel,
    historyPanel,
    historyPage,
    referenceGraphOpened: docs.referenceGraphOpened,
    touchOutlineOpen: outlineCtrl.touchOutlineOpen,
    calendarModeOpen: calendar.calendarModeOpen,
    selectedDiff,
    selectionTodo: inlineAssist.selectionTodo,
    modal: modals.modal,
    modalBusy: modals.modalBusy,
    fileContextMenu: tree.fileContextMenu,
    directoryContextMenu: tree.directoryContextMenu,
    breadcrumbContextMenu: tree.breadcrumbContextMenu,
    workspaceEntryContextMenu: tree.workspaceEntryContextMenu,
    pageContextMenu: docs.pageContextMenu,
    outlineContextMenu: outlineCtrl.outlineContextMenu,
    fileTree: tree.fileTree,
    selectedEntryIds: tree.selectedEntryIds,
    selectionAnchorId: tree.selectionAnchorId,
    selectedEntries: tree.selectedEntries,
    showModal: modals.showModal,
    createNewDocument: modals.createNewDocument,
    createNewEntry: modals.createNewEntry,
    detachTab: modals.detachTab,
    openImport: entryNav.openImport,
    openTemplateLibrary: entryNav.openTemplateLibrary,
    exportDocument: docs.exportDocument,
    printActiveDocument: docs.printActiveDocument,
    openPaneSearch: docs.openPaneSearch,
    undoDocument: docs.undoDocument,
    redoDocument: docs.redoDocument,
    toggleAssistant: inlineAssist.toggleAssistant,
    togglePageLock: prefs.togglePageLock,
    setLimitPageWidth: prefs.setLimitPageWidth,
    openDocumentDiscussion: docs.openDocumentDiscussion,
    toggleSidebar: entryNav.toggleSidebar,
    selectContext,
    toggleWorkspaceMenu: entryNav.toggleWorkspaceMenu,
    selectModule,
    openCalendar: calendar.openCalendar,
    openSettings: settingsCtrl.openSettings,
    closeFileContextMenu: tree.closeFileContextMenu,
    closeDirectoryContextMenu: tree.closeDirectoryContextMenu,
    closeBreadcrumbContextMenu: tree.closeBreadcrumbContextMenu,
    closeWorkspaceEntryContextMenu: tree.closeWorkspaceEntryContextMenu,
    closePageContextMenu: docs.closePageContextMenu,
    closeOutlineContextMenu: outlineCtrl.closeOutlineContextMenu,
    fileMutationDisabled: tree.fileMutationDisabled,
    directoryHasManagedFile: tree.directoryHasManagedFile,
    startTreeRename: tree.startTreeRename,
    removeDocuments: modals.removeDocuments,
    selectActiveFileInTree: tree.selectActiveFileInTree,
    canNavigatePage: history.canNavigatePage,
    navigatePage: history.navigatePage,
    constrainSidebarToViewport: prefs.constrainSidebarToViewport,
  });

  const help = useWorkbenchHelp({
    store,
    assistant,
    plans,
    workspaceAdapter,
    editing,
    compactPanes,
    sidebarView,
    activeExtensionView: views.activeExtensionView,
    editorReadonly: docs.editorReadonly,
    source: docs.source,
    workspaceMenu,
    menu,
    modal: modals.modal,
    settingsPanel,
    importPanel,
    agentPanel,
    objectDetail: entryNav.objectDetail,
    planArchiveOpen: entryNav.planArchiveOpen,
    selectedDiff,
    selectionTodo: inlineAssist.selectionTodo,
    recyclePanel,
    referenceGraphOpened: docs.referenceGraphOpened,
    fileContextMenu: tree.fileContextMenu,
    directoryContextMenu: tree.directoryContextMenu,
    pageContextMenu: docs.pageContextMenu,
    outlineContextMenu: outlineCtrl.outlineContextMenu,
    resizingSidebar: prefs.resizingSidebar,
    draggedEntry: tree.draggedEntry,
    updateLock,
  });

  useWorkbenchLifecycle({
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
    minimizeToTray: prefs.minimizeToTray,
    startupPending,
    compactPanes,
    sidebar,
    navigationContext,
    navigationModule,
    restoreNavigation: navigation.restore,
    homeModule: navigation.homeModule,
    getPersonalPlanScope: views.getPersonalPlanScope,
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
  });

  return { workbenchCommands, help };
}
