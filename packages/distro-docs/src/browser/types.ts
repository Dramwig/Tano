// SPDX-License-Identifier: Apache-2.0
import type { InvokeArgs, UnlistenFn } from '@tano.page/workbench/platform/native-bridge';

export const BROWSER_SCHEME = 'browser';
export const BROWSER_TAB_PREFIX = `${BROWSER_SCHEME}:`;
export const BROWSER_VIEW_ID = 'view:browser';
export const BROWSER_STATE_EVENT = 'tano:browser-state';
export const BROWSER_BLANK_URL = 'about:blank';
export const DEFAULT_BROWSER_URL = BROWSER_BLANK_URL;
export const BROWSER_SEARCH_ENGINE_STORAGE_KEY = 'tano.preference.browserSearchEngine';
export const BROWSER_HISTORY_STORAGE_KEY = 'tano.preference.browserHistory';
export const BROWSER_SHORTCUTS_STORAGE_KEY = 'tano.preference.browserShortcuts';

export interface BrowserShortcut {
  readonly id: string;
  readonly title: string;
  readonly url: string;
}

export const DEFAULT_BROWSER_SHORTCUTS: readonly BrowserShortcut[] = [
  { id: 'github', title: 'GitHub', url: 'https://github.com/' },
  { id: 'google', title: 'Google', url: 'https://www.google.com/' },
  { id: 'bing', title: 'Bing', url: 'https://www.bing.com/' },
  { id: 'wikipedia', title: 'Wikipedia', url: 'https://www.wikipedia.org/' },
  { id: 'youtube', title: 'YouTube', url: 'https://www.youtube.com/' },
  { id: 'bilibili', title: 'Bilibili', url: 'https://www.bilibili.com/' },
  { id: 'tano', title: 'Tano', url: 'https://tano.page/' },
];
export const BROWSER_ZOOM_LEVELS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3,
] as const;

export function stepBrowserZoom(current: number, direction: 'in' | 'out'): number {
  if (direction === 'in') {
    for (const level of BROWSER_ZOOM_LEVELS) {
      if (level > current + 0.001) return level;
    }
    return BROWSER_ZOOM_LEVELS[BROWSER_ZOOM_LEVELS.length - 1];
  }
  for (let i = BROWSER_ZOOM_LEVELS.length - 1; i >= 0; i--) {
    if (BROWSER_ZOOM_LEVELS[i] < current - 0.001) return BROWSER_ZOOM_LEVELS[i];
  }
  return BROWSER_ZOOM_LEVELS[0];
}

export type BrowserSearchEngineId = 'bing' | 'google' | 'baidu' | 'duckduckgo';

export interface BrowserSearchEngine {
  readonly id: BrowserSearchEngineId;
  readonly label: string;
  readonly searchUrl: (query: string) => string;
}

export const BROWSER_SEARCH_ENGINES: readonly BrowserSearchEngine[] = [
  {
    id: 'bing',
    label: 'Bing',
    searchUrl: (query) => `https://www.bing.com/search?q=${encodeURIComponent(query)}`,
  },
  {
    id: 'google',
    label: 'Google',
    searchUrl: (query) => `https://www.google.com/search?q=${encodeURIComponent(query)}`,
  },
  {
    id: 'baidu',
    label: '百度',
    searchUrl: (query) => `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
  },
  {
    id: 'duckduckgo',
    label: 'DuckDuckGo',
    searchUrl: (query) => `https://duckduckgo.com/?q=${encodeURIComponent(query)}`,
  },
];

export const DEFAULT_BROWSER_SEARCH_ENGINE_ID: BrowserSearchEngineId = 'bing';

const BLOCKED_SCHEMES = new Set([
  'about',
  'blob',
  'chrome',
  'data',
  'edge',
  'file',
  'ftp',
  'javascript',
  'mailto',
  'tauri',
  'tel',
  'vbscript',
]);

