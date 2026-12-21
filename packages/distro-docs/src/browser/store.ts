// SPDX-License-Identifier: Apache-2.0
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { UnlistenFn } from '@tano.page/workbench/platform/native-bridge';
import {
  browserTabId,
  DEFAULT_BROWSER_URL,
  extractBrowserHostTitle,
  normalizeBrowserUrl,
  type BrowserBackend,
  type BrowserBounds,
  type BrowserSessionState,
  type BrowserSessionSummary,
  type BrowserStateEvent,
} from './types';

export const useBrowserStore = defineStore('browser', () => {
  const sessions = ref<Record<string, BrowserSessionState>>({});
  const error = ref('');
  let backend: BrowserBackend | undefined;
  let unlisten: UnlistenFn | undefined;
  const instances = new Map<string, string>();
  const failedCloses = new Set<string>();
  const closing = new Map<string, Promise<void>>();
  const mounting = new Map<string, Promise<BrowserSessionState>>();

  function handleStateEvent(event: BrowserStateEvent) {
    const session = sessions.value[event.id];
    if (!session || !event.instanceId || instances.get(event.id) !== event.instanceId) return;
    if (event.url) session.url = event.url;
    if (event.title) session.title = event.title;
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
      if (options.url) {
        const normalized = normalizeBrowserUrl(options.url);
        if (normalized.ok) existing.url = normalized.url;
      }
      return existing;
    }
    const normalized = normalizeBrowserUrl(options.url ?? DEFAULT_BROWSER_URL);
    const url = normalized.ok ? normalized.url : DEFAULT_BROWSER_URL;
    const next: BrowserSessionState = {
      id,
      tabId: browserTabId(id),
      url,
      title: options.title?.trim() || extractBrowserHostTitle(url),
      mounted: false,
      visible: false,
      createdAt: Date.now(),
      error: normalized.ok ? '' : normalized.error,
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
      session.title = summary.title || session.title;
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

  async function navigate(id: string, rawUrl: string): Promise<BrowserSessionState> {
    const session = sessions.value[id] ?? prepareSession({ id });
    const normalized = normalizeBrowserUrl(rawUrl);
    if (!normalized.ok) {
      session.error = normalized.error;
      throw new Error(normalized.error);
    }
    session.error = '';
    session.url = normalized.url;
    session.title = extractBrowserHostTitle(normalized.url);
    if (session.mounted) {
      const activeBackend = requireBackend();
      const summary = await activeBackend.navigate(id, normalized.url);
      session.url = summary.url;
      if (summary.title) session.title = summary.title;
    }
    return session;
  }

  async function setBounds(id: string, bounds: BrowserBounds, visible: boolean): Promise<void> {
    const session = sessions.value[id];
    if (!session || !session.mounted || !backend) return;
    session.visible = visible;
    await backend.setBounds(id, bounds, visible);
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
    error,
    bind,
    unbind,
    prepareSession,
    mountWebview,
    navigate,
    setBounds,
    reload,
    goBack,
    goForward,
    closeSession,
    listSummaries,
    disposeAll,
  };
});
