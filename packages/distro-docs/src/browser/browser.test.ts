// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { browserContribution } from './distro/contribution';
import { useBrowserStore } from './store';
import {
  BROWSER_BLANK_URL,
  BROWSER_SEARCH_ENGINE_STORAGE_KEY,
  browserTabId,
  DEFAULT_BROWSER_URL,
  extractBrowserFaviconFallback,
  extractBrowserHostTitle,
  isBrowserBlankUrl,
  isBrowserTab,
  normalizeBrowserUrl,
  parseBrowserSessionId,
  resolveBrowserInput,
  resolveBrowserTabFavicon,
  sanitizeBrowserFavicon,
  type BrowserBackend,
  type BrowserStateEvent,
} from './types';

function createMockBrowserBackend() {
  let subscriber: ((event: BrowserStateEvent) => void) | undefined;
  const closed: string[] = [];
  const boundsCalls: { id: string; visible: boolean }[] = [];

  const backend: BrowserBackend = {
    open: vi.fn(async (options) => ({
      id: options.id,
      instanceId: options.id + "-live",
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
    setBounds: vi.fn(async (id, _bounds, visible) => {
      boundsCalls.push({ id, visible });
    }),
    reload: vi.fn(async () => {}),
    history: vi.fn(async () => {}),
    close: vi.fn(async (id) => {
      closed.push(id);
    }),
    list: vi.fn(async () => []),
    subscribe: vi.fn(async (listener) => {
      subscriber = listener;
      return () => {
        subscriber = undefined;
      };
    }),
  };

  return {
    backend,
    closed,
    boundsCalls,
    emitState: (event: BrowserStateEvent) => subscriber?.(event),
  };
}

describe('browser helpers, store, and contribution', () => {
  afterEach(() => {
    if (typeof localStorage !== 'undefined') localStorage.clear();
  });

  it('defaults new browser tabs to the blank start page and detects blank URLs', () => {
    expect(DEFAULT_BROWSER_URL).toBe(BROWSER_BLANK_URL);
    expect(isBrowserBlankUrl('')).toBe(true);
    expect(isBrowserBlankUrl('   ')).toBe(true);
    expect(isBrowserBlankUrl('about:blank')).toBe(true);
    expect(isBrowserBlankUrl('ABOUT:BLANK')).toBe(true);
    expect(isBrowserBlankUrl('https://tano.page')).toBe(false);

    const store = useBrowserStore(createPinia());
    const session = store.prepareSession();
    expect(session.url).toBe('about:blank');
    expect(session.title).toBe('新网页');
  });

  it('normalizes valid http/https/about:blank URLs, resolves search queries, and rejects unsafe schemes', () => {
    expect(browserTabId('web1')).toBe('browser:web1');
    expect(isBrowserTab('browser:web1')).toBe(true);
    expect(isBrowserTab('browser:')).toBe(false);
    expect(parseBrowserSessionId('browser:web1')).toBe('web1');

    expect(normalizeBrowserUrl('tano.page/docs')).toEqual({ ok: true, url: 'https://tano.page/docs' });
    expect(normalizeBrowserUrl('http://localhost:3000')).toEqual({ ok: true, url: 'http://localhost:3000/' });
    expect(normalizeBrowserUrl('localhost:5173/app')).toEqual({ ok: true, url: 'http://localhost:5173/app' });
    expect(normalizeBrowserUrl('localhost')).toEqual({ ok: true, url: 'http://localhost/' });
    expect(normalizeBrowserUrl('127.0.0.1:8080/health')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8080/health',
    });
    expect(normalizeBrowserUrl('[::1]:3000')).toEqual({ ok: true, url: 'http://[::1]:3000/' });
    expect(normalizeBrowserUrl('')).toEqual({ ok: true, url: 'about:blank' });

    expect(resolveBrowserInput('test')).toEqual({
      ok: true,
      kind: 'search',
      query: 'test',
      url: 'https://www.bing.com/search?q=test',
    });
    expect(resolveBrowserInput('vue 3 watch', 'google')).toEqual({
      ok: true,
      kind: 'search',
      query: 'vue 3 watch',
      url: 'https://www.google.com/search?q=vue%203%20watch',
    });
    expect(resolveBrowserInput('今天天气', 'baidu')).toEqual({
      ok: true,
      kind: 'search',
      query: '今天天气',
      url: 'https://www.baidu.com/s?wd=%E4%BB%8A%E5%A4%A9%E5%A4%A9%E6%B0%94',
    });
    expect(resolveBrowserInput('rust: trait bounds', 'duckduckgo')).toEqual({
      ok: true,
      kind: 'search',
      query: 'rust: trait bounds',
      url: 'https://duckduckgo.com/?q=rust%3A%20trait%20bounds',
    });
    expect(resolveBrowserInput('3.14').ok && resolveBrowserInput('3.14')).toMatchObject({
      ok: true,
      kind: 'search',
      query: '3.14',
    });
    expect(resolveBrowserInput('12:30')).toMatchObject({
      ok: true,
      kind: 'search',
      query: '12:30',
    });
    expect(resolveBrowserInput('v1.2.3')).toMatchObject({
      ok: true,
      kind: 'search',
      query: 'v1.2.3',
    });

    expect(normalizeBrowserUrl('file:///etc/passwd').ok).toBe(false);
    expect(normalizeBrowserUrl('javascript:alert(1)').ok).toBe(false);
    expect(normalizeBrowserUrl('tauri://localhost').ok).toBe(false);
    expect(normalizeBrowserUrl('data:text/html,hi').ok).toBe(false);
  });

  it('navigates search queries using the selected search engine and supports returning to blank page', async () => {
    const store = useBrowserStore(createPinia());
    const mock = createMockBrowserBackend();
    store.bind(mock.backend);

    store.prepareSession({ id: 'search-tab' });
    expect(store.sessions['search-tab'].url).toBe('about:blank');

    store.setSearchEngine('google');
    await store.navigate('search-tab', 'test');
    expect(store.sessions['search-tab'].url).toBe('https://www.google.com/search?q=test');
    expect(store.sessions['search-tab'].title).toBe('test');

    await store.mountWebview('search-tab', { x: 0, y: 0, width: 800, height: 600 }, true);
    await store.navigate('search-tab', 'about:blank');
    expect(store.sessions['search-tab'].url).toBe('about:blank');
    expect(store.sessions['search-tab'].title).toBe('新网页');
    if (typeof localStorage !== 'undefined') {
      expect(localStorage.getItem(BROWSER_SEARCH_ENGINE_STORAGE_KEY)).toBe('google');
    }
  });

  it('blocks a blank replacement after a failed close until cleanup succeeds', async () => {
    const store = useBrowserStore(createPinia());
    const { backend } = createMockBrowserBackend();
    store.bind(backend);
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    store.prepareSession({ id: 'tab', url: 'https://example.com' });
    await store.mountWebview('tab', bounds, true);
    vi.mocked(backend.close).mockRejectedValueOnce(new Error('close failed'));
    await expect(store.closeSession('tab')).rejects.toThrow('close failed');
    expect(store.error).toBeTruthy();
    store.prepareSession({ id: 'tab', url: 'about:blank' });
    await expect(store.mountWebview('tab', bounds, true)).rejects.toThrow();
    expect(backend.open).toHaveBeenCalledTimes(1);
    await store.closeSession('tab');
    store.prepareSession({ id: 'tab', url: 'about:blank' });
    expect((await store.mountWebview('tab', bounds, true)).url).toBe('about:blank');
    expect(store.error).toBe('');
  });

  it('closes a late child before reusing the same tab id', async () => {
    const store = useBrowserStore(createPinia());
    const { backend, closed } = createMockBrowserBackend();
    store.bind(backend);
    const open = backend.open;
    let finish!: () => void;
    const blocked = new Promise<void>(resolve => { finish = resolve; });
    backend.open = vi.fn(async options => {
      await blocked;
      return open(options);
    });
    const bounds = { x: 0, y: 0, width: 100, height: 100 };
    const stale = expect(store.mountWebview('tab', bounds, false)).rejects.toThrow();
    const closing = store.closeSession('tab');
    const replacement = store.mountWebview('tab', bounds, true);
    expect(backend.open).toHaveBeenCalledTimes(1);
    expect(closed).toEqual(['tab']);
    finish();
    await Promise.all([stale, closing, replacement]);
    expect(closed).toEqual(['tab', 'tab']);
    expect(backend.open).toHaveBeenCalledTimes(2);
    expect(store.sessions.tab.visible).toBe(true);
    expect(store.error).toBe('');
  });

  it('manages multi-instance sessions, native event sync, navigation, and disposeAll', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useBrowserStore(pinia);
    const mock = createMockBrowserBackend();
    store.bind(mock.backend);
    await Promise.resolve();

    const s1 = store.prepareSession({ id: 'b1', url: 'https://example.com' });
    const s2 = store.prepareSession({ id: 'b2', url: 'https://github.com' });
    expect(s1.title).toBe('example.com');
    expect(s2.title).toBe('github.com');

    await store.mountWebview('b1', { x: 10, y: 40, width: 800, height: 600 }, true);
    expect(store.sessions.b1.mounted).toBe(true);
    expect(store.sessions.b1.visible).toBe(true);

    mock.emitState({ id: 'b1', instanceId: 'b1-retired', url: 'https://stale.invalid', title: 'stale' });
    expect(store.sessions.b1.title).toBe('example.com');
    mock.emitState({ id: 'b1', instanceId: 'b1-live', url: 'https://example.com/guide', title: 'Example Guide' });
    expect(store.sessions.b1.url).toBe('https://example.com/guide');
    expect(store.sessions.b1.title).toBe('Example Guide');

    await store.navigate('b1', 'docs.tano.page');
    expect(store.sessions.b1.url).toBe('https://docs.tano.page/');

    await expect(store.navigate('b1', 'file:///secret')).rejects.toThrow('不支持的协议');

    await store.setBounds('b1', { x: 10, y: 40, width: 800, height: 600 }, false);
    expect(mock.boundsCalls.at(-1)).toEqual({ id: 'b1', visible: false });

    await store.goBack('b1');
    await store.goForward('b1');
    await store.reload('b1');
    expect(mock.backend.history).toHaveBeenCalledWith('b1', 'back');
    expect(mock.backend.history).toHaveBeenCalledWith('b1', 'forward');
    expect(mock.backend.reload).toHaveBeenCalledWith('b1');

    await store.disposeAll();
    expect(mock.closed.sort()).toEqual(['b1', 'b2']);
    expect(Object.keys(store.sessions)).toHaveLength(0);
  });

  it('registers contributions only on desktop native runtime', () => {
    const pinia = createPinia();
    setActivePinia(pinia);

    expect(
      browserContribution.create?.({ pinia, native: false, mobile: false, demo: true } as never),
    ).toBeUndefined();
    expect(
      browserContribution.create?.({ pinia, native: true, mobile: true, demo: false } as never),
    ).toBeUndefined();

    const created = browserContribution.create?.({
      pinia,
      native: true,
      mobile: false,
      demo: false,
    } as never);
    expect(created?.resources?.[0]?.scheme).toBe('browser');
    expect(created?.views?.[0]?.multiInstance).toBe(true);
    expect(created?.views?.[0]?.lifetime).toBe('open');
    expect(created?.views?.[0]?.topbar).toBeUndefined();
    expect(created?.commands?.some((c) => c.id === 'browser.new' && c.placement === 'new-tab')).toBe(true);
    expect(
      created?.agentTools?.map((tool) => ('name' in tool ? tool.name : tool.id)),
    ).toEqual([
      'browser_list_tabs',
      'browser_open_url',
      'browser_navigate',
      'browser_close_tab',
    ]);
  });

  it('resolves, syncs, and clears webpage favicons for browser tabs', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useBrowserStore(pinia);
    const mock = createMockBrowserBackend();
    store.bind(mock.backend);
    await Promise.resolve();

    expect(sanitizeBrowserFavicon('data:image/png;base64,abc')).toBe('data:image/png;base64,abc');
    expect(sanitizeBrowserFavicon('https://cdn.example.com/icon.png')).toBe(
      'https://cdn.example.com/icon.png',
    );
    expect(sanitizeBrowserFavicon('javascript:alert(1)')).toBe('');
    expect(extractBrowserFaviconFallback('https://chatgpt.com/c/123')).toBe(
      'https://chatgpt.com/favicon.ico',
    );
    expect(extractBrowserFaviconFallback('http://127.0.0.1:8080/')).toBe('');
    expect(extractBrowserFaviconFallback('about:blank')).toBe('');

    const created = browserContribution.create?.({
      pinia,
      native: true,
      mobile: false,
      demo: false,
    } as never);
    const resolveTab = created?.views?.[0]?.resolveTab;

    const blank = store.prepareSession({ id: 'fav1' });
    expect(resolveBrowserTabFavicon(blank)).toBeUndefined();
    expect(resolveTab?.(browserTabId('fav1'))?.iconUrl).toBeUndefined();

    await store.mountWebview('fav1', { x: 0, y: 0, width: 800, height: 600 }, true);
    await store.navigate('fav1', 'https://chatgpt.com/');
    expect(resolveTab?.(browserTabId('fav1'))?.iconUrl).toBe('https://chatgpt.com/favicon.ico');

    const nativePng = 'data:image/png;base64,iVBORw0KGgo=';
    mock.emitState({
      id: 'fav1',
      instanceId: 'fav1-live',
      url: 'https://chatgpt.com/',
      title: 'ChatGPT',
      favicon: nativePng,
    });
    expect(store.sessions.fav1.favicon).toBe(nativePng);
    expect(resolveTab?.(browserTabId('fav1'))?.iconUrl).toBe(nativePng);

    // Navigating to a different origin clears the previous native favicon.
    await store.navigate('fav1', 'http://127.0.0.1:5173/dashboard');
    expect(store.sessions.fav1.favicon).toBe('');
    expect(resolveTab?.(browserTabId('fav1'))?.iconUrl).toBeUndefined();

    // Native WebView2 favicon (data URI) works even for local HTTP pages.
    mock.emitState({
      id: 'fav1',
      instanceId: 'fav1-live',
      url: 'http://127.0.0.1:5173/dashboard',
      title: 'AUTP-Bench',
      favicon: nativePng,
    });
    expect(resolveTab?.(browserTabId('fav1'))?.iconUrl).toBe(nativePng);

    // Returning to blank clears favicon.
    await store.navigate('fav1', 'about:blank');
    expect(store.sessions.fav1.favicon).toBe('');
    expect(resolveTab?.(browserTabId('fav1'))?.iconUrl).toBeUndefined();
  });
});
