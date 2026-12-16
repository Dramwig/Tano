// SPDX-License-Identifier: Apache-2.0
import { pluginRecord, type AssistantMediaAttachment } from '@tano.page/protocol';

export type CaptureComponentRegion =
  | 'sidebar'
  | 'toolbar'
  | 'editor'
  | 'statusbar'
  | 'assistant-panel'
  | 'document-header'
  | 'document-footer'
  | 'document-sidebar'
  | 'plugin-view'
  | 'dialog';

export type DocumentSectionLocator =
  | { by: 'selection' }
  | { by: 'heading'; text: string; includeSubsections?: boolean }
  | { by: 'block-range'; start: number; end: number }
  | { by: 'text-match'; query: string; contextBlocks?: number };

export type CaptureTarget =
  | { granularity: 'window'; windowLabel?: string }
  | { granularity: 'workspace' }
  | { granularity: 'tab'; tabId?: string; activateIfInactive?: boolean }
  | {
      granularity: 'component';
      region?: CaptureComponentRegion;
      pluginViewKey?: string;
      selector?: string;
    }
  | {
      granularity: 'document-section';
      locator: DocumentSectionLocator;
      preserveScroll?: boolean;
    };

export interface CaptureWorkbenchSnapshotArgs {
  target: CaptureTarget;
  padding?: number;
  maxDimension?: number;
  dryRun?: boolean;
}

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeWindowCaptureRequest {
  windowLabel?: string;
  rect?: CaptureRect;
  devicePixelRatio: number;
  maxDimension: number;
}

export interface NativeWindowCaptureResponse {
  mime: 'image/png' | 'image/jpeg';
  base64: string;
  width: number;
  height: number;
  windowLabel: string;
}

export type NativeWindowCaptureFn = (
  request: NativeWindowCaptureRequest,
) => Promise<NativeWindowCaptureResponse>;

export interface ResolvedCaptureTarget {
  granularity: CaptureTarget['granularity'];
  description: string;
  windowLabel?: string;
  rect?: CaptureRect;
  clipped?: boolean;
  blockRange?: { start: number; end: number; totalBlocks: number };
  restore?: () => void;
}

export interface CaptureWorkbenchSnapshotResult {
  metadata: {
    granularity: CaptureTarget['granularity'];
    description: string;
    windowLabel?: string;
    rect?: CaptureRect;
    clipped?: boolean;
    blockRange?: { start: number; end: number; totalBlocks: number };
    imageAttached: boolean;
    imageSize?: { width: number; height: number; bytes: number };
    note?: string;
  };
  attachment?: AssistantMediaAttachment;
}

const REGION_SELECTORS: Record<CaptureComponentRegion, string[]> = {
  sidebar: ['[data-workbench-region="sidebar"]', '.workbench-sidebar', 'aside.sidebar', 'nav.sidebar'],
  toolbar: ['[data-workbench-region="toolbar"]', '.editor-toolbar', '.workbench-toolbar'],
  editor: ['.ProseMirror', '[data-workbench-region="editor"]', '.editor-shell', '.editor-content'],
  statusbar: ['[data-workbench-region="statusbar"]', '.plugin-status-bar', '.workbench-status-bar', 'footer.status-bar'],
  'assistant-panel': ['[data-workbench-region="assistant"]', '.assistant-panel', '.sidebar-assistant'],
  'document-header': ['[data-plugin-slot="documentHeader"]', '.plugin-document-header'],
  'document-footer': ['[data-plugin-slot="documentFooter"]', '.plugin-document-footer'],
  'document-sidebar': ['[data-plugin-slot="documentSidebar"]', '.document-inspector', '.document-sidebar'],
  'plugin-view': ['[data-plugin-view]', '.plugin-view', '.plugin-surface'],
  dialog: ['dialog[open]', '[role="dialog"]'],
};

const BLOCK_SELECTOR =
  ':scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > ul, :scope > ol, :scope > pre, :scope > blockquote, :scope > table, :scope > hr, :scope > div';