export function isBrowserSearchEngineId(value: unknown): value is BrowserSearchEngineId {
  return (
    typeof value === 'string' &&
    BROWSER_SEARCH_ENGINES.some((engine) => engine.id === value)
  );
}

export function getBrowserSearchEngine(
  id: BrowserSearchEngineId = DEFAULT_BROWSER_SEARCH_ENGINE_ID,
): BrowserSearchEngine {
  return (
    BROWSER_SEARCH_ENGINES.find((engine) => engine.id === id) ?? BROWSER_SEARCH_ENGINES[0]
  );
}

export function buildBrowserSearchUrl(
  query: string,
  engineId: BrowserSearchEngineId = DEFAULT_BROWSER_SEARCH_ENGINE_ID,
): string {
  return getBrowserSearchEngine(engineId).searchUrl(query);
}

export function isBrowserBlankUrl(url?: string | null): boolean {
  const trimmed = url?.trim().toLowerCase() ?? '';
  return !trimmed || trimmed === BROWSER_BLANK_URL;
}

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

export type BrowserInputResolution =
  | { readonly ok: true; readonly kind: 'blank'; readonly url: typeof BROWSER_BLANK_URL }
  | { readonly ok: true; readonly kind: 'url'; readonly url: string }
  | { readonly ok: true; readonly kind: 'search'; readonly url: string; readonly query: string }
  | { readonly ok: false; readonly error: string };

function isValidIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function isValidDomain(host: string): boolean {
  if (!host || host.length > 253 || host.startsWith('.') || host.endsWith('.')) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1];
  if (!/^(?:[a-zA-Z]{2,24}|xn--[a-zA-Z0-9-]{2,})$/.test(tld)) return false;
  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      !label.startsWith('-') &&
      !label.endsWith('-') &&
      /^[a-zA-Z0-9-\u00a1-\uffff]+$/.test(label),
  );
}

function isLocalDomain(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  );
}

function inferDefaultSchemeForAuthority(authority: string): 'http' | 'https' | null {
  if (!authority) return null;

  const ipv6Match = /^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/.exec(authority);
  if (ipv6Match) {
    const port = ipv6Match[2] ? Number(ipv6Match[2]) : undefined;
    if (port !== undefined && (port < 1 || port > 65535)) return null;
    return 'http';
  }

  let host = authority;
  let hasPort = false;
  if (authority.includes(':')) {
    const portMatch = /^([^:]+):(\d{1,5})$/.exec(authority);
    if (!portMatch) return null;
    const port = Number(portMatch[2]);
    if (port < 1 || port > 65535) return null;
    host = portMatch[1];
    hasPort = true;
  }

  if (host.toLowerCase() === 'localhost' || isValidIpv4(host)) {
    return 'http';
  }

  if (isValidDomain(host)) {
    return isLocalDomain(host) ? 'http' : 'https';
  }

  if (
    hasPort &&
    /[a-zA-Z]/.test(host) &&
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(host)
  ) {
    return 'http';
  }

  return null;
}

