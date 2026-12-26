// SPDX-License-Identifier: Apache-2.0
import { acceptHMRUpdate, defineStore } from 'pinia';
import { ref } from 'vue';
import { t } from '@tano.page/workbench/i18n';
import type { UnlistenFn } from '@tano.page/workbench/platform/native-bridge';
import {
  BROWSER_BLANK_URL,
  BROWSER_HISTORY_STORAGE_KEY,
  BROWSER_SEARCH_ENGINE_STORAGE_KEY,
  BROWSER_SHORTCUTS_STORAGE_KEY,
  browserTabId,
  DEFAULT_BROWSER_SEARCH_ENGINE_ID,
  DEFAULT_BROWSER_SHORTCUTS,
  DEFAULT_BROWSER_URL,
  extractBrowserHostTitle,
  isBrowserBlankUrl,
  isBrowserSearchEngineId,
  resolveBrowserInput,
  sanitizeBrowserFavicon,
  type BrowserBackend,
  type BrowserBounds,
  type BrowserHistoryEntry,
  type BrowserSearchEngineId,
  type BrowserSessionState,
  type BrowserSessionSummary,
  type BrowserShortcut,
  type BrowserStateEvent,
} from './types';

const MAX_BROWSER_HISTORY = 50;
const MAX_BROWSER_SHORTCUTS = 16;

function readSavedSearchEngine(): BrowserSearchEngineId {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_BROWSER_SEARCH_ENGINE_ID;
    const stored = localStorage.getItem(BROWSER_SEARCH_ENGINE_STORAGE_KEY);
    return isBrowserSearchEngineId(stored) ? stored : DEFAULT_BROWSER_SEARCH_ENGINE_ID;
  } catch {
    return DEFAULT_BROWSER_SEARCH_ENGINE_ID;
  }
}

function readSavedHistory(): BrowserHistoryEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(BROWSER_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is BrowserHistoryEntry =>
          Boolean(item) &&
          typeof item.url === 'string' &&
          !isBrowserBlankUrl(item.url) &&
          typeof item.title === 'string' &&
          typeof item.visitedAt === 'number',
      )
      .slice(0, MAX_BROWSER_HISTORY);
  } catch {
    return [];
  }
}

function saveHistory(entries: readonly BrowserHistoryEntry[]) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BROWSER_HISTORY_STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {
    // Ignore storage quota or sandbox failures.
  }
}

function readSavedShortcuts(): BrowserShortcut[] {
  try {
    if (typeof localStorage === 'undefined') return [...DEFAULT_BROWSER_SHORTCUTS];
    const raw = localStorage.getItem(BROWSER_SHORTCUTS_STORAGE_KEY);
    if (raw === null) return [...DEFAULT_BROWSER_SHORTCUTS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_BROWSER_SHORTCUTS];
    return parsed
      .filter(
        (item): item is BrowserShortcut =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          item.id.length > 0 &&
          typeof item.title === 'string' &&
          item.title.trim().length > 0 &&
          typeof item.url === 'string' &&
          !isBrowserBlankUrl(item.url),
      )
      .slice(0, MAX_BROWSER_SHORTCUTS);
  } catch {
    return [...DEFAULT_BROWSER_SHORTCUTS];
  }
}

function saveShortcuts(items: readonly BrowserShortcut[]) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BROWSER_SHORTCUTS_STORAGE_KEY, JSON.stringify(items));
    }
  } catch {
    // Ignore storage quota or sandbox failures.
  }
}

function hasSameBrowserOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

