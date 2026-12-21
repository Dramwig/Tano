import { getActivePinia } from 'pinia';
import { computed, onScopeDispose, provide, ref, watch, type Ref } from 'vue';
import { isMarkdown, isWorkspaceInternalPath, type WorkspaceAdapter } from '@tano.page/protocol';
import { version as appVersion } from '../../package.json';
import { t } from '@tano.page/workbench/i18n/i18n';
import { mobile } from '@tano.page/workbench/platform/platform';
import type { WorkbenchExtensions } from '@tano.page/workbench/runtime';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import {
  adaptLegacySettingsPage,
  createSettingsRegistry,
  createSettingsService,
  mapSettingsPageId,
  registerWorkbenchSettingsService,
  settingsServiceKey,
} from '@tano.page/workbench/settings/registry';
import {
  createBuiltinSettingsBundle,
  createWorkbenchBuiltinBindings,
} from '@tano.page/workbench/settings/registry/builtin';
import { readSettingsPage } from '@tano.page/workbench/settings/settings-preference';
import { SETTINGS_TAB_ID } from '@tano.page/workbench/settings/settings-tab';
import type { SettingsPageId } from '@tano.page/workbench/settings/settings-window';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions';
import type { WorkbenchUpdatesService } from '@tano.page/workbench/shell/contributions/types';
import type { WorkbenchSettingsStorePort } from '@tano.page/workbench/shell/contracts/workbench-store';
import type { useAuxiliaryWindows } from '@tano.page/workbench/windows/manager';
import { native } from '@tano.page/workbench/platform/platform';
import type { useWorkbenchModals } from './use-workbench-modals';
import type { useWorkbenchOutline } from './use-workbench-outline';
import type { useWorkbenchPreferences } from '@tano.page/workbench/composables/use-workbench-preferences';

export interface WorkbenchSettingsDeps {
  store: WorkbenchSettingsStorePort;
  updates: WorkbenchUpdatesService;
  workspaceAdapter: WorkspaceAdapter;
  extensions: WorkbenchExtensions;
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  navigationContext: Ref<'home' | 'workspace'>;
  compactPanes: Ref<boolean>;
  sidebar: Ref<boolean>;
  tabsEnabled: boolean;
  menu: Ref<boolean>;
  workspaceMenu: Ref<boolean>;
  settingsPanel: Ref<boolean>;
  agentPanel: Ref<boolean>;
  recyclePanel: Ref<boolean>;
  prefs: ReturnType<typeof useWorkbenchPreferences>;
  outlineCtrl: ReturnType<typeof useWorkbenchOutline>;
  modals: ReturnType<typeof useWorkbenchModals>;
}

