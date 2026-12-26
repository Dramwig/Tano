// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { WorkspacePane } from '@tano.page/protocol';

const workbenchMock = {
  openResourceTab: vi.fn(),
};

vi.mock('@tano.page/workbench/protocol-registry', () => ({
  useWorkbenchStore: () => workbenchMock,
}));

vi.mock('@tano.page/workbench/platform/native-bridge', () => ({
  openExternalUrl: vi.fn(async () => {}),
}));

import BrowserTabView from './BrowserTabView.vue';
import { useBrowserStore } from '../store';
import { browserTabId, extractBrowserHostTitle, type BrowserBackend } from '../types';

function createMockBackend() {
  const backend: BrowserBackend = {
    open: vi.fn(async (options) => ({
      id: options.id,
      instanceId: `${options.id}-live`,
      url: options.url,
      title: extractBrowserHostTitle(options.url),
      visible: options.visible,
      createdAt: Date.now(),
    })),
    navigate: vi.fn(async (id, url) => ({
      id,
      url,
      title: extractBrowserHostTitle(url),
      visible: true,
      createdAt: Date.now(),
    })),
    setBounds: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
    history: vi.fn(async () => {}),
    setZoom: vi.fn(async (_id, zoom) => zoom),
    print: vi.fn(async () => {}),
    find: vi.fn(async () => {}),
    clearData: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    list: vi.fn(async () => []),
    subscribe: vi.fn(async () => () => {}),
  };
  return backend;
}

