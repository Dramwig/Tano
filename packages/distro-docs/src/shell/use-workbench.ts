// SPDX-License-Identifier: Apache-2.0
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { getActivePinia, storeToRefs } from 'pinia';
import { version as appVersion } from '../../package.json';
import { useDocumentActions } from '../composables/use-document-actions';
import { useFileTreeController } from '../composables/use-file-tree-controller';
import { useInlineAssistant } from '@tano.page/workbench/composables/use-inline-assistant';
import { useWorkbenchHistory } from '@tano.page/workbench/composables/use-workbench-history';
import { useWorkbenchModals } from '../composables/use-workbench-modals';
import { useWorkbenchOutline } from '../composables/use-workbench-outline';
import { useWorkbenchPreferences } from '@tano.page/workbench/composables/use-workbench-preferences';
import { useWorkbenchSettings } from '../composables/use-workbench-settings';
import { useWorkbenchViews } from '@tano.page/workbench/composables/use-workbench-views';
import { resolveCompositionSession } from '@tano.page/workbench/distro/composition';
import { resolveResourceUri } from '@tano.page/workbench/distro';
import { t } from '@tano.page/workbench/i18n/i18n';
import { mobile } from '@tano.page/workbench/platform/platform';
import { createLocalExtensions, useWorkbenchRuntime, type WorkbenchActions } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import { useAuxiliaryWindows } from '@tano.page/workbench/windows/manager';
import { native } from '@tano.page/workbench/platform/platform';
import type { WorkspaceImportRecord as ImportRecord } from '@tano.page/workbench/stores/ports/workspace-import-port';
import { registerWorkbenchExtensionContributions } from '@tano.page/workbench/shell/contributions/extension-adapter';
import { registerFactoryContributions } from '@tano.page/workbench/shell/contributions/factory';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';
import { useViewport } from '@tano.page/workbench/shell/layout/viewport';
import { bindWorkbenchInteractions } from './workbench/bind-interactions';
import { buildWorkbenchContexts } from './workbench/build-contexts';
import { useWorkbenchEntryNavigation } from './workbench/entry-navigation';
import { createWorkbenchServiceBridges } from './workbench/service-bridges';
import { bindWorkbenchShellUiTree } from './workbench/ui-tree-host';
import { retainWorkbenchSession } from '@tano.page/workbench/shell/workbench-session';

export interface WorkbenchProps {
  initialWorkspace?: string;
  resolveInitialWorkspace?: () => Promise<string | undefined>;
  createWorkspace?: boolean;
}

