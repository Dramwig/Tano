// SPDX-License-Identifier: Apache-2.0
import type { InvokeArgs, UnlistenFn } from '@tano.page/workbench/platform/native-bridge';

export const BROWSER_SCHEME = 'browser';
export const BROWSER_TAB_PREFIX = `${BROWSER_SCHEME}:`;
export const BROWSER_VIEW_ID = 'view:browser';
export const BROWSER_STATE_EVENT = 'tano:browser-state';
export const DEFAULT_BROWSER_URL = 'https://tano.page';

export function browserTabId(sessionId: string): string {
  return `${BROWSER_TAB_PREFIX}${sessionId}`;
}

export function isBrowserTab(tabId: string): boolean {
  return tabId.startsWith(BROWSER_TAB_PREFIX) && tabId.length > BROWSER_TAB_PREFIX.length;
}

export function parseBrowserSessionId(tabId: string): string | undefined {
  if (!isBrowserTab(tabId)) return undefined;
  return tabId.slice(BROWSER_TAB_PREFIX.length);
}

export function normalizeBrowserUrl(
  raw: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, url: 'about:blank' };
  }
  if (trimmed.toLowerCase() === 'about:blank') {
    return { ok: true, url: 'about:blank' };
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        ok: false,
        error: `不支持的协议：${parsed.protocol}（仅允许 http / https / about:blank）`,
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: `无效的网页地址：${trimmed}` };
  }
}

export function extractBrowserHostTitle(url: string): string {
  if (!url || url === 'about:blank') return '新网页';
  try {
    const parsed = new URL(url);
    return parsed.hostname || url;
  } catch {
    return url;
  }
}

export interface BrowserBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BrowserSessionSummary {
  readonly instanceId?: string;
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly visible: boolean;
  readonly createdAt: number;
}

export interface BrowserStateEvent {
  readonly instanceId: string;
  readonly id: string;
  readonly url: string;
  readonly title: string;
}

export interface BrowserSessionState {
  id: string;
  tabId: string;
  url: string;
  title: string;
  mounted: boolean;
  visible: boolean;
  createdAt: number;
  error: string;
}

export type BrowserNativeInvoke = <T>(command: string, args?: InvokeArgs) => Promise<T>;

export interface BrowserBackend {
  open(options: {
    id: string;
    url: string;
    x: number;
    y: number;
    width: number;
    height: number;
    visible: boolean;
  }): Promise<BrowserSessionSummary>;
  navigate(id: string, url: string): Promise<BrowserSessionSummary>;
  setBounds(id: string, bounds: BrowserBounds, visible: boolean): Promise<void>;
  reload(id: string): Promise<void>;
  history(id: string, direction: 'back' | 'forward'): Promise<void>;
  close(id: string): Promise<void>;
  list(): Promise<BrowserSessionSummary[]>;
  subscribe(listener: (event: BrowserStateEvent) => void): Promise<UnlistenFn>;
}
