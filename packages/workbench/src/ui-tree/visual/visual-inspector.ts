// SPDX-License-Identifier: Apache-2.0

export const WORKBENCH_VISUAL_COLOR_TOKENS = [
  'paper',
  'surface',
  'sidebar',
  'accent',
  'text',
  'text-secondary',
  'muted',
  'line',
  'green',
] as const;

export type WorkbenchVisualColorToken = (typeof WORKBENCH_VISUAL_COLOR_TOKENS)[number];

export interface WorkbenchVisualContrastCheck {
  pair: string;
  foreground: string;
  background: string;
  ratio: number;
  passesAA: boolean;
}

export interface WorkbenchWindowDescriptor {
  label: string;
  title: string;
  focused: boolean;
  width: number;
  height: number;
}

export interface WorkbenchVisualStateSnapshot {
  available: boolean;
  themeMode: 'light' | 'dark' | 'unknown';
  safeMode: boolean;
  scopedCssBytes: number;
  viewport: { width: number; height: number; devicePixelRatio: number };
  tokens: Record<string, string>;
  contrastChecks: WorkbenchVisualContrastCheck[];
  sidebar?: {
    visible: boolean;
    rect: { x: number; y: number; width: number; height: number };
    hiddenItems: string[];
    order: string[];
  };
  editor?: {
    mounted: boolean;
    rect: { x: number; y: number; width: number; height: number };
    maxWidth: string;
    fontSize: string;
    lineHeight: string;
    scrollTop: number;
    scrollHeight: number;
    blockCount: number;
  };
  pluginViews?: {
    selector: string;
    pluginId?: string;
    viewId?: string;
    rect: { x: number; y: number; width: number; height: number };
  }[];
  windows?: WorkbenchWindowDescriptor[];
}

export interface UiNodeVisualStateSnapshot {
  available: boolean;
  mounted: boolean;
  nodeId: string;
  kind: string;
  visible: boolean;
  rect: { x: number; y: number; width: number; height: number };
  overflowX?: boolean;
  overflowY?: boolean;
  scrollTop?: number;
  scrollHeight?: number;
  styles?: {
    fontSize: string;
    lineHeight: string;
    maxWidth: string;
    color: string;
    backgroundColor: string;
  };
  blockCount?: number;
  hiddenItems?: string[];
  order?: string[];
}

function parseRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(trimmed);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return [
        parseInt(raw[0]! + raw[0]!, 16),
        parseInt(raw[1]! + raw[1]!, 16),
        parseInt(raw[2]! + raw[2]!, 16),
      ];
    }
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
    ];
  }
  const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/.exec(trimmed);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return null;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function computeContrastRatio(fg: string, bg: string): number | null {
  const rgb1 = parseRgb(fg);
  const rgb2 = parseRgb(bg);
  if (!rgb1 || !rgb2) return null;
  const l1 = relativeLuminance(rgb1);
  const l2 = relativeLuminance(rgb2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

function roundRect(el: Element | null) {
  if (!el) return { x: 0, y: 0, width: 0, height: 0 };
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

export async function inspectWorkbenchVisualState(options: {
  safeMode?: boolean;
  hiddenSidebarItems?: readonly string[];
  sidebarOrder?: readonly string[];
  scopedCss?: string;
  includeSidebar?: boolean;
  includeEditor?: boolean;
  includePluginViews?: boolean;
  includeWindows?: boolean;
  listWindows?: () => Promise<WorkbenchWindowDescriptor[]>;
} = {}): Promise<WorkbenchVisualStateSnapshot> {
  const safeMode = Boolean(options.safeMode);
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return {
      available: false,
      themeMode: 'unknown',
      safeMode,
      scopedCssBytes: options.scopedCss ? new TextEncoder().encode(options.scopedCss).length : 0,
      viewport: { width: 0, height: 0, devicePixelRatio: 1 },
      tokens: {},
      contrastChecks: [],
    };
  }

  const root = document.documentElement;
  const computed = window.getComputedStyle(root);
  const rawTheme = root.dataset.theme;
  const themeMode: 'light' | 'dark' | 'unknown' =
    rawTheme === 'dark' ? 'dark' : rawTheme === 'light' ? 'light' : 'unknown';

  const tokens: Record<string, string> = {};
  for (const token of WORKBENCH_VISUAL_COLOR_TOKENS) {
    const val = computed.getPropertyValue(`--${token}`).trim();
    if (val) tokens[token] = val;
  }

  const contrastPairs: [string, string, string][] = [
    ['text / paper', 'text', 'paper'],
    ['text-secondary / surface', 'text-secondary', 'surface'],
    ['text / sidebar', 'text', 'sidebar'],
  ];
  const contrastChecks: WorkbenchVisualContrastCheck[] = [];
  for (const [pair, fgKey, bgKey] of contrastPairs) {
    const fg = tokens[fgKey];
    const bg = tokens[bgKey];
    if (!fg || !bg) continue;
    const ratio = computeContrastRatio(fg, bg);
    if (ratio !== null) {
      contrastChecks.push({ pair, foreground: fg, background: bg, ratio, passesAA: ratio >= 4.5 });
    }
  }

  const snapshot: WorkbenchVisualStateSnapshot = {
    available: true,
    themeMode,
    safeMode,
    scopedCssBytes: options.scopedCss ? new TextEncoder().encode(options.scopedCss).length : 0,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio || 1,
    },
    tokens,
    contrastChecks,
  };

  if (options.includeSidebar !== false) {
    const sidebarEl =
      document.querySelector('[data-workbench-region="sidebar"]') ??
      document.querySelector('.workbench-sidebar, aside.sidebar, nav.sidebar');
    const rect = roundRect(sidebarEl);
    snapshot.sidebar = {
      visible: Boolean(sidebarEl && rect.width > 0 && rect.height > 0),
      rect,
      hiddenItems: [...(options.hiddenSidebarItems ?? [])],
      order: [...(options.sidebarOrder ?? [])],
    };
  }

  if (options.includeEditor !== false) {
    const editorEl =
      document.querySelector('.ProseMirror') ??
      document.querySelector('[data-workbench-region="editor"]') ??
      document.querySelector('.editor-content, .editor-shell');
    const scrollHost =
      (editorEl?.closest('.editor-scroll, .document-scroll, main') as HTMLElement | null) ??
      (editorEl as HTMLElement | null);
    const style = editorEl ? window.getComputedStyle(editorEl) : null;
    const blocks = editorEl
      ? editorEl.querySelectorAll(':scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > ul, :scope > ol, :scope > pre, :scope > blockquote, :scope > table, :scope > div').length
      : 0;
    snapshot.editor = {
      mounted: Boolean(editorEl),
      rect: roundRect(editorEl),
      maxWidth: style?.maxWidth ?? computed.getPropertyValue('--page-width').trim() ?? '',
      fontSize: style?.fontSize ?? '',
      lineHeight: style?.lineHeight ?? '',
      scrollTop: Math.round(scrollHost?.scrollTop ?? 0),
      scrollHeight: Math.round(scrollHost?.scrollHeight ?? 0),
      blockCount: blocks,
    };
  }

  if (options.includePluginViews !== false) {
    const nodes = document.querySelectorAll(
      '[data-plugin-view], .plugin-view, .plugin-surface, iframe[title="插件界面隔离容器"]',
    );
    snapshot.pluginViews = [...nodes].slice(0, 20).map((el, index) => {
      const htmlEl = el as HTMLElement;
      return {
        selector: htmlEl.dataset.pluginView
          ? `[data-plugin-view="${htmlEl.dataset.pluginView}"]`
          : `${el.tagName.toLowerCase()}#${index}`,
        ...(htmlEl.dataset.pluginId ? { pluginId: htmlEl.dataset.pluginId } : {}),
        ...(htmlEl.dataset.viewId ? { viewId: htmlEl.dataset.viewId } : {}),
        rect: roundRect(el),
      };
    });
  }

  if (options.includeWindows !== false && options.listWindows) {
    try {
      snapshot.windows = await options.listWindows();
    } catch {
      snapshot.windows = [];
    }
  }

  return snapshot;
}

export function inspectUiNodeVisualState(options: {
  node: { id: string; kind: string; label?: string };
  element?: HTMLElement | null;
  hiddenSidebarItems?: readonly string[];
  sidebarOrder?: readonly string[];
}): UiNodeVisualStateSnapshot {
  const { node } = options;
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return {
      available: false,
      mounted: false,
      nodeId: node.id,
      kind: node.kind,
      visible: false,
      rect: { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  let el: Element | null =
    options.element && options.element.isConnected ? options.element : null;

  if (!el) {
    if (node.kind === 'sidebar' || node.id === 'sidebar') {
      el =
        document.querySelector('[data-workbench-region="sidebar"]') ??
        document.querySelector('.workbench-sidebar, aside.sidebar, nav.sidebar');
    } else if (node.kind === 'document_tab' || node.id.startsWith('tab:doc:')) {
      el =
        document.querySelector('.ProseMirror') ??
        document.querySelector('[data-workbench-region="editor"]') ??
        document.querySelector('.editor-content, .editor-shell');
    } else if (node.kind === 'modal') {
      el = document.querySelector('dialog[open], [role="dialog"]');
    } else if (node.kind === 'plugin_tab') {
      const key = node.id.replace(/^tab:/, '');
      el =
        document.querySelector(`[data-plugin-view="${key}"]`) ??
        document.querySelector('[data-plugin-view], .plugin-view, .plugin-surface');
    }
  }

  if (!el) {
    return {
      available: true,
      mounted: false,
      nodeId: node.id,
      kind: node.kind,
      visible: false,
      rect: { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  const rect = roundRect(el);
  const style = window.getComputedStyle(el);
  const htmlEl = el as HTMLElement;
  const scrollHost =
    node.kind === 'document_tab' || node.id.startsWith('tab:doc:')
      ? ((el.closest('.editor-scroll, .document-scroll, main') as HTMLElement | null) ?? htmlEl)
      : htmlEl;

  const result: UiNodeVisualStateSnapshot = {
    available: true,
    mounted: true,
    nodeId: node.id,
    kind: node.kind,
    visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0,
    rect,
    overflowX: htmlEl.scrollWidth > htmlEl.clientWidth + 1,
    overflowY: htmlEl.scrollHeight > htmlEl.clientHeight + 1,
    scrollTop: Math.round(scrollHost.scrollTop ?? 0),
    scrollHeight: Math.round(scrollHost.scrollHeight ?? 0),
    styles: {
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      maxWidth: style.maxWidth,
      color: style.color,
      backgroundColor: style.backgroundColor,
    },
  };

  if (node.kind === 'document_tab' || node.id.startsWith('tab:doc:')) {
    result.blockCount = el.querySelectorAll(
      ':scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > ul, :scope > ol, :scope > pre, :scope > blockquote, :scope > table, :scope > div',
    ).length;
  }
  if (node.kind === 'sidebar' || node.id === 'sidebar') {
    result.hiddenItems = [...(options.hiddenSidebarItems ?? [])];
    result.order = [...(options.sidebarOrder ?? [])];
  }

  return result;
}
