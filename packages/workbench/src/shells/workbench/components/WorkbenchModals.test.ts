// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, proxyRefs, ref, shallowReactive, shallowRef } from 'vue';
import { createPinia } from 'pinia';
import ModalBackdrop from './ModalBackdrop.vue';
import WorkbenchModals from './WorkbenchModals.vue';
import { workbenchModalsKey, workbenchShellKey } from '../../../shell/workbench-context';
import type { WindowContext } from '../windows/context';
import type { AuxiliaryEntry } from '../windows/manager';

vi.mock('../../../settings/components/WorkbenchSettings.vue', () => ({
  default: defineComponent({
    name: 'WorkbenchSettingsStub',
    setup() {
      return () =>
        h(
          ModalBackdrop,
          { class: 'settings-backdrop', onClose: () => { stubState.settingsPanel!.value = false; } },
          () => h('section', { class: 'settings-dialog', role: 'dialog' }, 'Settings'),
        );
    },
  }),
}));

const stubState: { settingsPanel?: ReturnType<typeof ref<boolean>> } = {};

function createOverlayHost(id: string): { context: WindowContext; markClosed: () => void } {
  const host = document.createElement('div');
  host.dataset.windowId = id;
  document.body.append(host);
  let closed = false;
  const fakeWindow = {
    get closed() {
      return closed;
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as Window;
  return {
    context: {
      id,
      label: id === 'main' ? 'main' : `aux-${id}`,
      window: fakeWindow,
      document,
      overlays: host,
      native: undefined,
    },
    markClosed() {
      closed = true;
      host.remove();
    },
  };
}

describe('WorkbenchModals window pinning', () => {
  let app: ReturnType<typeof createApp> | undefined;
  const hosts: HTMLElement[] = [];

  afterEach(() => {
    app?.unmount();
    app = undefined;
    for (const el of hosts.splice(0)) el.remove();
  });

  function mountModals() {
    const main = createOverlayHost('main');
    const aux = createOverlayHost('tab-1');
    hosts.push(main.context.overlays, aux.context.overlays);

    const activeWindow = shallowRef<WindowContext>(main.context);
    const modalWindow = shallowRef<WindowContext>(main.context);
    const entries = shallowReactive(new Map<string, AuxiliaryEntry>());
    const settingsPanel = ref(false);
    stubState.settingsPanel = settingsPanel;
    const modal = ref<'' | 'newTab' | 'search' | 'delete' | 'saveAs'>('');
    const fatal = ref('');

    const shell = shallowReactive(
      proxyRefs({
        activeWindow,
        modalWindow,
        auxiliaryWindows: { entries },
        workspace: ref(null),
        store: ref({
          sessionError: '',
          fileMutationPending: false,
          activePluginDialog: null,
          pluginToasts: [],
          isDemo: false,
          isWeb: false,
          resolvePluginDialog: vi.fn(),
          dismissPluginToast: vi.fn(),
        }),
        attachments: ref(null),
        extensions: ref({ regions: {} }),
        extensionActions: ref({}),
        active: ref(null),
        activities: ref([]),
        calendarScope: ref('workspace'),
        createNewDocument: vi.fn(),
        createNewEntry: vi.fn(),
        showPlanEvent: vi.fn(),
        extensionViews: ref([]),
        viewActions: ref({}),
        workbenchCommands: ref([]),
        updateLock: ref(false),
      }),
    );

    const modals = shallowReactive(
      proxyRefs({
        importPanel: ref(false),
        importRecords: ref([]),
        recyclePanel: ref(false),
        agentPanel: ref(false),
        selectedDiff: ref(undefined),
        historyPanel: ref(false),
        historyPage: ref<'versions' | 'updates'>('versions'),
        objectDetail: ref(undefined),
        planArchiveOpen: ref(false),
        openObjectReference: vi.fn(),
        planDetail: ref(undefined),
        openPlanReference: vi.fn(),
        selectionTodo: ref(undefined),
        commandPaletteOpened: ref(false),
        settingsPanel,
        fatal,
        modal,
        modalBusy: ref(false),
        modalTitle: ref(''),
        input: ref(''),
        searchResults: ref([]),
        openSearchResult: vi.fn(),
        searchHighlightParts: () => [],
        searchResultLocation: () => '',
        searching: ref(false),
        searchError: ref(''),
        submitModal: vi.fn(),
        modalDeleteEntries: ref([]),
        modalTarget: ref(null),
        modalError: ref(''),
        setModalInputElement: vi.fn(),
      }),
    );

    const root = document.createElement('div');
    document.body.append(root);
    hosts.push(root);

    app = createApp({
      setup() {
        return () => h(WorkbenchModals);
      },
    });
    app.use(createPinia());
    app.provide(workbenchShellKey, shell as never);
    app.provide(workbenchModalsKey, modals as never);
    app.mount(root);

    return { main, aux, activeWindow, modalWindow, entries, settingsPanel, modal, fatal };
  }

  it('keeps an open settings panel pinned to main when activeWindow switches to an auxiliary window', async () => {
    const env = mountModals();
    env.settingsPanel.value = true;
    await nextTick();

    expect(env.main.context.overlays.querySelector('.settings-dialog')).not.toBeNull();
    expect(env.aux.context.overlays.querySelector('.settings-dialog')).toBeNull();

    // Switching focus to an auxiliary window must neither teleport nor close Settings.
    env.activeWindow.value = env.aux.context;
    await nextTick();

    expect(env.settingsPanel.value).toBe(true);
    expect(env.modalWindow.value).toBe(env.main.context);
    expect(env.main.context.overlays.querySelector('.settings-dialog')).not.toBeNull();
    expect(env.aux.context.overlays.querySelector('.settings-backdrop')).toBeNull();

    // Status notices still target the active window.
    env.fatal.value = 'Save failed';
    await nextTick();
    expect(env.aux.context.overlays.querySelector('.notice-stack')).not.toBeNull();
    expect(env.main.context.overlays.querySelector('.notice-stack')).toBeNull();

    // Closing Settings releases the pin so subsequent modals follow activeWindow again.
    env.settingsPanel.value = false;
    await nextTick();
    expect(env.modalWindow.value).toBe(env.aux.context);
  });

  it('opens settings in the currently active auxiliary window and keeps it pinned there when main focuses', async () => {
    const env = mountModals();
    env.entries.set('tab-1', { id: 'tab-1', kind: 'tab', context: env.aux.context } as AuxiliaryEntry);
    env.activeWindow.value = env.aux.context;
    env.settingsPanel.value = true;
    await nextTick();

    expect(env.modalWindow.value).toBe(env.aux.context);
    expect(env.aux.context.overlays.querySelector('.settings-dialog')).not.toBeNull();
    expect(env.main.context.overlays.querySelector('.settings-dialog')).toBeNull();

    env.activeWindow.value = env.main.context;
    await nextTick();

    expect(env.modalWindow.value).toBe(env.aux.context);
    expect(env.aux.context.overlays.querySelector('.settings-dialog')).not.toBeNull();

    // Closing the hosting auxiliary window falls back cleanly to main.
    env.aux.markClosed();
    env.entries.delete('tab-1');
    await nextTick();
    expect(env.modalWindow.value).toBe(env.main.context);
  });

  it('dismisses the fatal error toast when clicking its close button', async () => {
    const env = mountModals();
    env.fatal.value = '硅基流动 · API 密钥无效或无权读取模型列表';
    await nextTick();

    const closeButton = env.main.context.overlays.querySelector('.error-toast-close') as HTMLButtonElement | null;
    expect(closeButton).not.toBeNull();

    closeButton!.click();
    await nextTick();

    expect(env.fatal.value).toBe('');
    expect(env.main.context.overlays.querySelector('.notice-stack')).toBeNull();
  });
});