async function flushUi() {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

describe('BrowserTabView blank page and address bar search', () => {
  let app: App | null = null;
  let root: HTMLDivElement | null = null;
  let originalResizeObserver: typeof ResizeObserver | undefined;
  let originalRaf: typeof window.requestAnimationFrame;
  let originalCancelRaf: typeof window.cancelAnimationFrame;

  beforeEach(() => {
    localStorage.clear();
    workbenchMock.openResourceTab.mockClear();
    originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    originalRaf = window.requestAnimationFrame;
    originalCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      cb(0);
      return 1;
    };
    window.cancelAnimationFrame = () => {};
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    root?.remove();
    root = null;
    if (originalResizeObserver) {
      globalThis.ResizeObserver = originalResizeObserver;
    }
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    localStorage.clear();
  });

  function mountView(sessionId = 'b1', initialUrl?: string) {
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useBrowserStore(pinia);
    const backend = createMockBackend();
    store.bind(backend);
    store.prepareSession({ id: sessionId, url: initialUrl });

    const tabId = browserTabId(sessionId);
    const pane: WorkspacePane = {
      kind: 'pane',
      id: 'pane-1',
      tabs: [tabId],
      activeId: tabId,
    };

    root = document.createElement('div');
    document.body.append(root);
    app = createApp(() => h(BrowserTabView, { pane, tabId }));
    app.use(pinia);
    app.mount(root);

    const viewport = root.querySelector<HTMLElement>('.tano-browser-viewport');
    if (viewport) {
      viewport.getBoundingClientRect = () =>
        ({
          left: 10,
          top: 40,
          right: 810,
          bottom: 640,
          width: 800,
          height: 600,
          x: 10,
          y: 40,
          toJSON: () => ({}),
        }) as DOMRect;
    }

    return { store, backend, root };
  }

  it('casts the shadow only on the touching sidebar and drops stale samples on navigation', async () => {
    vi.useFakeTimers();
    const html = document.documentElement;
    const layout = html.dataset.layout;
    html.dataset.layout = 'continuous';
    try {
      const { root, backend, store } = mountView('edge', 'https://example.org/');
      root.className = 'app-shell';
      const sidebar = document.createElement('aside');
      sidebar.className = 'sidebar';
      sidebar.style.background = 'rgb(248, 248, 247)';
      sidebar.style.backgroundImage = 'none';
      sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 10, 660);
      root.prepend(sidebar);
      const sample = vi.fn<NonNullable<BrowserBackend['sampleEdge']>>()
        .mockResolvedValue(Array(5).fill([250, 250, 250]));
      backend.sampleEdge = sample;
      const shadow = () => sidebar.querySelector('.tano-browser-pane-shadow');
      const advance = async (ms = 200) => {
        await nextTick();
        await vi.advanceTimersByTimeAsync(ms);
        await nextTick();
      };
      const refresh = () => window.dispatchEvent(new Event('tano-theme-changed'));
      await advance();
      expect(sample).toHaveBeenCalledWith('edge', 'edge-live');
      expect(shadow()).not.toBeNull();
      sample.mockResolvedValueOnce(Array(5).fill([255, 255, 255]));
      await advance(1250);
      expect(shadow()).toBeNull();
      await advance(1250);
      expect(shadow()).not.toBeNull();

      const calls = sample.mock.calls.length;
      html.dataset.material = 'builtin:raised';
      refresh();
      await advance();
      expect(shadow()).toBeNull();
      delete html.dataset.material;
      html.dataset.layout = 'islands';
      refresh();
      await advance();
      html.dataset.layout = 'continuous';
      sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 5, 660);
      refresh();
      await advance();
      expect(sample).toHaveBeenCalledTimes(calls);

      sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 10, 660);
      let resolve!: (value: null | [number, number, number][]) => void;
      sample.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
      refresh();
      await advance();
      await store.navigate('edge', 'about:blank');
      resolve(Array(5).fill([250, 250, 250]));
      await advance(2500);
      expect(shadow()).toBeNull();
      expect(sample).toHaveBeenCalledTimes(calls + 1);
    } finally {
      if (layout === undefined) delete html.dataset.layout;
      else html.dataset.layout = layout;
      delete html.dataset.material;
      vi.useRealTimers();
    }
  });

  it('renders the default blank page without home button, dropdown caret, or plus button', async () => {
    const { backend, root } = mountView('blank-1');
    await flushUi();

    expect(root.querySelector('[data-autp-id="browser-blank-page"]')).not.toBeNull();
    expect(root.querySelector('[data-autp-id="browser-home"]')).toBeNull();
    expect(root.querySelector('[data-autp-id="browser-new"]')).toBeNull();
    expect(root.querySelector('[data-autp-id="browser-more"]')).not.toBeNull();
    const trigger = root.querySelector<HTMLButtonElement>('[data-autp-id="browser-address-engine-trigger"]')!;
    expect(trigger.querySelectorAll('svg')).toHaveLength(1);
    const addressInput = root.querySelector<HTMLInputElement>('[data-autp-id="browser-address"]');
    expect(addressInput?.value).toBe('');
    expect(backend.open).not.toHaveBeenCalled();
  });

  it('shows a clickable search engine icon in the address bar to switch engines without losing typed text', async () => {
    const { store, backend, root } = mountView('search-1');
    await flushUi();

    const addressInput = root.querySelector<HTMLInputElement>('[data-autp-id="browser-address"]')!;
    addressInput.focus();
    addressInput.value = '12312';
    addressInput.dispatchEvent(new Event('input'));
    await nextTick();

    const trigger = root.querySelector<HTMLButtonElement>('[data-autp-id="browser-address-engine-trigger"]')!;
    expect(trigger).not.toBeNull();
    expect(trigger.querySelector('svg.tano-engine-icon')).not.toBeNull();
    trigger.getBoundingClientRect = () =>
      ({
        left: 124.5,
        top: 42,
        right: 146.5,
        bottom: 64,
        width: 22,
        height: 22,
        x: 124.5,
        y: 42,
        toJSON: () => ({}),
      }) as DOMRect;

    trigger.click();
    await nextTick();

    const engineMenu = document.body.querySelector<HTMLElement>('[data-autp-id="browser-engine-menu"]')!;
    expect(engineMenu.classList.contains('dropdown')).toBe(true);
    expect(engineMenu.classList.contains('compact-action-menu')).toBe(true);
    expect(engineMenu.style.left).toBe('124.5px');

    const baiduOption = document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-engine-option-baidu"]')!;
    expect(baiduOption).not.toBeNull();
    baiduOption.click();
    await nextTick();

    expect(store.searchEngineId).toBe('baidu');
    expect(addressInput.value).toBe('12312');
    expect(document.body.querySelector('[data-autp-id="browser-engine-menu"]')).toBeNull();

    const form = addressInput.closest('form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushUi();

    expect(store.sessions['search-1'].url).toBe('https://www.baidu.com/s?wd=12312');
    expect(backend.open).toHaveBeenCalledTimes(1);
    expect(backend.open).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'search-1',
        url: 'https://www.baidu.com/s?wd=12312',
        visible: true,
      }),
    );
    expect(root.querySelector('[data-autp-id="browser-blank-page"]')).toBeNull();
  });

  it('opens the More menu with zoom, find, print, history, and clear data controls', async () => {
    const { store, backend, root } = mountView('more-test');
    await flushUi();

    const startEngineTrigger = root.querySelector<HTMLButtonElement>('[data-autp-id="browser-blank-engine-trigger"]')!;
    startEngineTrigger.click();
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-engine-option-google"]')!.click();
    await nextTick();
    expect(store.searchEngineId).toBe('google');

    const blankInput = root.querySelector<HTMLInputElement>('[data-autp-id="browser-blank-search"]')!;
    blankInput.value = 'tauri webview';
    blankInput.dispatchEvent(new Event('input'));
    await nextTick();

    blankInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushUi();

    expect(store.sessions['more-test'].url).toBe('https://www.google.com/search?q=tauri%20webview');
    expect(backend.open).toHaveBeenCalledTimes(1);

    const moreButton = root.querySelector<HTMLButtonElement>('[data-autp-id="browser-more"]')!;
    moreButton.click();
    await nextTick();

    const moreMenu = document.body.querySelector<HTMLElement>('[data-autp-id="browser-more-menu"]')!;
    expect(moreMenu).not.toBeNull();
    expect(moreMenu.classList.contains('dropdown')).toBe(true);
    expect(moreMenu.classList.contains('compact-action-menu')).toBe(true);
    expect(document.body.querySelector('[data-autp-id="browser-zoom-value"]')?.textContent).toBe('100%');

    document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-more-engine"]')!.click();
    await flushUi();
    const engineSubmenu = document.body.querySelector<HTMLElement>('[data-autp-id="browser-more-engine-list"]')!;
    expect(engineSubmenu).not.toBeNull();
    expect(engineSubmenu.classList.contains('compact-action-menu')).toBe(true);

    document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-zoom-in"]')!.click();
    await flushUi();
    expect(backend.setZoom).toHaveBeenCalledWith('more-test', 1.1);
    expect(document.body.querySelector('[data-autp-id="browser-zoom-value"]')?.textContent).toBe('110%');

    document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-zoom-reset"]')!.click();
    await flushUi();
    expect(backend.setZoom).toHaveBeenLastCalledWith('more-test', 1);

    document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-more-find"]')!.click();
    await flushUi();
    expect(document.body.querySelector('[data-autp-id="browser-more-menu"]')).toBeNull();
    const findInput = root.querySelector<HTMLInputElement>('[data-autp-id="browser-find-input"]')!;
    expect(findInput).not.toBeNull();
    findInput.value = 'tauri';
    findInput.dispatchEvent(new Event('input'));
    await nextTick();
    root.querySelector<HTMLButtonElement>('[data-autp-id="browser-find-next"]')!.click();
    await flushUi();
    expect(backend.find).toHaveBeenCalledWith('more-test', 'tauri', false);

    moreButton.click();
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-more-print"]')!.click();
    await flushUi();
    expect(backend.print).toHaveBeenCalledWith('more-test');

    moreButton.click();
    await nextTick();
    document.body.querySelector<HTMLButtonElement>('[data-autp-id="browser-more-clear-data"]')!.click();
    await flushUi();
    expect(backend.clearData).toHaveBeenCalledWith('more-test');
    expect(store.historyEntries).toHaveLength(0);
  });

  it('supports adding, removing, and opening shortcuts on the start page', async () => {
    const { store, backend, root } = mountView('shortcuts-test');
    await flushUi();

    expect(root.querySelector('[data-autp-id="browser-shortcut-github"]')).not.toBeNull();

    root.querySelector<HTMLButtonElement>('[data-autp-id="browser-shortcut-add"]')!.click();
    await nextTick();

    const nameInput = document.body.querySelector<HTMLInputElement>('[data-autp-id="browser-shortcut-name-input"]')!;
    const urlInput = document.body.querySelector<HTMLInputElement>('[data-autp-id="browser-shortcut-url-input"]')!;
    nameInput.value = 'MDN';
    nameInput.dispatchEvent(new Event('input'));
    urlInput.value = 'developer.mozilla.org';
    urlInput.dispatchEvent(new Event('input'));
    await nextTick();

    urlInput.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushUi();

    const added = store.shortcuts.find((item) => item.title === 'MDN');
    expect(added?.url).toBe('https://developer.mozilla.org/');

    root.querySelector<HTMLButtonElement>(`[data-autp-id="browser-shortcut-remove-${added!.id}"]`)!.click();
    await nextTick();
    expect(store.shortcuts.some((item) => item.title === 'MDN')).toBe(false);

    root.querySelector<HTMLButtonElement>('[data-autp-id="browser-shortcut-github"]')!.click();
    await flushUi();
    expect(store.sessions['shortcuts-test'].url).toBe('https://github.com/');
    expect(backend.open).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'shortcuts-test', url: 'https://github.com/' }),
    );
  });
});