export function useWorkbenchSettings(deps: WorkbenchSettingsDeps) {
  const {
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
  } = deps;

  const settingsPage = ref<SettingsPageId>(readSettingsPage());
  const settingsWorkspace = computed(() =>
    navigationContext.value === 'workspace' ? store.workspace : null,
  );

  // Workbench-scoped SettingsRegistry + SettingsService (lives for the window lifetime,
  // independent of whether SettingsPanel is mounted).
  const activePinia = getActivePinia();
  const contributionRegistry = activePinia ? useWorkbenchContributions(activePinia) : undefined;

  const settingsRegistry = createSettingsRegistry();
  const builtinBundle = createBuiltinSettingsBundle(
    createWorkbenchBuiltinBindings({
      get native() { return native; },
      get mobile() { return mobile; },
      get isWebMode() { return store.isWeb; },
      get workspaceId() { return settingsWorkspace.value?.id; },
      get workspaceSettings() { return store.workspaceSettings; },
      get workspacePages() {
        return (
          settingsWorkspace.value?.files
            .filter(
              (file) =>
                file.kind === 'file' && isMarkdown(file.path) && !isWorkspaceInternalPath(file.path),
            )
            .map((file) => ({ id: file.id, label: file.path })) ?? []
        );
      },
      get minimizeToTray() { return prefs.minimizeToTray.value === true; },
      set minimizeToTray(value) { prefs.minimizeToTray.value = value; },
      get developerMode() { return prefs.developerMode.value === true; },
      set developerMode(value) { prefs.developerMode.value = value; },
      get theme() { return prefs.theme.value; },
      set theme(value) { prefs.theme.value = value; },
      get appearance() { return prefs.appearance.value; },
      selectAppearance: (selection) => prefs.appearanceController.select(selection),
      get visualFontChoice() { return prefs.visualFontChoice.value; },
      set visualFontChoice(value) { prefs.visualFontChoice.value = value; },
      get customFontName() { return prefs.customFontName.value; },
      set customFontName(value) { prefs.customFontName.value = value; },
      get splitFontSettings() { return prefs.splitFontSettings.value; },
      set splitFontSettings(value) { prefs.splitFontSettings.value = value; },
      get visualFontSize() { return prefs.visualFontSize.value; },
      set visualFontSize(value) { prefs.visualFontSize.value = value; },
      get sourceFontSize() { return prefs.sourceFontSize.value; },
      set sourceFontSize(value) { prefs.sourceFontSize.value = value; },
      get editorPreferences() { return prefs.editorPreferences.value; },
      set editorPreferences(value) { prefs.editorPreferences.value = value; },
      get defaultSource() { return prefs.defaultSource.value; },
      set defaultSource(value) { prefs.defaultSource.value = value; },
      get revealMarkdown() { return prefs.revealMarkdown.value; },
      set revealMarkdown(value) { prefs.revealMarkdown.value = value; },
      get autoSave() { return prefs.autoSave.value; },
      set autoSave(value) { prefs.autoSave.value = value; },
      get showPageTitle() { return prefs.showPageTitle.value; },
      set showPageTitle(value) { prefs.showPageTitle.value = value; },
      get showDocumentProperties() { return prefs.showDocumentProperties.value; },
      set showDocumentProperties(value) { prefs.showDocumentProperties.value = value; },
      get showDocumentDiscussion() { return prefs.showDocumentDiscussion.value; },
      set showDocumentDiscussion(value) { prefs.showDocumentDiscussion.value = value; },
      get showOutline() { return outlineCtrl.showOutline.value; },
      set showOutline(value) { outlineCtrl.showOutline.value = value; },
      get outlineOnLeft() { return outlineCtrl.outlineOnLeft.value; },
      set outlineOnLeft(value) { outlineCtrl.outlineOnLeft.value = value; },
      get toolbarMode() { return prefs.toolbarMode.value; },
      set toolbarMode(value) { prefs.toolbarMode.value = value; },
      get shortcuts() { return prefs.shortcuts.value; },
      set shortcuts(value) { prefs.shortcuts.value = value; },
      patchWorkspaceSetting: (workspaceId, patch) => {
        void store.updateWorkspaceSettings(workspaceId, patch);
      },
    }),
  );
  settingsRegistry.registerBatch(builtinBundle, { replace: true });

  let disposeExternalContributions: (() => void) | undefined;
  function syncExternalContributions() {
    disposeExternalContributions?.();
    const externalSections = [
      ...(contributionRegistry ? contributionRegistry.entries('settingSections') : []),
      ...(extensions.settingsPages ?? []).map((item) => adaptLegacySettingsPage(item)),
    ];
    const seenIds = new Set(externalSections.map((s) => s.id));
    const pluginPages = settingsWorkspace.value ? store.pluginSettingsPages : [];
    for (const pluginPage of pluginPages) {
      const id = `plugin.${pluginPage.view.pluginId}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      externalSections.push({
        id,
        group: 'modules',
        label: pluginPage.view.pluginName,
        owner: {
          kind: 'plugin',
          id: pluginPage.view.pluginId,
          name: pluginPage.view.pluginName,
        },
        keywords: pluginPage.view.label,
      });
    }
    const settings = contributionRegistry ? [...contributionRegistry.entries('settings')] : [];
    if (!externalSections.length && !settings.length) {
      disposeExternalContributions = undefined;
      return;
    }
    disposeExternalContributions = settingsRegistry.registerBatch(
      { sections: externalSections, settings },
      { replace: true },
    );
  }

  watch(
    [
      () => extensions.settingsPages,
      () => store.pluginSettingsPages,
      settingsWorkspace,
      () => contributionRegistry?.entries('settingSections'),
      () => contributionRegistry?.entries('settings'),
    ],
    syncExternalContributions,
    // The previous setting callbacks are retired synchronously on replacement.
    { immediate: true, flush: 'sync' },
  );

  const settingsService = createSettingsService({
    registry: settingsRegistry,
    workspaceAccess: {
      getWorkspace: () =>
        settingsWorkspace.value
          ? {
              id: settingsWorkspace.value.id,
              name: settingsWorkspace.value.name,
              path: settingsWorkspace.value.path,
              readOnly: settingsWorkspace.value.readOnly,
              canDelete: settingsWorkspace.value.canDelete,
              canManageSettings: settingsWorkspace.value.canManageSettings,
            }
          : null,
      getMode: () => (store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local'),
    },
  });

  const unregisterSettingsService = activePinia
    ? registerWorkbenchSettingsService(activePinia, settingsService)
    : undefined;
  try {
    provide(settingsServiceKey, settingsService);
  } catch {
    // Allow useWorkbenchSettings to be exercised in non-component effect scopes during unit tests.
  }

  onScopeDispose(() => {
    unregisterSettingsService?.();
    disposeExternalContributions?.();
    settingsService.dispose();
  });

  function openSettingsTab(page: SettingsPageId) {
    settingsPage.value = page;
    store.openViewTab(SETTINGS_TAB_ID);
    settingsPanel.value = false;
    if (compactPanes.value) sidebar.value = false;
  }

  const openingSettingsWindow = ref(false);
  async function openSettingsInNewWindow(page: SettingsPageId) {
    if (!native || mobile || !tabsEnabled) return;
    settingsPage.value = page;
    if (openingSettingsWindow.value) return;
    openingSettingsWindow.value = true;
    settingsPanel.value = false;
    try {
      await auxiliaryWindows.open('settings', 'settings', t('设置') + ' — Tano / 同页');
    } catch (error) {
      settingsPanel.value = true;
      store.report(error);
    } finally {
      openingSettingsWindow.value = false;
    }
  }

  function openSettings(page: SettingsPageId = readSettingsPage(settingsPage.value)) {
    menu.value = false;
    workspaceMenu.value = false;
    settingsPage.value = mapSettingsPageId(page, isFeatureEnabled('settingsRegistry'));
    const pane = store.panes.find((pane) => pane.tabs.includes(SETTINGS_TAB_ID));
    if (pane) {
      store.focusPane(pane.id);
      openSettingsTab(settingsPage.value);
      return;
    }
    settingsPanel.value = true;
  }

  function settingsAction(
    action: 'open-folder' | 'switch-mode' | 'reveal' | 'agent' | 'history' | 'recycle' | 'sign-out',
  ) {
    if (!settingsWorkspace.value && ['reveal', 'agent', 'history', 'recycle'].includes(action))
      return;
    settingsPanel.value = false;
    if (action === 'open-folder') void store.openWorkspace();
    else if (action === 'reveal') void store.reveal();
    else if (action === 'agent') agentPanel.value = true;
    else if (action === 'history') extensions.showHistory?.();
    else if (action === 'recycle') recyclePanel.value = true;
  }

  const settingsContext = computed(() => ({
    pluginPages: settingsWorkspace.value ? store.pluginSettingsPages : [],
    workspace: settingsWorkspace.value
      ? {
          id: settingsWorkspace.value.id,
          name: settingsWorkspace.value.name,
          path: settingsWorkspace.value.path,
          readOnly: settingsWorkspace.value.readOnly,
          canDelete: settingsWorkspace.value.canDelete,
          canManageSettings: settingsWorkspace.value.canManageSettings,
        }
      : null,
    activeFile:
      settingsWorkspace.value && store.active
        ? { id: store.active.id, path: store.active.path }
        : null,
    workspaceSettings: store.workspaceSettings,
    workspacePages:
      settingsWorkspace.value?.files
        .filter(
          (file) =>
            file.kind === 'file' && isMarkdown(file.path) && !isWorkspaceInternalPath(file.path),
        )
        .map((file) => ({ id: file.id, path: file.path })) ?? [],
    workspaceSettingsError: store.workspaceSettingsError,
    workspaceSettingsSaving: store.workspaceSettingsSaving,
    workspaceExporting: modals.workspaceExporting.value,
    workspaceExportError: modals.workspaceExportError.value,
    workspaceDeletionSupported: !!workspaceAdapter.deleteWorkspace,
    workspaceDeleting: modals.workspaceDeleting.value || store.busy,
    workspaceDeletionError: modals.workspaceDeletionError.value,
    mode: store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local',
    defaultSource: prefs.defaultSource.value,
    theme: prefs.theme.value,
    appearance: prefs.appearance.value,
    visualFontChoice: prefs.visualFontChoice.value,
    customFontName: prefs.customFontName.value,
    splitFontSettings: prefs.splitFontSettings.value,
    revealMarkdown: prefs.revealMarkdown.value,
    toolbarMode: prefs.toolbarMode.value,
    shortcuts: prefs.shortcuts.value,
    showPageTitle: prefs.showPageTitle.value,
    showDocumentProperties: prefs.showDocumentProperties.value,
    showDocumentDiscussion: prefs.showDocumentDiscussion.value,
    showOutline: outlineCtrl.showOutline.value,
    outlineOnLeft: outlineCtrl.outlineOnLeft.value,
    visualFontSize: prefs.visualFontSize.value,
    sourceFontSize: prefs.sourceFontSize.value,
    editorPreferences: prefs.editorPreferences.value,
    historyEnabled: !!extensions.historyEnabled,
    capabilities: store.capabilities,
    capabilityError: store.capabilityError,
    capabilitySaving: store.capabilitySaving,
    version: updates.state.status?.currentVersion ?? appVersion,
    updates: updates.state,
  }));

  return {
    settingsPage,
    openingSettingsWindow,
    openSettingsTab,
    openSettingsInNewWindow,
    openSettings,
    settingsAction,
    settingsContext,
    settingsService,
  };
}