const FORBIDDEN_SELECTOR_PATTERN = /[<>{}`]|javascript:/i;

function clampRectToViewport(rect: CaptureRect, padding: number): { rect: CaptureRect; clipped: boolean } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : rect.width;
  const vh = typeof window !== 'undefined' ? window.innerHeight : rect.height;
  const rawX = rect.x - padding;
  const rawY = rect.y - padding;
  const rawRight = rect.x + rect.width + padding;
  const rawBottom = rect.y + rect.height + padding;
  const x = Math.max(0, Math.round(rawX));
  const y = Math.max(0, Math.round(rawY));
  const right = vw > 0 ? Math.min(vw, Math.round(rawRight)) : Math.round(rawRight);
  const bottom = vh > 0 ? Math.min(vh, Math.round(rawBottom)) : Math.round(rawBottom);
  const width = Math.max(1, right - x);
  const height = Math.max(1, bottom - y);
  const clipped = rawX < 0 || rawY < 0 || (vw > 0 && rawRight > vw) || (vh > 0 && rawBottom > vh);
  return { rect: { x, y, width, height }, clipped };
}

function unionRects(elements: Element[]): CaptureRect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const el of elements) {
    const r = el.getBoundingClientRect();
    minX = Math.min(minX, r.left);
    minY = Math.min(minY, r.top);
    maxX = Math.max(maxX, r.right);
    maxY = Math.max(maxY, r.bottom);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return {
    x: Math.round(minX),
    y: Math.round(minY),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

function headingLevel(el: Element): number | null {
  const match = /^H([1-6])$/.exec(el.tagName);
  return match ? Number(match[1]) : null;
}

function escapeCssValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function queryFirst(selectors: readonly string[]): Element | null {
  for (const selector of selectors) {
    const found = document.querySelector(selector);
    if (found) return found;
  }
  return null;
}

export function parseCaptureTarget(raw: unknown): CaptureTarget {
  if (!pluginRecord(raw) || typeof raw.granularity !== 'string') {
    throw new Error('target 必须包含合法的 granularity');
  }
  const g = raw.granularity;
  if (g === 'window') {
    if (raw.windowLabel !== undefined && (typeof raw.windowLabel !== 'string' || !raw.windowLabel.trim())) {
      throw new Error('windowLabel 必须为非空字符串');
    }
    return {
      granularity: 'window',
      ...(typeof raw.windowLabel === 'string' ? { windowLabel: raw.windowLabel.trim() } : {}),
    };
  }
  if (g === 'workspace') {
    return { granularity: 'workspace' };
  }
  if (g === 'tab') {
    return {
      granularity: 'tab',
      ...(typeof raw.tabId === 'string' && raw.tabId.trim() ? { tabId: raw.tabId.trim() } : {}),
      ...(typeof raw.activateIfInactive === 'boolean' ? { activateIfInactive: raw.activateIfInactive } : {}),
    };
  }
  if (g === 'component') {
    const region = typeof raw.region === 'string' ? (raw.region as CaptureComponentRegion) : undefined;
    if (region && !Object.prototype.hasOwnProperty.call(REGION_SELECTORS, region)) {
      throw new Error(`不支持的组件区域：${region}`);
    }
    const selector = typeof raw.selector === 'string' ? raw.selector.trim() : undefined;
    if (selector && (selector.length > 200 || FORBIDDEN_SELECTOR_PATTERN.test(selector))) {
      throw new Error('组件选择器格式无效');
    }
    if (!region && !selector) {
      throw new Error('component 粒度须指定 region 或 selector');
    }
    return {
      granularity: 'component',
      ...(region ? { region } : {}),
      ...(typeof raw.pluginViewKey === 'string' && raw.pluginViewKey.trim()
        ? { pluginViewKey: raw.pluginViewKey.trim() }
        : {}),
      ...(selector ? { selector } : {}),
    };
  }
  if (g === 'document-section') {
    if (!pluginRecord(raw.locator) || typeof raw.locator.by !== 'string') {
      throw new Error('document-section 粒度须提供有效的 locator');
    }
    const loc = raw.locator;
    let locator: DocumentSectionLocator;
    if (loc.by === 'selection') {
      locator = { by: 'selection' };
    } else if (loc.by === 'heading') {
      if (typeof loc.text !== 'string' || !loc.text.trim()) {
        throw new Error('heading 定位须提供非空标题文本');
      }
      locator = {
        by: 'heading',
        text: loc.text.trim(),
        ...(typeof loc.includeSubsections === 'boolean' ? { includeSubsections: loc.includeSubsections } : {}),
      };
    } else if (loc.by === 'block-range') {
      if (
        typeof loc.start !== 'number' ||
        typeof loc.end !== 'number' ||
        !Number.isInteger(loc.start) ||
        !Number.isInteger(loc.end) ||
        loc.start < 0 ||
        loc.end < loc.start
      ) {
        throw new Error('block-range 定位须提供合法的非负整数范围 start <= end');
      }
      locator = { by: 'block-range', start: loc.start, end: loc.end };
    } else if (loc.by === 'text-match') {
      if (typeof loc.query !== 'string' || !loc.query.trim()) {
        throw new Error('text-match 定位须提供非空查询文本');
      }
      locator = {
        by: 'text-match',
        query: loc.query.trim(),
        ...(typeof loc.contextBlocks === 'number' && Number.isInteger(loc.contextBlocks)
          ? { contextBlocks: Math.max(0, Math.min(5, loc.contextBlocks)) }
          : {}),
      };
    } else {
      throw new Error(`不支持的文档段落定位方式：${loc.by}`);
    }
    return {
      granularity: 'document-section',
      locator,
      ...(typeof raw.preserveScroll === 'boolean' ? { preserveScroll: raw.preserveScroll } : {}),
    };
  }
  throw new Error(`不支持的截图粒度：${g}`);
}

export async function resolveCaptureTarget(
  target: CaptureTarget,
  padding: number,
  options: { safeMode?: boolean } = {},
): Promise<ResolvedCaptureTarget> {
  if (target.granularity === 'window') {
    return {
      granularity: 'window',
      description: target.windowLabel ? `窗口「${target.windowLabel}」` : '当前窗口',
      ...(target.windowLabel ? { windowLabel: target.windowLabel } : {}),
    };
  }

  if (typeof document === 'undefined') {
    throw new Error('当前无 DOM 环境，无法定位界面区域');
  }

  if (target.granularity === 'workspace') {
    const el = queryFirst(['[data-workbench-region="workspace"]', '.workbench-shell', '#app', 'body'])!;
    const { rect, clipped } = clampRectToViewport(unionRects([el]), 0);
    return { granularity: 'workspace', description: '整个工作区', rect, clipped };
  }

  if (target.granularity === 'tab') {
    let restore: (() => void) | undefined;
    if (target.tabId && target.tabId !== 'active') {
      const escaped = escapeCssValue(target.tabId);
      const tabButton = document.querySelector<HTMLElement>(
        `[data-tab-id="${escaped}"], [role="tab"][data-id="${escaped}"]`,
      );
      const isSelected = tabButton?.getAttribute('aria-selected') === 'true';
      if (tabButton && !isSelected) {
        if (!target.activateIfInactive) {
          throw new Error(`标签页「${target.tabId}」当前未激活；如需短暂切换截取请传入 activateIfInactive: true`);
        }
        const prevActive = document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
        tabButton.click();
        await new Promise(resolve => setTimeout(resolve, 40));
        restore = () => {
          prevActive?.click();
        };
      }
    }
    const tabPane = queryFirst([
      '[data-workbench-region="active-tab"]',
      '[role="tabpanel"]:not([hidden])',
      '.workspace-main',
      'main',
    ]);
    if (!tabPane) {
      restore?.();
      throw new Error('未找到当前激活的标签页视图区域');
    }
    const { rect, clipped } = clampRectToViewport(unionRects([tabPane]), padding);
    return {
      granularity: 'tab',
      description: target.tabId && target.tabId !== 'active' ? `标签页「${target.tabId}」` : '当前激活标签页',
      rect,
      clipped,
      restore,
    };
  }

  if (target.granularity === 'component') {
    if (target.region === 'plugin-view' && options.safeMode) {
      throw new Error('安全模式下禁止截取第三方插件视图');
    }
    let el: Element | null = null;
    if (target.region === 'plugin-view' && target.pluginViewKey) {
      el = document.querySelector(`[data-plugin-view="${escapeCssValue(target.pluginViewKey)}"]`);
    }
    if (!el && target.region) {
      el = queryFirst(REGION_SELECTORS[target.region]);
    }
    if (!el && target.selector) {
      try {
        el = document.querySelector(target.selector);
      } catch {
        throw new Error(`组件选择器语法无效：${target.selector}`);
      }
    }
    if (!el) {
      throw new Error(`未找到目标组件（${target.region ?? target.selector}）`);
    }
    const { rect, clipped } = clampRectToViewport(unionRects([el]), padding);
    return {
      granularity: 'component',
      description: target.pluginViewKey
        ? `插件视图 ${target.pluginViewKey}`
        : `组件 ${target.region ?? target.selector}`,
      rect,
      clipped,
    };
  }

  // granularity === 'document-section'
  const editor = queryFirst(['.ProseMirror', '[data-workbench-region="editor"]', '.editor-content']);
  if (!editor) {
    throw new Error('当前未打开富文本 Markdown 文档，无法定位文档段落');
  }
  const blocks = [...editor.querySelectorAll(BLOCK_SELECTOR)];
  if (!blocks.length) {
    throw new Error('当前文档暂无可渲染的段落块');
  }

  let start = 0;
  let end = 0;
  const loc = target.locator;
  if (loc.by === 'block-range') {
    if (loc.start >= blocks.length) {
      throw new Error(`起始块索引 ${loc.start} 超出当前文档块数（${blocks.length}）`);
    }
    start = loc.start;
    end = Math.min(loc.end, blocks.length - 1);
  } else if (loc.by === 'selection') {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    const anchor = sel?.anchorNode;
    const idx = anchor ? blocks.findIndex(b => b.contains(anchor)) : -1;
    if (idx < 0) {
      throw new Error('当前编辑器内没有有效选区');
    }
    const focusIdx = sel?.focusNode ? blocks.findIndex(b => b.contains(sel.focusNode!)) : idx;
    start = Math.min(idx, focusIdx >= 0 ? focusIdx : idx);
    end = Math.max(idx, focusIdx >= 0 ? focusIdx : idx);
  } else if (loc.by === 'heading') {
    const query = loc.text.toLowerCase();
    const idx = blocks.findIndex(b => headingLevel(b) !== null && (b.textContent ?? '').toLowerCase().includes(query));
    if (idx < 0) {
      throw new Error(`未在当前文档中找到包含「${loc.text}」的标题`);
    }
    const baseLevel = headingLevel(blocks[idx]!)!;
    start = idx;
    end = idx;
    for (let i = idx + 1; i < blocks.length; i++) {
      const lvl = headingLevel(blocks[i]!);
      if (lvl !== null && (loc.includeSubsections === false || lvl <= baseLevel)) break;
      end = i;
    }
  } else {
    const query = loc.query.toLowerCase();
    const idx = blocks.findIndex(b => (b.textContent ?? '').toLowerCase().includes(query));
    if (idx < 0) {
      throw new Error(`未在当前文档中找到包含「${loc.query}」的段落`);
    }
    const ctx = loc.contextBlocks ?? 0;
    start = Math.max(0, idx - ctx);
    end = Math.min(blocks.length - 1, idx + ctx);
  }

  const matched = blocks.slice(start, end + 1);
  const scrollHost =
    (editor.closest('.editor-scroll, .document-scroll, main') as HTMLElement | null) ??
    (editor as HTMLElement);
  const originalScrollTop = scrollHost.scrollTop;
  let restore: (() => void) | undefined;

  if (typeof matched[0]?.scrollIntoView === 'function') {
    const firstRect = matched[0].getBoundingClientRect();
    const vh = typeof window !== 'undefined' ? window.innerHeight : 0;
    if (vh > 0 && (firstRect.top < 0 || firstRect.top > vh)) {
      matched[0].scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
      await new Promise(resolve => setTimeout(resolve, 20));
      if (target.preserveScroll !== false) {
        restore = () => {
          scrollHost.scrollTop = originalScrollTop;
        };
      }
    }
  }

  const { rect, clipped } = clampRectToViewport(unionRects(matched), padding);
  return {
    granularity: 'document-section',
    description: `文档段落 [${start}..${end}]（共 ${blocks.length} 块）`,
    rect,
    clipped,
    blockRange: { start, end, totalBlocks: blocks.length },
    restore,
  };
}

/** Temporarily obscures password / secret fields in the DOM while taking a visual snapshot. */
export async function withSensitiveRedaction<T>(action: () => Promise<T>): Promise<T> {
  if (typeof document === 'undefined' || !document.body) {
    return action();
  }
  const masks: HTMLElement[] = [];
  const sensitive = document.querySelectorAll(
    'input[type="password"], .assistant-secret-input input, [data-sensitive="true"], [data-secret-value]',
  );
  for (const el of sensitive) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const mask = document.createElement('div');
    mask.setAttribute('data-tano-redaction-mask', 'true');
    mask.style.cssText = `position:fixed;left:${Math.round(r.left)}px;top:${Math.round(r.top)}px;width:${Math.round(r.width)}px;height:${Math.round(r.height)}px;background:#1f2328;z-index:2147483647;border-radius:3px;pointer-events:none;`;
    document.body.append(mask);
    masks.push(mask);
  }
  try {
    return await action();
  } finally {
    for (const mask of masks) mask.remove();
  }
}

