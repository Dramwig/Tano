// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowReactive, watch, type Ref } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import { ASSISTANT_TAB_ID } from '@tano.page/workbench/stores/ports/workspace-assistant-port';
import type { ServiceBridgesStorePort } from '@tano.page/workbench/shell/contracts/workbench-store';
import type { WindowContext } from '@tano.page/workbench/windows/context';
import type { useAuxiliaryWindows } from '@tano.page/workbench/windows/manager';
import type { WorkbenchContributionRegistry } from '@tano.page/workbench/shell/contributions/registry';
import type {
  WorkbenchAssistantShellControllers,
  WorkbenchPlansService,
  WorkbenchSuggestionsService,
  WorkbenchUpdatesService,
} from '@tano.page/workbench/shell/contributions/types';

export interface ServiceBridgesDeps {
  contributions: WorkbenchContributionRegistry;
  store: ServiceBridgesStorePort;
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  mainWindow: WindowContext;
  activeWindow: Ref<WindowContext>;
  menu: Ref<boolean>;
  native: boolean;
  mobile: boolean;
}

const ASSISTANT_WINDOW_ID = 'assistant';

function createNoopAssistantControllers(
  store: ServiceBridgesStorePort,
): WorkbenchAssistantShellControllers {
  const opened = ref(false);
  const noopInboxError = ref('');
  const noopRegistration = { update: () => {}, dispose: () => {} };
  return {
    assistant: {
      get available() { return false; },
      get loading() { return false; },
      get busy() { return false; },
      get applying() { return false; },
      get anyBusy() { return false; },
      get anyApplying() { return false; },
      get canConfigure() { return false; },
      get demo() { return false; },
      get opened() { return opened.value; },
      set opened(value: boolean) { opened.value = value; },
      get displayMode() { return 'sidebar' as const; },
      get fullscreenTabId() { return undefined; },
      get fullscreenPaneId() { return undefined; },
      isFullscreenTab: () => false,
      connections: [],
      connectionId: '',
      connection: undefined,
      sessions: [],
      selectConnection: async () => { throw new Error(t('助手模块未启用')); },
      canTranscribeApi: false,
      transcribeAudio: async () => { throw new Error(t('助手模块未启用')); },
      get session() { return null; },
      setDisplayMode: () => {},
      exitFullscreen: () => {},
      newSession: () => {},
      settle: async () => {},
      stop: () => {},
      setManaged: () => {},
      reloadConnections: async () => {},
    },
    inlineRunner: {
      get busy() { return false; },
      get applying() { return false; },
      get progress() { return ''; },
      get canTranscribeApi() { return false; },
      transcribeAudio: async () => {
        throw new Error(t('助手模块未启用'));
      },
      settle: async () => {},
      stop: () => {},
      setManaged: () => {},
    },
    agentInbox: {
      error: noopInboxError,
      settle: async () => {},
      resume: () => {},
    },
    butterfly: {
      state: { enabled: false, phase: 'docked', scope: '', visible: false, reducedMotion: false },
      setContext: () => {},
      setReducedMotion: () => {},
      registerTarget: () => noopRegistration,
      flyTo: async () => 'unavailable',
      returnHome: async () => {},
      cancel: () => {},
      dispose: () => {},
    },
    vButterflyPerch: {},
    paneButterflyScope: (paneId: string, fileId: string) =>
      JSON.stringify([store.workspace?.id ?? '', paneId, fileId]),
  };
}