export function resolveBrowserInput(
  raw: string,
  searchEngineId: BrowserSearchEngineId = DEFAULT_BROWSER_SEARCH_ENGINE_ID,
): BrowserInputResolution {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === BROWSER_BLANK_URL) {
    return { ok: true, kind: 'blank', url: BROWSER_BLANK_URL };
  }

  const explicitSchemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (explicitSchemeMatch) {
    const scheme = explicitSchemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return {
        ok: false,
        error: `不支持的协议：${scheme}:（仅允许 http / https / about:blank）`,
      };
    }
    try {
      const parsed = new URL(trimmed);
      return { ok: true, kind: 'url', url: parsed.toString() };
    } catch {
      return { ok: false, error: `无效的网页地址：${trimmed}` };
    }
  }

  const colonSchemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (colonSchemeMatch) {
    const scheme = colonSchemeMatch[1].toLowerCase();
    if (BLOCKED_SCHEMES.has(scheme)) {
      return {
        ok: false,
        error: `不支持的协议：${scheme}:（仅允许 http / https / about:blank）`,
      };
    }
    if ((scheme === 'http' || scheme === 'https') && !/\s/.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        return { ok: true, kind: 'url', url: parsed.toString() };
      } catch {
        return { ok: false, error: `无效的网页地址：${trimmed}` };
      }
    }
  }

  if (!/\s/.test(trimmed)) {
    const authorityEnd = trimmed.search(/[/?#]/);
    const authority = authorityEnd === -1 ? trimmed : trimmed.slice(0, authorityEnd);
    const inferredScheme = inferDefaultSchemeForAuthority(authority);
    if (inferredScheme) {
      try {
        const parsed = new URL(`${inferredScheme}://${trimmed}`);
        return { ok: true, kind: 'url', url: parsed.toString() };
      } catch {
        // Fall through to search when authority looked plausible but full string is not a valid URL.
      }
    }
  }

  return {
    ok: true,
    kind: 'search',
    query: trimmed,
    url: buildBrowserSearchUrl(trimmed, searchEngineId),
  };
}

export function normalizeBrowserUrl(
  raw: string,
  searchEngineId: BrowserSearchEngineId = DEFAULT_BROWSER_SEARCH_ENGINE_ID,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const resolved = resolveBrowserInput(raw, searchEngineId);
  if (!resolved.ok) return resolved;
  return { ok: true, url: resolved.url };
}

export function extractBrowserHostTitle(url: string): string {
  if (isBrowserBlankUrl(url)) return '新网页';
  try {
    const parsed = new URL(url);
    return parsed.hostname || url;
  } catch {
    return url;
  }
}

export function sanitizeBrowserFavicon(raw?: string | null): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:image/') || lower.startsWith('https://')) {
    return trimmed;
  }
  return '';
}

export function extractBrowserFaviconFallback(url?: string | null): string {
  if (isBrowserBlankUrl(url)) return '';
  try {
    const parsed = new URL(url!.trim());
    if (parsed.protocol === 'https:' && parsed.origin && parsed.origin !== 'null') {
      return `${parsed.origin}/favicon.ico`;
    }
    return '';
  } catch {
    return '';
  }
}

export function resolveBrowserTabFavicon(
  session?: Pick<BrowserSessionState, 'url' | 'favicon'>,
): string | undefined {
  if (!session || isBrowserBlankUrl(session.url)) return undefined;
  const direct = sanitizeBrowserFavicon(session.favicon);
  if (direct) return direct;
  return extractBrowserFaviconFallback(session.url) || undefined;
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
  readonly favicon?: string | null;
  readonly visible: boolean;
  readonly createdAt: number;
}

export interface BrowserStateEvent {
  readonly instanceId: string;
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly favicon?: string | null;
}

export interface BrowserHistoryEntry {
  readonly url: string;
  readonly title: string;
  readonly visitedAt: number;
}

export interface BrowserSessionState {
  id: string;
  tabId: string;
  url: string;
  title: string;
  favicon: string;
  zoom: number;
  mounted: boolean;
  visible: boolean;
  createdAt: number;
  error: string;
}

export type BrowserNativeInvoke = <T>(command: string, args?: InvokeArgs) => Promise<T>;

export type EdgeColor = readonly [number, number, number];
export type EdgeSamples = readonly (EdgeColor | null)[];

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
  sampleEdge?(id: string, instanceId: string): Promise<EdgeSamples | null>;
  reload(id: string): Promise<void>;
  history(id: string, direction: 'back' | 'forward'): Promise<void>;
  setZoom?(id: string, zoom: number): Promise<number>;
  print?(id: string): Promise<void>;
  find?(id: string, query: string, backwards?: boolean): Promise<void>;
  clearData?(id?: string): Promise<void>;
  close(id: string): Promise<void>;
  list(): Promise<BrowserSessionSummary[]>;
  subscribe(listener: (event: BrowserStateEvent) => void): Promise<UnlistenFn>;
}