export async function captureWorkbenchSnapshot(
  args: CaptureWorkbenchSnapshotArgs,
  options: {
    safeMode?: boolean;
    allowVisualCapture?: boolean;
    supportsImageAttachments?: boolean;
    captureNativeWindow?: NativeWindowCaptureFn;
  },
): Promise<CaptureWorkbenchSnapshotResult> {
  if (options.allowVisualCapture === false) {
    throw new Error('当前设置已关闭「允许助手截取工作台画面」，请先在设置中开启');
  }
  const padding = Math.max(0, Math.min(48, Math.round(args.padding ?? 8)));
  const maxDimension = Math.max(320, Math.min(1600, Math.round(args.maxDimension ?? 1280)));
  const resolved = await resolveCaptureTarget(args.target, padding, { safeMode: Boolean(options.safeMode) });

  try {
    const baseMeta = {
      granularity: resolved.granularity,
      description: resolved.description,
      ...(resolved.windowLabel ? { windowLabel: resolved.windowLabel } : {}),
      ...(resolved.rect ? { rect: resolved.rect } : {}),
      ...(resolved.clipped !== undefined ? { clipped: resolved.clipped } : {}),
      ...(resolved.blockRange ? { blockRange: resolved.blockRange } : {}),
    };

    if (args.dryRun) {
      return {
        metadata: {
          ...baseMeta,
          imageAttached: false,
          note: 'dryRun 模式仅返回定位范围与几何信息，未执行像素截图。',
        },
      };
    }

    if (options.supportsImageAttachments === false) {
      return {
        metadata: {
          ...baseMeta,
          imageAttached: false,
          note: '当前模型连接不支持图像输入，已降级返回目标定位与几何信息；可结合 ui_visual_state 检查样式与布局。',
        },
      };
    }

    if (!options.captureNativeWindow) {
      return {
        metadata: {
          ...baseMeta,
          imageAttached: false,
          note: '当前宿主环境未提供原生 WebView 截图通道（仅桌面端可用），已返回目标定位与几何信息。',
        },
      };
    }

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const captured = await withSensitiveRedaction(() =>
      options.captureNativeWindow!({
        ...(resolved.windowLabel ? { windowLabel: resolved.windowLabel } : {}),
        ...(resolved.rect ? { rect: resolved.rect } : {}),
        devicePixelRatio: dpr,
        maxDimension,
      }),
    );

    const bytes = Math.floor((captured.base64.length * 3) / 4);
    return {
      metadata: {
        ...baseMeta,
        windowLabel: captured.windowLabel,
        imageAttached: true,
        imageSize: { width: captured.width, height: captured.height, bytes },
      },
      attachment: {
        name: `tano-${resolved.granularity}.${captured.mime === 'image/jpeg' ? 'jpg' : 'png'}`,
        mime: captured.mime,
        data: captured.base64,
      },
    };
  } finally {
    resolved.restore?.();
  }
}

