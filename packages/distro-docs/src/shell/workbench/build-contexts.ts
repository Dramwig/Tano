// SPDX-License-Identifier: Apache-2.0
import { computed, type ComputedRef, type Ref } from 'vue';
import type { useDocumentActions } from '../../composables/use-document-actions';
import type { useFileTreeController } from '../../composables/use-file-tree-controller';
import type { useInlineAssistant } from '../use-inline-assistant';
import type { useWorkbenchHelp } from '@tano.page/workbench/shell-workbench';
import type { useWorkbenchHistory } from '@tano.page/workbench/shell-workbench';
import type { useWorkbenchModals } from '../../composables/use-workbench-modals';
import type { useWorkbenchOutline } from '../../composables/use-workbench-outline';
import type { useWorkbenchPreferences } from '@tano.page/workbench/shell-workbench';
import type { useWorkbenchSettings } from '../../composables/use-workbench-settings';
import type { useWorkbenchViews } from '@tano.page/workbench/shell-workbench';
import type { AttachmentService } from '@tano.page/workbench/protocol-registry';
import type { WorkbenchActions, WorkbenchExtensions } from '@tano.page/workbench/runtime';
import type { BuildContextsStorePort } from '@tano.page/workbench/protocol-registry';
import type { WindowContext } from '@tano.page/workbench/windows/context';
import type { useAuxiliaryWindows } from '@tano.page/workbench/shell-workbench';
import type { WorkspaceImportRecord as ImportRecord } from '@tano.page/workbench/stores/ports/workspace-import-port';
import type { WorkbenchCommand } from '@tano.page/workbench/shell-workbench';
import type { useWorkbenchEntryNavigation } from './entry-navigation';
import type { createWorkbenchServiceBridges } from './service-bridges';

export interface BuildWorkbenchContextsDeps<
  TStore extends BuildContextsStorePort = BuildContextsStorePort,
> {
  appVersion: string;
  native: boolean;
  tabsEnabled: boolean;
  isAuxiliaryWindow: boolean;
  localNative: boolean;
  documentationBaseUrl?: string;
  store: TStore;
  extensions: WorkbenchExtensions;
  extensionActions: WorkbenchActions;
  editing: WorkbenchExtensions['editing'];
  attachments?: AttachmentService;
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  activeWindow: Ref<WindowContext>;
  modalWindow: Ref<WindowContext>;
  compactPanes: Ref<boolean>;
  touchLayout: Ref<boolean>;
  sidebar: Ref<boolean>;
  mainColumn: Ref<HTMLElement | undefined>;
  startupPending: Ref<boolean>;
  filesPending: ComputedRef<boolean>;
  sessionPending: ComputedRef<boolean>;
  switchingWorkspace: ComputedRef<boolean>;
  workspaceStatusLabel: ComputedRef<string | null>;
  menu: Ref<boolean>;
  workspaceMenu: Ref<boolean>;
  settingsPanel: Ref<boolean>;
  commandPaletteOpened: Ref<boolean>;
  historyPanel: Ref<boolean>;
  historyPage: Ref<'versions' | 'updates'>;
  importPanel: Ref<boolean>;
  importRecords: Ref<ImportRecord[]>;
  agentPanel: Ref<boolean>;
  recyclePanel: Ref<boolean>;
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
  help: ReturnType<typeof useWorkbenchHelp>;
  reloadWorkbench: () => Promise<void>;
  refreshTab: (tabId: string, paneId?: string) => Promise<void>;
  tabRefreshRevisions: Readonly<Record<string, number>>;
  workbenchCommands: ComputedRef<WorkbenchCommand[]>;
}