export function useWorkbench(props: WorkbenchProps, emit: (event: 'ready') => void) {
  const mainWindow = useWindowContext();
  const activeWindow = shallowRef(mainWindow);
  const modalWindow = shallowRef(mainWindow);
  const store = useWorkspaceStore();
  const pinia = getActivePinia()!;
  const contributions = useWorkbenchContributions(pinia);
  const runtime = useWorkbenchRuntime();
  if (runtime.contributionLoading !== 'kernel') {
    registerFactoryContributions(contributions, { pinia, store, native: runtime.native, mobile: runtime.mobile });
  }

  const auxiliaryWindows = useAuxiliaryWindows(
    store,
    async () => {
      await editing.flush();
      return store.flush();
    },
    (context) => {
      if (auxiliaryWindows.entries.get(context.id)?.kind === 'tab') {
        activeWindow.value = context;
      }
    },
  );

  const startupPending = ref(true);
  const menu = ref(false);
  const workspaceMenu = ref(false);
  const settingsPanel = ref(false);
  const commandPaletteOpened = ref(false);
  const historyPanel = ref(false);
  const historyPage = ref<'versions' | 'updates'>('versions');
  const importPanel = ref(false);
  const importRecords = ref<ImportRecord[]>([]);
  const agentPanel = ref(false);
  const recyclePanel = ref(false);
  const selectedDiff = ref<{
    title: string;
    before: string;
    after: string;
    beforeLabel?: string;
    afterLabel?: string;
  }>();

  const bridges = createWorkbenchServiceBridges({
    contributions,
    store,
    auxiliaryWindows,
    mainWindow,
    activeWindow,
    menu,
    native,
    mobile,
  });
  const { assistant, inlineRunner, agentInbox, butterfly, paneButterflyScope, assistantTab, plans, updates, updateLock } = bridges;

  const tabsEnabled = native && !mobile;
  const { width: viewportWidth, touch: touchLayout, compact: compactPanes } = useViewport(mobile);
  const isAuxiliaryWindow = false;
  const localNative = native && !store.isWeb;
  const attachments =
    runtime.attachments ??
    (localNative ? contributions.service('workspace-attachments')?.nativeAttachments : undefined);
  const workspaceAdapter = runtime.adapter;
  const documentationBaseUrl = runtime.documentationBaseUrl;
  const extensions = registerWorkbenchExtensionContributions(contributions, () => runtime.extensions?.() ?? createLocalExtensions());
  const editing = extensions.editing;

  onScopeDispose(contributions.setFileHandlerFlush(async handlers => {
    const affected = store.tabs.some(tab => handlers.some(handler => handler.matches({
      tabId: tab.id, tab, file: tab.file, document: tab.document,
    })));
    if (!affected) return;
    if (await editing.flush() === false) return false;
    return store.flush();
  }));

  const { workspace, active, activeId } = storeToRefs(store);
  const filesPending = computed(() => store.workspaceLoading.files || (startupPending.value && !workspace.value));
  const sessionPending = computed(() => filesPending.value || store.workspaceLoading.session);
  const switchingWorkspace = computed(() => store.workspaceLoading.files);
  const workspaceStatusLabel = computed(() =>
    store.workspace?.readOnly ? t('只读权限') : store.isDemo ? t('浏览器演示') : null,
  );

  const sidebar = ref(!isAuxiliaryWindow && !compactPanes.value);
  const mainColumn = ref<HTMLElement>();
  watch(compactPanes, (compact) => {
    if (compact) sidebar.value = false;
  });

  store.setBeforeWorkspaceChange(async () => {
    if (!(await auxiliaryWindows.closeAll())) {
      throw new Error(t('还有未保存的修改，请先处理保存错误。'));
    }
    await assistant.settle();
    await inlineRunner.settle();
    await agentInbox.settle();
  });

  const views = useWorkbenchViews({
    store,
    plans,
    extensions,
    attachments,
    isAuxiliaryWindow,
    compactPanes,
    sidebar,
    workspaceMenu,
    openSettings: (page) => settingsCtrl.openSettings(page),
  });
  const { navigationContext, sidebarView, calendar, selectContext } = views;
  const composition = resolveCompositionSession(pinia);
  if (composition && !isAuxiliaryWindow) {
    watch([startupPending, composition.restoring, () => composition.revision?.hash], () => {
      if (startupPending.value || composition.restoring.value || !composition.revision || composition.firstRun) return;
      const requested = composition.selection.home;
      const auto = !store.workspace && !composition.enabled.includes('tano.workspace')
        ? contributions.entries('views').find(item => item.home)?.id : undefined;
      const uri = requested ?? auto;
      if (!uri) return;
      const route = resolveResourceUri(contributions.entries('resources'), uri);
      if (!route || !contributions.get('views', uri)?.home) {
        composition.open.value = true;
        return;
      }
      if (store.workspace && uri === 'view:calendar') store.openCalendarTab();
      else views.openHomeView(uri);
    }, { flush: 'post' });
  }

  const workbenchSession = retainWorkbenchSession(store, () => {
    void extensions.disconnect().catch(store.report);
    assistant.stop();
    inlineRunner.stop();
    void editing.dispose().catch(store.report);
    store.dispose();
  });
  assistant.setManaged((id) => editing.isManaging(id));
  inlineRunner.setManaged((id) => editing.isManaging(id));

  const entryNav = useWorkbenchEntryNavigation({
    store,
    plans,
    attachments,
    auxiliaryWindows,
    activeWindow,
    native,
    mobile,
    tabsEnabled,
    compactPanes,
    sidebar,
    menu,
    workspaceMenu,
    importPanel,
    selectContext,
    getFolderHomes: () => tree.folderHomes.value,
    revealAssistantSelection: (docSource) => docs.revealAssistantSelection(docSource),
    closeMenus: () => {
      tree.closeFileContextMenu();
      tree.closeDirectoryContextMenu();
      tree.closeBreadcrumbContextMenu();
      docs.closePageContextMenu();
      outlineCtrl.closeOutlineContextMenu();
      calendar.calendarModeOpen.value = false;
    },
    closeWorkspaceEntryContextMenu: () => tree.closeWorkspaceEntryContextMenu(),
  });

  const prefs = useWorkbenchPreferences({
    store,
    mainWindow,
    activeWindow,
    isAuxiliaryWindow,
    viewportWidth,
    compactPanes,
    sidebar,
    workspaceMenu,
    editing,
    onDefaultSourceChange: (value, previous) => {
      docs.setPaneSource(store.activeId, value, docs.sourceModes[store.activeId] ?? previous);
    },
  });

  const history = useWorkbenchHistory({
    store,
    activeWindow,
    leaveWorkspace: () => modals.leaveWorkspace(),
  });

  const docs = useDocumentActions({
    store,
    activeWindow,
    editing,
    extensions,
    attachments,
    localNative,
    compactPanes,
    sidebar,
    menu,
    updateLock,
    workspaceLocked: prefs.workspaceLocked,
    pageLocked: prefs.pageLocked,
    showPageTitle: prefs.showPageTitle,
    showDocumentProperties: prefs.showDocumentProperties,
    showOutline: computed({
      get: () => outlineCtrl.showOutline.value,
      set: (value) => { outlineCtrl.showOutline.value = value; },
    }),
    showAllLineNumbers: prefs.showAllLineNumbers,
    editorPreferences: prefs.editorPreferences,
    selectedVisualFontFamily: prefs.selectedVisualFontFamily,
    visualFontSize: prefs.visualFontSize,
    defaultSource: prefs.defaultSource,
    commandPaletteOpened,
    templateInitialization: entryNav.templateInitialization,
    openTemplateLibrary: entryNav.openTemplateLibrary,
    openEntry: (file, newTab) => entryNav.openEntry(file, newTab),
    closeOtherContextMenus: () => {
      tree.closeFileContextMenu();
      tree.closeDirectoryContextMenu();
      tree.closeBreadcrumbContextMenu();
      outlineCtrl.closeOutlineContextMenu();
    },
    getOutline: () => outlineCtrl.outline.value,
    jumpToHeading: (index, userInitiated) => outlineCtrl.jumpToHeading(index, userInitiated),
  });

  const outlineCtrl = useWorkbenchOutline({
    active,
    activeId,
    source: docs.source,
    documentScroll: docs.documentScroll,
    editorScroll: docs.editorScroll,
    sourceEditor: docs.sourceEditor,
    showPageTitle: prefs.showPageTitle,
    activeWindow,
    touchLayout,
    closeOtherContextMenus: () => {
      tree.closeFileContextMenu();
      tree.closeDirectoryContextMenu();
      tree.closeBreadcrumbContextMenu();
      docs.closePageContextMenu();
    },
  });

  const inlineAssist = useInlineAssistant({
    store,
    butterfly,
    editing,
    activeWindow,
    sidebar,
    paneEditors: docs.paneEditors,
    paneSourceEditors: docs.paneSourceEditors,
    paneComments: docs.paneComments,
    paneSelections: docs.paneSelections,
    paneSourceSelections: docs.paneSourceSelections,
    paneSource: docs.paneSource,
    paneReadonly: docs.paneReadonly,
    restoreActiveEditorFocus: docs.restoreActiveEditorFocus,
    paneButterflyScope,
  });

  const tree = useFileTreeController({
    store,
    workspaceAdapter,
    attachments,
    localNative,
    activeWindow,
    menu,
    workspaceMenu,
    updateLock,
    sessionBlocksFileMutation: docs.sessionBlocksFileMutation,
    withFileMutation: docs.withFileMutation,
    fileMutationIds: docs.fileMutationIds,
    closePageContextMenu: docs.closePageContextMenu,
    closeOutlineContextMenu: outlineCtrl.closeOutlineContextMenu,
    selectContext,
    revealFileTree: () => {
      sidebar.value = true;
      sidebarView.value = 'repository';
    },
    openEntry: (file, newTab) => entryNav.openEntry(file, newTab),
    openImport: entryNav.openImport,
    openTemplateLibrary: entryNav.openTemplateLibrary,
    createNewEntry: (kind, parent) => modals.createNewEntry(kind, parent),
    removeDocument: (target) => modals.removeDocument(target),
    removeDocuments: (entries) => modals.removeDocuments(entries),
  });

  const modals = useWorkbenchModals({
    store,
    workspaceAdapter,
    attachments,
    editing,
    auxiliaryWindows,
    activeWindow,
    compactPanes,
    sidebar,
    sidebarView,
    menu,
    workspaceMenu,
    settingsPanel,
    updateLock,
    editorReadonly: docs.editorReadonly,
    source: docs.source,
    sourceEditor: docs.sourceEditor,
    editorScroll: docs.editorScroll,
    assistantTab,
    selectedEntryIds: tree.selectedEntryIds,
    selectedEntries: tree.selectedEntries,
    fileContextMenu: tree.fileContextMenu,
    directoryContextMenu: tree.directoryContextMenu,
    selectActiveFileInTree: tree.selectActiveFileInTree,
    fileDeleteDisabled: tree.fileDeleteDisabled,
    sessionBlocksFileMutation: docs.sessionBlocksFileMutation,
    withFileMutation: docs.withFileMutation,
    fileMutationIds: docs.fileMutationIds,
    markInitialPageRouteSuperseded: history.markInitialPageRouteSuperseded,
  });

  const settingsCtrl = useWorkbenchSettings({
    store,
    updates,
    workspaceAdapter,
    extensions,
    auxiliaryWindows,
    navigationContext,
    compactPanes,
    sidebar,
    tabsEnabled,
    menu,
    workspaceMenu,
    settingsPanel,
    agentPanel,
    recyclePanel,
    prefs,
    outlineCtrl,
    modals,
  });

  const extensionActions: WorkbenchActions = {
    closeMenus: () => {
      workspaceMenu.value = false;
      menu.value = false;
    },
    createWorkspace: () => { void modals.createNewWorkspace(); },
    openSettings: settingsCtrl.openSettings,
    showDiff: (value) => { selectedDiff.value = value; },
  };

  const { workbenchCommands, help } = bindWorkbenchInteractions({
    props,
    emitReady: () => emit('ready'),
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
  });

  bindWorkbenchShellUiTree({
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
    objectDetail: entryNav.objectDetail,
    planArchiveOpen: entryNav.planArchiveOpen,
    planDetail: entryNav.planDetail,
    workbenchCommands,
    openMarketplace: entryNav.openMarketplace,
    toggleWorkspaceMenu: entryNav.toggleWorkspaceMenu,
  });

  return buildWorkbenchContexts({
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
    workbenchCommands,
  });
}