/**
 * Crops a full-window PNG base64 buffer to an optional CSS-pixel rect, scales down
 * to `maxDimension`, and encodes as PNG (falling back to JPEG if > 350 KiB).
 */
export async function cropAndCompressPngBase64(
  pngBase64: string,
  options: { rect?: CaptureRect; devicePixelRatio: number; maxDimension: number },
): Promise<{ mime: 'image/png' | 'image/jpeg'; base64: string; width: number; height: number }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return { mime: 'image/png', base64: pngBase64, width: 0, height: 0 };
  }
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('无法解码窗口截图 PNG'));
    el.src = `data:image/png;base64,${pngBase64}`;
  });
  const dpr = Math.max(0.5, options.devicePixelRatio || 1);
  const srcX = options.rect ? Math.max(0, Math.min(img.naturalWidth - 1, Math.round(options.rect.x * dpr))) : 0;
  const srcY = options.rect ? Math.max(0, Math.min(img.naturalHeight - 1, Math.round(options.rect.y * dpr))) : 0;
  const srcW = options.rect
    ? Math.max(1, Math.min(img.naturalWidth - srcX, Math.round(options.rect.width * dpr)))
    : img.naturalWidth;
  const srcH = options.rect
    ? Math.max(1, Math.min(img.naturalHeight - srcY, Math.round(options.rect.height * dpr)))
    : img.naturalHeight;

  const scale = Math.min(1, options.maxDimension / Math.max(srcW, srcH, 1));
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { mime: 'image/png', base64: pngBase64, width: img.naturalWidth, height: img.naturalHeight };
  ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outW, outH);

  let dataUrl = canvas.toDataURL('image/png');
  let mime: 'image/png' | 'image/jpeg' = 'image/png';
  let base64 = dataUrl.slice('data:image/png;base64,'.length);
  if ((base64.length * 3) / 4 > 350 * 1024) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    mime = 'image/jpeg';
    base64 = dataUrl.slice('data:image/jpeg;base64,'.length);
  }
  return { mime, base64, width: outW, height: outH };
}