export const useBrowserStore = defineStore('browser', () => {
  const sessions = ref<Record<string, BrowserSessionState>>({});
  const searchEngineId = ref<BrowserSearchEngineId>(readSavedSearchEngine());
  const historyEntries = ref<BrowserHistoryEntry[]>(readSavedHistory());
  const shortcuts = ref<BrowserShortcut[]>(readSavedShortcuts());
  const error = ref('');
  let backend: BrowserBackend | undefined;
  let unlisten: UnlistenFn | undefined;
  const instances = new Map<string, string>();
  const failedCloses = new Set<string>();
  const closing = new Map<string, Promise<void>>();
  const mounting = new Map<string, Promise<BrowserSessionState>>();

  function setSearchEngine(next: BrowserSearchEngineId) {
    if (!isBrowserSearchEngineId(next)) return;
    searchEngineId.value = next;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(BROWSER_SEARCH_ENGINE_STORAGE_KEY, next);
      }
    } catch {
      // Session selection still works when storage is unavailable.
    }
  }

  function defaultBlankTitle(): string {
    return t('新网页');
  }

  function recordHistory(url: string, title?: string) {
    if (isBrowserBlankUrl(url)) return;
    const cleanTitle = title?.trim() || extractBrowserHostTitle(url);
    const next: BrowserHistoryEntry[] = [
      { url, title: cleanTitle, visitedAt: Date.now() },
      ...historyEntries.value.filter((entry) => entry.url !== url),
    ].slice(0, MAX_BROWSER_HISTORY);
    historyEntries.value = next;
    saveHistory(next);
  }

  function handleStateEvent(event: BrowserStateEvent) {
    const session = sessions.value[event.id];
    if (!session || !event.instanceId || instances.get(event.id) !== event.instanceId) return;
    if (event.url) {
      const originChanged = !hasSameBrowserOrigin(session.url, event.url);
      session.url = event.url;
      if (isBrowserBlankUrl(event.url)) {
        session.title = defaultBlankTitle();
        session.favicon = '';
        return;
      }
      if (originChanged && event.favicon === undefined) {
        session.favicon = '';
      }
    }
    if (event.title && event.title.trim().toLowerCase() !== BROWSER_BLANK_URL) {
      session.title = event.title;
    }
    if (event.favicon !== undefined) {
      session.favicon = sanitizeBrowserFavicon(event.favicon);
    }
    if (!isBrowserBlankUrl(session.url)) {
      recordHistory(session.url, session.title);
    }
  }

  function bind(next: BrowserBackend) {
    unlisten?.();
    unlisten = undefined;
    backend = next;
    error.value = '';
    void next
      .subscribe(event => { if (backend === next) handleStateEvent(event); })
      .then((stop) => {
        if (backend === next) unlisten = stop;
        else stop();
      })
      .catch(() => {});
  }

  function unbind() {
    unlisten?.();
    unlisten = undefined;
    backend = undefined;
  }

  function requireBackend(): BrowserBackend {
    if (!backend) {
      throw new Error(t('内置浏览器原生能力不可用，请确认在桌面端启用了内置浏览器模块。'));
    }
    return backend;
  }

  function prepareSession(options: { id?: string; url?: string; title?: string } = {}): BrowserSessionState {
    const id = options.id?.trim() || crypto.randomUUID().replaceAll('-', '').slice(0, 12);
    const existing = sessions.value[id];
    if (existing) {
      if (options.url !== undefined) {
        const resolved = resolveBrowserInput(options.url, searchEngineId.value);
        if (resolved.ok) {
          if (resolved.kind === 'blank' || !hasSameBrowserOrigin(existing.url, resolved.url)) {
            existing.favicon = '';
          }
          existing.url = resolved.url;
          if (resolved.kind === 'blank') existing.title = options.title?.trim() || defaultBlankTitle();
        }
      }
      return existing;
    }
    const resolved = resolveBrowserInput(options.url ?? DEFAULT_BROWSER_URL, searchEngineId.value);
    const url = resolved.ok ? resolved.url : DEFAULT_BROWSER_URL;
    const fallbackTitle = !resolved.ok || resolved.kind === 'blank'
      ? defaultBlankTitle()
      : resolved.kind === 'search'
        ? resolved.query
        : extractBrowserHostTitle(url);
    const next: BrowserSessionState = {
      id,
      tabId: browserTabId(id),
      url,
      title: options.title?.trim() || fallbackTitle,
      favicon: '',
      zoom: 1,
      mounted: false,
      visible: false,
      createdAt: Date.now(),
      error: resolved.ok ? '' : resolved.error,
    };
    sessions.value = { ...sessions.value, [id]: next };
    return next;
  }

  async function mountWebview(
    id: string,
    bounds: BrowserBounds,
    visible: boolean,
  ): Promise<BrowserSessionState> {
    if (!sessions.value[id]) prepareSession({ id });
    const session = sessions.value[id];
    if (session.mounted) {
      await setBounds(id, bounds, visible);
      return session;
    }
    const inflight = mounting.get(id);
    if (inflight) return inflight;

    const task = (async () => {
      const activeBackend = requireBackend();
      const previous = closing.get(id);
      if (previous) {
        await previous;
        if (backend !== activeBackend || sessions.value[id] !== session) throw new Error(t('命令已不可用'));
      }
      if (failedCloses.has(id)) throw new Error(t('无法关闭浏览器视图'));
      const summary = await activeBackend.open({
        id,
        url: session.url,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        visible,
      });
      if (backend !== activeBackend || sessions.value[id] !== session) throw new Error(t('命令已不可用'));
      if (summary.instanceId) instances.set(id, summary.instanceId);
      session.url = summary.url;
      if (isBrowserBlankUrl(summary.url)) {
        session.title = defaultBlankTitle();
        session.favicon = '';
      } else {
        if (summary.title) session.title = summary.title;
        if (summary.favicon !== undefined) {
          session.favicon = sanitizeBrowserFavicon(summary.favicon);
        }
      }
      session.visible = summary.visible;
      session.mounted = true;
      session.error = '';
      return session;
    })();
    mounting.set(id, task);
    try {
      return await task;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (sessions.value[id] === session) {
        session.error = message;
        error.value = message;
      }
      throw cause;
    } finally {
      if (mounting.get(id) === task) mounting.delete(id);
    }
  }

  async function navigate(id: string, rawInput: string): Promise<BrowserSessionState> {
    const session = sessions.value[id] ?? prepareSession({ id });
    const resolved = resolveBrowserInput(rawInput, searchEngineId.value);
    if (!resolved.ok) {
      session.error = resolved.error;
      throw new Error(resolved.error);
    }
    session.error = '';
    if (resolved.kind === 'blank' || !hasSameBrowserOrigin(session.url, resolved.url)) {
      session.favicon = '';
    }
    session.url = resolved.url;
    session.title =
      resolved.kind === 'blank'
        ? defaultBlankTitle()
        : resolved.kind === 'search'
          ? resolved.query
          : extractBrowserHostTitle(resolved.url);
    if (session.mounted) {
      const activeBackend = requireBackend();
      const summary = await activeBackend.navigate(id, resolved.url);
      session.url = summary.url;
      if (isBrowserBlankUrl(summary.url)) {
        session.title = defaultBlankTitle();
        session.favicon = '';
      } else {
        if (resolved.kind !== 'search' && summary.title) {
          session.title = summary.title;
        }
        if (summary.favicon !== undefined) {
          session.favicon = sanitizeBrowserFavicon(summary.favicon);
        }
      }
    }
    if (!isBrowserBlankUrl(session.url)) {
      recordHistory(session.url, session.title);
    }
    return session;
  }

  async function setBounds(id: string, bounds: BrowserBounds, visible: boolean): Promise<void> {
    const session = sessions.value[id];
    if (!backend) return;
    if (visible && (!session || !session.mounted)) return;
    if (session) session.visible = visible;
    await backend.setBounds(id, bounds, visible);
  }

  async function sampleEdge(id: string) {
    const session = sessions.value[id];
    const instance = instances.get(id);
    const source = backend;
    if (!instance || !source?.sampleEdge || !session?.visible || !session.mounted) return null;
    const url = session.url;
    const samples = await source.sampleEdge(id, instance);
    if (source !== backend || instances.get(id) !== instance || session.url !== url || !session.visible) {
      return null;
    }
    return samples;
  }

  async function reload(id: string): Promise<void> {
    const session = sessions.value[id];
    if (!session || !session.mounted) return;
    await requireBackend().reload(id);
  }

  async function goBack(id: string): Promise<void> {
    const session = sessions.value[id];
    if (!session || !session.mounted) return;
    await requireBackend().history(id, 'back');
  }

  async function goForward(id: string): Promise<void> {
    const session = sessions.value[id];
    if (!session || !session.mounted) return;
    await requireBackend().history(id, 'forward');
  }

  async function setZoom(id: string, zoom: number): Promise<number> {
    const session = sessions.value[id];
    const clamped = Math.min(3, Math.max(0.25, Number.isFinite(zoom) ? zoom : 1));
    if (!session) return clamped;
    session.zoom = clamped;
    if (!session.mounted) return clamped;
    const activeBackend = requireBackend();
    if (!activeBackend.setZoom) return clamped;
    const applied = await activeBackend.setZoom(id, clamped);
    session.zoom = applied;
    return applied;
  }

  async function printPage(id: string): Promise<void> {
    const session = sessions.value[id];
    if (!session || !session.mounted || isBrowserBlankUrl(session.url)) return;
    const activeBackend = requireBackend();
    if (!activeBackend.print) {
      throw new Error(t('当前运行时不支持打印页面，请重启桌面端后重试。'));
    }
    await activeBackend.print(id);
  }

  async function findInPage(id: string, query: string, backwards = false): Promise<void> {
    const session = sessions.value[id];
    if (!session || !session.mounted || isBrowserBlankUrl(session.url)) return;
    const activeBackend = requireBackend();
    if (!activeBackend.find) {
      throw new Error(t('当前运行时不支持页面查找，请重启桌面端后重试。'));
    }
    await activeBackend.find(id, query, backwards);
  }

  async function clearBrowsingData(id?: string): Promise<void> {
    historyEntries.value = [];
    saveHistory([]);
    if (!backend?.clearData) return;
    await backend.clearData(id);
  }

  function addShortcut(rawTitle: string, rawUrl: string): BrowserShortcut {
    const resolved = resolveBrowserInput(rawUrl, searchEngineId.value);
    if (!resolved.ok) {
      throw new Error(resolved.error);
    }
    if (resolved.kind !== 'url') {
      throw new Error(t('请输入有效的网页地址'));
    }
    const title = rawTitle.trim() || extractBrowserHostTitle(resolved.url);
    const id = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
    const created: BrowserShortcut = { id, title, url: resolved.url };
    const next = [
      ...shortcuts.value.filter((item) => item.url !== resolved.url),
      created,
    ].slice(-MAX_BROWSER_SHORTCUTS);
    shortcuts.value = next;
    saveShortcuts(next);
    return created;
  }

  function removeShortcut(id: string) {
    const next = shortcuts.value.filter((item) => item.id !== id);
    if (next.length === shortcuts.value.length) return;
    shortcuts.value = next;
    saveShortcuts(next);
  }

  async function closeSession(id: string): Promise<void> {
    const pending = mounting.get(id);
    const retiring = backend;
    instances.delete(id);
    mounting.delete(id);
    if (sessions.value[id]) {
      const next = { ...sessions.value };
      delete next[id];
      sessions.value = next;
    }
    if (!retiring) return;
    const previous = closing.get(id);
    const task = (async () => {
      if (previous) await previous.catch(() => {});
      const first = retiring.close(id);
      if (!pending) await first;
      // Async IPC may start opening after the first close was dispatched.
      // Finish cleanup before allowing a replacement to use this ID.
      if (pending) {
        await Promise.allSettled([first, pending]);
        if (backend === retiring) await retiring.close(id);
      }
    })();
    closing.set(id, task);
    try {
      await task;
      if (backend === retiring && failedCloses.delete(id) && !failedCloses.size) error.value = '';
    } catch (cause) {
      if (backend === retiring) {
        failedCloses.add(id);
        error.value = t('无法关闭浏览器视图');
      }
      throw cause;
    } finally {
      if (closing.get(id) === task) closing.delete(id);
    }
  }

  function listSummaries(): BrowserSessionSummary[] {
    return Object.values(sessions.value)
      .map((s) => ({
        id: s.id,
        url: s.url,
        title: s.title,
        favicon: s.favicon || null,
        visible: s.visible,
        createdAt: s.createdAt,
      }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async function disposeAll(): Promise<void> {
    const ids = [...new Set([...Object.keys(sessions.value), ...failedCloses])];
    failedCloses.clear();
    unlisten?.();
    unlisten = undefined;
    sessions.value = {};
    instances.clear();
    mounting.clear();
    closing.clear();
    const retiring = backend;
    backend = undefined;
    if (retiring) await Promise.all(ids.map(id => retiring.close(id).catch(() => {})));
    error.value = '';
  }

  return {
    sessions,
    searchEngineId,
    historyEntries,
    shortcuts,
    error,
    setSearchEngine,
    addShortcut,
    removeShortcut,
    bind,
    unbind,
    prepareSession,
    mountWebview,
    navigate,
    setBounds,
    sampleEdge,
    reload,
    goBack,
    goForward,
    setZoom,
    printPage,
    findInPage,
    clearBrowsingData,
    closeSession,
    listSummaries,
    disposeAll,
  };
});

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useBrowserStore, import.meta.hot));
}