export function buildWorkbenchContexts<TStore extends BuildContextsStorePort>(
  deps: BuildWorkbenchContextsDeps<TStore>,
) {
  const {
    appVersion,
    native,
    tabsEnabled,
    isAuxiliaryWindow,
    localNative,
    documentationBaseUrl,
    store,
    extensions,
    extensionActions,
    editing,
    attachments,
    auxiliaryWindows,
    activeWindow,
    modalWindow,
    compactPanes,
    touchLayout,
    sidebar,
    mainColumn,
    startupPending,
    filesPending,
    sessionPending,
    switchingWorkspace,
    workspaceStatusLabel,
    menu,
    workspaceMenu,
    settingsPanel,
    commandPaletteOpened,
    historyPanel,
    historyPage,
    importPanel,
    importRecords,
    agentPanel,
    recyclePanel,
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
    help,
    reloadWorkbench,
    refreshTab,
    tabRefreshRevisions,
    workbenchCommands,
  } = deps;
  const workspace = computed(() => store.workspace);
  const active = computed(() => store.active);
  const activeId = computed(() => store.activeId);
  const activities = computed(() => store.activities);
  const fatal = computed({
    get: () => store.fatal,
    set: (value: string) => {
      store.fatal = value;
    },
  });
  const busy = computed(() => store.busy);
  const {
    extensionViews,
    navigationContext,
    navigationModule,
    workspaceView,
    sidebarView,
    calendar,
    selectContext,
    selectWorkspaceView,
    selectModule,
  } = views;

  // Explicit DOM ref setters (avoid mutating injected contexts directly).
  const setFileTree = (el: unknown) => {
    tree.fileTree.value = (el as typeof tree.fileTree.value | null) ?? undefined;
  };
  const setDocumentMenuElement = (el: unknown) => {
    docs.documentMenuElement.value = (el as HTMLElement | null) ?? undefined;
  };
  const setOutlineSearchInput = (el: unknown) => {
    outlineCtrl.outlineSearchInput.value = (el as HTMLInputElement | null) ?? undefined;
  };
  const setWorkspaceEntryContextMenuElement = (el: unknown) => {
    tree.workspaceEntryContextMenuElement.value = (el as HTMLElement | null) ?? undefined;
  };
  const setPageContextMenuElement = (el: unknown) => {
    docs.pageContextMenuElement.value = (el as HTMLElement | null) ?? undefined;
  };
  const setOutlineContextMenuElement = (el: unknown) => {
    outlineCtrl.outlineContextMenuElement.value = (el as HTMLElement | null) ?? undefined;
  };

  return {
    prefs: {
      tabsEnabled,
      developerMode: prefs.developerMode,
      shortcuts: prefs.shortcuts,
      shortcutHint: prefs.shortcutHint,
      defaultSource: prefs.defaultSource,
      theme: prefs.theme,
      appearance: prefs.appearance,
      appearanceController: prefs.appearanceController,
      visualFontChoice: prefs.visualFontChoice,
      customFontName: prefs.customFontName,
      splitFontSettings: prefs.splitFontSettings,
      revealMarkdown: prefs.revealMarkdown,
      autoSave: prefs.autoSave,
      minimizeToTray: prefs.minimizeToTray,
      toolbarMode: prefs.toolbarMode,
      showPageTitle: prefs.showPageTitle,
      showDocumentProperties: prefs.showDocumentProperties,
      showDocumentDiscussion: prefs.showDocumentDiscussion,
      showAllLineNumbers: prefs.showAllLineNumbers,
      visualFontSize: prefs.visualFontSize,
      sourceFontSize: prefs.sourceFontSize,
      selectedVisualFontFamily: prefs.selectedVisualFontFamily,
      editorPreferences: prefs.editorPreferences,
      limitPageWidth: prefs.limitPageWidth,
      pageWidthWritable: prefs.pageWidthWritable,
      setLimitPageWidth: prefs.setLimitPageWidth,
      workspaceLocked: prefs.workspaceLocked,
      pageLocked: prefs.pageLocked,
      togglePageLock: prefs.togglePageLock,
      toggleWorkspaceLock: prefs.toggleWorkspaceLock,
      resizingSidebar: prefs.resizingSidebar,
      moveSidebarResize: prefs.moveSidebarResize,
      finishSidebarResize: prefs.finishSidebarResize,
      sidebarWidth: prefs.sidebarWidth,
      defaultSidebarWidth: prefs.defaultSidebarWidth,
      SIDEBAR_MIN_WIDTH: prefs.SIDEBAR_MIN_WIDTH,
      sidebarWidthLimit: prefs.sidebarWidthLimit,
      startSidebarResize: prefs.startSidebarResize,
      resizeSidebarWithKeyboard: prefs.resizeSidebarWithKeyboard,
    },
    shell: {
      native,
      store,
      workspace,
      active,
      activeId,
      activities,
      busy,
      auxiliaryWindows,
      activeWindow,
      modalWindow,
      detachedTitle: modals.detachedTitle,
      compactPanes,
      touchLayout,
      isAuxiliaryWindow,
      localNative,
      sidebar,
      toggleSidebar: entryNav.toggleSidebar,
      mainColumn,
      startupPending,
      filesPending,
      sessionPending,
      switchingWorkspace,
      attachments,
      documentationBaseUrl,
      appVersion,
      extensions,
      extensionActions,
      extensionViews,
      viewActions: views.viewActions,
      settingsTabView: views.settingsTabView,
      openHomeView: views.openHomeView,
      navigationContext,
      navigationModule,
      workspaceView,
      sidebarView,
      selectContext,
      selectWorkspaceView,
      selectModule,
      homeContent: views.homeContent,
      homeExtension: views.homeExtension,
      sidebarHeaderItems: views.sidebarHeaderItems,
      sidebarNavigationItems: views.sidebarNavigationItems,
      repositoryActionItems: views.repositoryActionItems,
      documentToolItems: views.documentToolItems,
      topbarVisibilityItems: views.topbarVisibilityItems,
      closeButtonVisibilityMenus: entryNav.closeButtonVisibilityMenus,
      workspaceMenu,
      toggleWorkspaceMenu: entryNav.toggleWorkspaceMenu,
      workspaceStatusLabel,
      openEntry: entryNav.openEntry,
      openBreadcrumbDirectory: entryNav.openBreadcrumbDirectory,
      openReference: entryNav.openReference,
      openSettings: settingsCtrl.openSettings,
      reloadWorkbench,
      refreshTab,
      tabRefreshRevisions,
      openUiTreeInspector: entryNav.openUiTreeInspector,
      openImport: entryNav.openImport,
      openMarketplace: entryNav.openMarketplace,
      openTemplateLibrary: entryNav.openTemplateLibrary,
      dismissTemplateInitialization: entryNav.dismissTemplateInitialization,
      createNewDocument: modals.createNewDocument,
      createNewEntry: modals.createNewEntry,
      detachTab: modals.detachTab,
      createNewWorkspace: modals.createNewWorkspace,
      returnHome: modals.returnHome,
      canNavigatePage: history.canNavigatePage,
      navigatePage: history.navigatePage,
      updates: bridges.updates,
      updateLock: bridges.updateLock,
      butterfly: bridges.butterfly,
      vButterflyPerch: bridges.vButterflyPerch,
      paneButterflyScope: bridges.paneButterflyScope,
      assistant: bridges.assistant,
      assistantPanelMounted: bridges.assistantPanelMounted,
      assistantHosts: bridges.assistantHosts,
      assistantTab: bridges.assistantTab,
      setAssistantHost: bridges.setAssistantHost,
      inlineRunner: bridges.inlineRunner,
      inlineAssistant: inlineAssist.inlineAssistant,
      inlineAssistantPrompt: inlineAssist.inlineAssistantPrompt,
      inlineAssistantState: inlineAssist.inlineAssistantState,
      inlineAssistantError: inlineAssist.inlineAssistantError,
      inlineAssistantMessage: inlineAssist.inlineAssistantMessage,
      submitInlineAssistant: inlineAssist.submitInlineAssistant,
      continueInlineConversation: inlineAssist.continueInlineConversation,
      undoInlineAssistant: inlineAssist.undoInlineAssistant,
      closeInlineAssistant: inlineAssist.closeInlineAssistant,
      plans: bridges.plans,
      calendarScope: calendar.calendarScope,
      planView: calendar.planView,
      calendarPeriod: calendar.calendarPeriod,
      calendarDate: calendar.calendarDate,
      calendarViewportRange: calendar.calendarViewportRange,
      calendarMode: calendar.calendarMode,
      calendarModeOpen: calendar.calendarModeOpen,
      calendarModeLabel: calendar.calendarModeLabel,
      calendarModeOptions: calendar.calendarModeOptions,
      sidebarCalendarDate: calendar.sidebarCalendarDate,
      openCalendar: calendar.openCalendar,
      moveCalendarPeriod: calendar.moveCalendarPeriod,
      selectPlanView: calendar.selectPlanView,
      selectCalendarMode: calendar.selectCalendarMode,
      showCalendarDay: calendar.showCalendarDay,
      showCalendarMonth: calendar.showCalendarMonth,
      showPlanEvent: entryNav.showPlanEvent,
      openPlanArchive: entryNav.openPlanArchive,
      createPluginObject: entryNav.createPluginObject,
      templateSource: entryNav.templateSource,
      templateInitialization: entryNav.templateInitialization,
      workbenchCommands,
      noteCount: help.noteCount,
      helpContext: help.helpContext,
      helpAvailability: help.helpAvailability,
      helpBlocked: help.helpBlocked,
    },
    documents: {
      menu,
      setDocumentMenuElement,
      toggleDocumentMenu: docs.toggleDocumentMenu,
      documentMenuTriggerKeydown: docs.documentMenuTriggerKeydown,
      documentMenuKeydown: docs.documentMenuKeydown,
      openPaneSearch: docs.openPaneSearch,
      editorReadonly: docs.editorReadonly,
      documentUndoAvailable: docs.documentUndoAvailable,
      undoDocument: docs.undoDocument,
      documentRedoAvailable: docs.documentRedoAvailable,
      redoDocument: docs.redoDocument,
      canAddDocumentProperty: docs.canAddDocumentProperty,
      addDocumentProperty: docs.addDocumentProperty,
      paneComments: docs.paneComments,
      openDocumentDiscussion: docs.openDocumentDiscussion,
      paneReadonly: docs.paneReadonly,
      showReferenceGraph: docs.showReferenceGraph,
      referenceGraphTarget: docs.referenceGraphTarget,
      referenceGraphOpened: docs.referenceGraphOpened,
      referenceGraphAnchor: docs.referenceGraphAnchor,
      togglePageOption: docs.togglePageOption,
      exportBusy: docs.exportBusy,
      exportDocument: docs.exportDocument,
      printBusy: docs.printBusy,
      printActiveDocument: docs.printActiveDocument,
      sessionBlocksFileMutation: docs.sessionBlocksFileMutation,
      paneSource: docs.paneSource,
      setPaneSource: docs.setPaneSource,
      paneDocumentStatus: docs.paneDocumentStatus,
      attachmentStatus: entryNav.attachmentStatus,
      currentAttachmentStatus: entryNav.currentAttachmentStatus,
      receiveAttachmentStatus: entryNav.receiveAttachmentStatus,
      documentSuggestions: bridges.documentSuggestions,
      editing,
      suggestionModeBusy: bridges.suggestionModeBusy,
      toggleSuggestionMode: bridges.toggleSuggestionMode,
      setPaneSearch: docs.setPaneSearch,
      paneSourceEditors: docs.paneSourceEditors,
      paneEditors: docs.paneEditors,
      paneSearchRevisions: docs.paneSearchRevisions,
      setPaneElement: docs.setPaneElement,
      assistantTaskActive: inlineAssist.assistantTaskActive,
      beginSelectionTodo: inlineAssist.beginSelectionTodo,
      paneEditorScrolls: docs.paneEditorScrolls,
      paneSelections: docs.paneSelections,
      showSourceTodo: inlineAssist.showSourceTodo,
      openPageContextMenu: docs.openPageContextMenu,
      uploadFile: docs.uploadFile,
      resourceRevision: docs.resourceRevision,
      renameDocumentTitle: docs.renameDocumentTitle,
      insertBlockBelowTitle: docs.insertBlockBelowTitle,
      commentAnchors: docs.commentAnchors,
      paneEditorReady: docs.paneEditorReady,
      paneSourceSelections: docs.paneSourceSelections,
      insertSourceFiles: docs.insertSourceFiles,
      setPaneEditor: docs.setPaneEditor,
      openDocumentLink: docs.openDocumentLink,
      openWikiLink: docs.openWikiLink,
      openBlankBlockAssistant: inlineAssist.openBlankBlockAssistant,
      startDocumentDraft: inlineAssist.startDocumentDraft,
      quickInitialize: docs.quickInitialize,
      chooseInitialTemplate: docs.chooseInitialTemplate,
      setPaneComments: docs.setPaneComments,
      discussWithAssistant: inlineAssist.discussWithAssistant,
      capturePaneCommentSelection: docs.capturePaneCommentSelection,
      focusPaneComment: docs.focusPaneComment,
      paneCommentGeometry: docs.paneCommentGeometry,
      paneScrolls: docs.paneScrolls,
      revealAssistantSelection: docs.revealAssistantSelection,
      openAssistant: inlineAssist.openAssistant,
      showOutline: outlineCtrl.showOutline,
      touchOutlineOpen: outlineCtrl.touchOutlineOpen,
      outlineOnLeft: outlineCtrl.outlineOnLeft,
      hoverOutline: outlineCtrl.hoverOutline,
      outlinePinned: outlineCtrl.outlinePinned,
      outlinePosition: outlineCtrl.outlinePosition,
      openOutlineContextMenu: outlineCtrl.openOutlineContextMenu,
      releaseOutlinePointerFocus: outlineCtrl.releaseOutlinePointerFocus,
      outlineAutoCollapse: outlineCtrl.outlineAutoCollapse,
      outlineSearchOpen: outlineCtrl.outlineSearchOpen,
      setOutlineSearchInput,
      toggleOutlineSearch: outlineCtrl.toggleOutlineSearch,
      toggleOutlinePin: outlineCtrl.toggleOutlinePin,
      outlineSearch: outlineCtrl.outlineSearch,
      visibleOutline: outlineCtrl.visibleOutline,
      jumpToHeading: outlineCtrl.jumpToHeading,
      outline: outlineCtrl.outline,
      activeHeading: outlineCtrl.activeHeading,
      scheduleActiveHeading: outlineCtrl.scheduleActiveHeading,
      toggleOutlineSide: outlineCtrl.toggleOutlineSide,
    },
    treeMenus: {
      setFileTree,
      treeFiles: tree.treeFiles,
      revealedHomeId: tree.revealedHomeId,
      treeDocumentIcons: tree.treeDocumentIcons,
      loadTreeDocumentIcon: tree.loadTreeDocumentIcon,
      selectedEntryIds: tree.selectedEntryIds,
      canDragEntry: tree.canDragEntry,
      treeRename: tree.treeRename,
      renameTreeEntry: tree.renameTreeEntry,
      openTreeEntry: tree.openTreeEntry,
      selectFileTreeEntry: tree.selectFileTreeEntry,
      fileDragStart: tree.fileDragStart,
      fileDragEnd: tree.fileDragEnd,
      fileDragOver: tree.fileDragOver,
      fileDragLeave: tree.fileDragLeave,
      fileDrop: tree.fileDrop,
      draggedEntry: tree.draggedEntry,
      dropFolder: tree.dropFolder,
      dropPlaceholders: tree.dropPlaceholders,
      tabFileDrag: tree.tabFileDrag,
      finishTreeRename: tree.finishTreeRename,
      fileMetadataTarget: tree.fileMetadataTarget,
      openFileContextMenu: tree.openFileContextMenu,
      openDirectoryContextMenu: tree.openDirectoryContextMenu,
      openBreadcrumbContextMenu: tree.openBreadcrumbContextMenu,
      openWorkspaceEntryContextMenu: tree.openWorkspaceEntryContextMenu,
      workspaceDropdownContextMenu: tree.workspaceDropdownContextMenu,
      fileContextMenu: tree.fileContextMenu,
      multipleContextEntries: tree.multipleContextEntries,
      contextEntries: tree.contextEntries,
      fileContextKeydown: tree.fileContextKeydown,
      selectionDeleteDisabled: tree.selectionDeleteDisabled,
      fileContextAction: tree.fileContextAction,
      contextFolderHome: tree.contextFolderHome,
      folderHomeContextAction: tree.folderHomeContextAction,
      fileMutationDisabled: tree.fileMutationDisabled,
      directoryHasManagedFile: tree.directoryHasManagedFile,
      canDuplicateEntry: tree.canDuplicateEntry,
      folderConversionIssue: tree.folderConversionIssue,
      convertDocumentStructure: tree.convertDocumentStructure,
      closeFileContextMenu: tree.closeFileContextMenu,
      fileDeleteDisabled: tree.fileDeleteDisabled,
      directoryContextMenu: tree.directoryContextMenu,
      directoryContextAction: tree.directoryContextAction,
      directoryContextDuplicateDisabled: tree.directoryContextDuplicateDisabled,
      directoryContextRenameDisabled: tree.directoryContextRenameDisabled,
      directoryContextDeleteDisabled: tree.directoryContextDeleteDisabled,
      breadcrumbContextMenu: tree.breadcrumbContextMenu,
      breadcrumbContextFolderHome: tree.breadcrumbContextFolderHome,
      breadcrumbContextAction: tree.breadcrumbContextAction,
      workspaceEntryContextMenu: tree.workspaceEntryContextMenu,
      setWorkspaceEntryContextMenuElement,
      workspaceEntryContextKeydown: tree.workspaceEntryContextKeydown,
      workspaceEntryContextAction: tree.workspaceEntryContextAction,
      pageContextMenu: docs.pageContextMenu,
      setPageContextMenuElement,
      pageContextKeydown: docs.pageContextKeydown,
      outlineContextMenu: outlineCtrl.outlineContextMenu,
      setOutlineContextMenuElement,
      outlineContextKeydown: outlineCtrl.outlineContextKeydown,
    },
    modals: {
      modal: modals.modal,
      showModal: modals.showModal,
      modalBusy: modals.modalBusy,
      modalTitle: modals.modalTitle,
      input: modals.input,
      setModalInputElement: modals.setModalInputElement,
      searchResults: modals.searchResults,
      openSearchResult: modals.openSearchResult,
      searchHighlightParts: modals.searchHighlightParts,
      searchResultLocation: modals.searchResultLocation,
      searching: modals.searching,
      searchError: modals.searchError,
      submitModal: modals.submitModal,
      modalDeleteEntries: modals.modalDeleteEntries,
      modalTarget: modals.modalTarget,
      modalError: modals.modalError,
      removeDocument: modals.removeDocument,
      settingsPanel,
      openingSettingsWindow: settingsCtrl.openingSettingsWindow,
      openSettingsTab: settingsCtrl.openSettingsTab,
      openSettingsInNewWindow: settingsCtrl.openSettingsInNewWindow,
      settingsPage: settingsCtrl.settingsPage,
      settingsContext: settingsCtrl.settingsContext,
      settingsAction: settingsCtrl.settingsAction,
      workspaceExporting: modals.workspaceExporting,
      workspaceExportError: modals.workspaceExportError,
      workspaceDeletionError: modals.workspaceDeletionError,
      deleteWorkspace: modals.deleteWorkspace,
      exportWorkspace: modals.exportWorkspace,
      commandPaletteOpened,
      importPanel,
      importRecords,
      recyclePanel,
      agentPanel,
      selectedDiff,
      historyPanel,
      historyPage,
      objectDetail: entryNav.objectDetail,
      openObjectReference: entryNav.openObjectReference,
      planArchiveOpen: entryNav.planArchiveOpen,
      planDetail: entryNav.planDetail,
      openPlanReference: entryNav.openPlanReference,
      selectionTodo: inlineAssist.selectionTodo,
      fatal,
    },
  };
}