export function createWorkbenchServiceBridges(deps: ServiceBridgesDeps) {
  const { contributions, store, auxiliaryWindows, mainWindow, activeWindow, menu, native, mobile } = deps;

  const documentSuggestions: WorkbenchSuggestionsService & { readonly available: boolean } = {
    id: 'suggestions',
    get available() {
      return !!contributions.service('suggestions');
    },
    get: (fileId) => contributions.service('suggestions')?.get(fileId),
    toggle: (fileId) => contributions.service('suggestions')?.toggle(fileId) ?? Promise.resolve(),
  };
  const suggestionModeBusy = ref(false);
  async function toggleSuggestionMode(fileId: string) {
    if (suggestionModeBusy.value || !documentSuggestions.available) return;
    menu.value = false;
    suggestionModeBusy.value = true;
    try {
      await documentSuggestions.toggle(fileId);
    } catch (error) {
      store.report(error);
    } finally {
      suggestionModeBusy.value = false;
    }
  }

  const assistantControllers =
    contributions.service('assistant')?.setupShellControllers(store) ??
    createNoopAssistantControllers(store);
  const {
    assistant,
    inlineRunner,
    agentInbox,
    butterfly,
    vButterflyPerch,
    paneButterflyScope,
  } = assistantControllers;

  watch(agentInbox.error, (error) => {
    if (error) store.report(error);
  });

  const assistantPanelMounted = ref(assistant.opened);
  watch(
    () => [assistant.opened, assistant.displayMode] as const,
    ([open], [prevOpen, prevMode]) => {
      if (open) assistantPanelMounted.value = true;
      else if (prevOpen && (prevMode === 'fullscreen' || prevMode === 'window')) {
        assistantPanelMounted.value = false;
      }
    },
  );

  let openingAssistantWindow = false;
  watch(
    () => [assistant.opened, assistant.displayMode] as const,
    async ([opened, mode], [_prevOpened, prevMode]) => {
      if (opened && mode === 'window') {
        if (!native || mobile) {
          assistant.setDisplayMode(prevMode && prevMode !== 'window' ? prevMode : 'floating');
          return;
        }
        const label = assistant.session?.messages.length ? assistant.session.title : t('Tano 助手');
        openingAssistantWindow = true;
        try {
          await auxiliaryWindows.open(
            ASSISTANT_WINDOW_ID,
            'assistant',
            label + ' — Tano / 同页',
          );
          if (!assistant.opened || assistant.displayMode !== 'window') {
            void auxiliaryWindows.close(ASSISTANT_WINDOW_ID);
            return;
          }
        } catch (error) {
          if (assistant.displayMode === 'window') {
            assistant.setDisplayMode(prevMode && prevMode !== 'window' ? prevMode : 'floating');
          }
          store.report(error);
        } finally {
          openingAssistantWindow = false;
        }
        return;
      }
      if (auxiliaryWindows.entries.has(ASSISTANT_WINDOW_ID)) {
        void auxiliaryWindows.close(ASSISTANT_WINDOW_ID);
        if (opened && prevMode === 'window') {
          activeWindow.value = mainWindow;
          void mainWindow.native?.setFocus().catch(() => {});
        }
      }
    },
  );
  watch(
    () => auxiliaryWindows.entries.has(ASSISTANT_WINDOW_ID),
    (hasWindow, hadWindow) => {
      if (
        hadWindow &&
        !hasWindow &&
        !openingAssistantWindow &&
        assistant.opened &&
        assistant.displayMode === 'window'
      ) {
        assistant.opened = false;
        if (activeWindow.value.id === ASSISTANT_WINDOW_ID) activeWindow.value = mainWindow;
      }
    },
  );
  watch(
    () => [
      store.workspace?.id,
      store.workspaceLoading.files,
      store.activePaneId,
      store.activeId,
      assistant.available,
      assistant.opened,
    ],
    () => {
      butterfly.setContext(
        paneButterflyScope(store.activePaneId, store.activeId),
        !!store.workspace &&
          !store.workspaceLoading.files &&
          assistant.available &&
          !assistant.opened &&
          store.activeId !== ASSISTANT_TAB_ID,
      );
    },
    { immediate: true },
  );

  const assistantHosts = shallowReactive(new Map<string, HTMLElement>());
  function setAssistantHost(paneId: string, value: unknown) {
    if (value) assistantHosts.set(paneId, value as HTMLElement);
    else assistantHosts.delete(paneId);
  }
  const assistantTab = computed(() =>
    assistant.opened && assistant.displayMode === 'fullscreen' && assistant.fullscreenTabId
      ? {
          id: assistant.fullscreenTabId,
          title: assistant.session?.messages.length ? assistant.session.title : t('Tano 助手'),
        }
      : undefined,
  );

  let fallbackPlanView: WorkbenchPlansService['view'] = 'workspace';
  const plans: WorkbenchPlansService = {
    id: 'plans',
    get view() {
      return contributions.service('plans')?.view ?? fallbackPlanView;
    },
    set view(next) {
      fallbackPlanView = next;
      const service = contributions.service('plans');
      if (service) service.view = next;
    },
    get personal() {
      return contributions.service('plans')?.personal ?? [];
    },
    get aggregatedExternalRecords() {
      return contributions.service('plans')?.aggregatedExternalRecords ?? [];
    },
    get personalWritable() {
      return contributions.service('plans')?.personalWritable ?? false;
    },
    get workspaceWritable() {
      return contributions.service('plans')?.workspaceWritable ?? false;
    },
    canEdit: (record) => contributions.service('plans')?.canEdit(record) ?? false,
    setCompleted: (record, completed) => contributions.service('plans')?.setCompleted(record, completed)
      ?? Promise.reject(new Error(t('计划模块未启用'))),
    createPersonal: (draft) => contributions.service('plans')?.createPersonal(draft)
      ?? Promise.reject(new Error(t('计划模块未启用'))),
    recordsFor: (scope) => contributions.service('plans')?.recordsFor(scope) ?? [],
    findEventByKey: (key) => contributions.service('plans')?.findEventByKey(key),
    extractDocumentSource: (record) => contributions.service('plans')?.extractDocumentSource(record),
    formatCalendarPeriodTitle: (date, mode) =>
      contributions.service('plans')?.formatCalendarPeriodTitle(date, mode) ?? date.toLocaleDateString(),
    shiftCalendarDate: (date, mode, offset) =>
      contributions.service('plans')?.shiftCalendarDate(date, mode, offset) ?? new Date(date),
    get syncDialogOpen() {
      return contributions.service('plans')?.syncDialogOpen ?? false;
    },
    closeSyncDialog: () => contributions.service('plans')?.closeSyncDialog(),
  };

  const idleUpdatesState: WorkbenchUpdatesService['state'] = {
    phase: 'idle',
    status: undefined,
    candidate: undefined,
    progress: { downloaded: 0 },
    error: '',
    busy: false,
  };
  const updates: WorkbenchUpdatesService = {
    id: 'updates',
    get state() {
      return contributions.service('updates')?.state ?? idleUpdatesState;
    },
    check: () => contributions.service('updates')?.check() ?? Promise.resolve(),
    download: () => contributions.service('updates')?.download() ?? Promise.resolve(),
    install: () => contributions.service('updates')?.install() ?? Promise.resolve(),
  };
  const updateLock = computed(() => ['downloading', 'installing'].includes(updates.state.phase));

  return {
    documentSuggestions,
    suggestionModeBusy,
    toggleSuggestionMode,
    assistant,
    inlineRunner,
    agentInbox,
    butterfly,
    vButterflyPerch,
    paneButterflyScope,
    assistantPanelMounted,
    assistantHosts,
    setAssistantHost,
    assistantTab,
    plans,
    updates,
    updateLock,
  };
}
