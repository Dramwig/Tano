// SPDX-License-Identifier: Apache-2.0
/**
 * DevTools-style element highlighting for the AUTP inspector: maps semantic
 * UI tree nodes back to the main window's DOM and paints a box-model overlay
 * (content / padding / border / margin) plus a name tooltip, the way Chrome
 * DevTools does when hovering an element in the Elements panel.
 *
 * The mapping is intentionally heuristic and read-only: it looks up the
 * stable data attributes / classes the shell already renders
 * (`[data-pane-id]`, `.desktop-tab[data-id]`, `aside.sidebar`, …) and never
 * touches the semantic tree host itself.
 */
import type { UiTreeNode } from '@tano.page/protocol/ui-tree';

/** Same normalisation `host-provider.ts` applies when deriving node IDs. */
function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._:/-]/g, '_');
}

function visible(element: Element | null | undefined): element is Element {
  if (!element || !element.isConnected) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function firstVisible(elements: Iterable<Element>): Element | undefined {
  for (const element of elements) if (visible(element)) return element;
  return undefined;
}

const HEADING_RE = /^(tab:.+):h(\d+)$/;

function paneElement(doc: Document, paneNodeId: string): Element | undefined {
  const target = paneNodeId.slice('pane:'.length);
  return firstVisible(
    [...doc.querySelectorAll('[data-pane-id]')].filter(
      el => safeId(el.getAttribute('data-pane-id') ?? '') === target,
    ),
  );
}

function tabElement(doc: Document, tabNodeId: string, paneNodeId?: string): Element | undefined {
  const target = tabNodeId.slice('tab:'.length);
  const candidates = [...doc.querySelectorAll('.desktop-tab[data-id]')].filter(
    el => safeId(el.getAttribute('data-id') ?? '') === target,
  );
  if (paneNodeId) {
    const paneRaw = paneNodeId.slice('pane:'.length);
    const inPane = candidates.filter(el => {
      const strip = el.closest('[data-tab-pane-id]');
      return strip && safeId(strip.getAttribute('data-tab-pane-id') ?? '') === paneRaw;
    });
    const hit = firstVisible(inPane);
    if (hit) return hit;
  }
  return firstVisible(candidates);
}

function dialogElements(doc: Document): Element[] {
  return [...doc.querySelectorAll('[data-surface-role="dialog"], .settings-dialog, dialog[open]')]
    .filter(visible);
}

export type DirectElementResolver = (nodeId: string) => Element | null;

function directElementForNode(
  doc: Document,
  nodeId: string,
  resolveDirectElement?: DirectElementResolver,
): Element | undefined {
  const direct = resolveDirectElement?.(nodeId);
  if (direct && direct.ownerDocument === doc && visible(direct)) {
    return direct;
  }
  try {
    const attrHit = doc.querySelector(`[data-autp-node="${CSS.escape(nodeId)}"]`);
    if (visible(attrHit)) return attrHit;
  } catch {
    // ignore invalid CSS.escape edge cases
  }
  return undefined;
}

/**
 * Resolves the DOM elements for the last node of `path` (root → node).
 * Checks component-native live registrations (`v-ui-node` / `useUiNode` / ARIA)
 * first, then falls back to legacy structural selectors for unmigrated nodes.
 */
export function resolveNodeElements(
  doc: Document,
  path: readonly UiTreeNode[],
  resolveDirectElement?: DirectElementResolver,
): Element[] {
  const node = path[path.length - 1];
  if (!node) return [];
  const exactDirect = directElementForNode(doc, node.id, resolveDirectElement);
  if (exactDirect) return [exactDirect];

  const ancestor = (kind: string) => [...path].reverse().find(item => item.kind === kind);

  switch (node.kind) {
    case 'app': {
      const shell = doc.querySelector('.app-shell');
      return visible(shell) ? [shell] : [doc.documentElement];
    }
    case 'sidebar': {
      const aside = firstVisible(doc.querySelectorAll('aside.sidebar'));
      return aside ? [aside] : [];
    }
    case 'section': {
      if (node.id === 'assistant_panel') {
        const panel = firstVisible(doc.querySelectorAll('.assistant-panel, .assistant-floating, .assistant-sidebar, .assistant-launcher'));
        return panel ? [panel] : [];
      }
      if (node.id === 'status_bar') {
        const bar = firstVisible(doc.querySelectorAll('.plugin-status-bar, [data-region="status-bar"]'));
        return bar ? [bar] : [];
      }
      if (node.id.startsWith('home:')) {
        const main = firstVisible(doc.querySelectorAll('.main-column'));
        return main ? [main] : [];
      }
      const aside = firstVisible(doc.querySelectorAll('aside.sidebar'));
      if (!aside) return [];
      if (node.id === 'sidebar:header') {
        const el = firstVisible(aside.querySelectorAll('.sidebar-header'));
        return el ? [el] : [];
      }
      if (node.id === 'sidebar:nav') {
        const el = firstVisible(aside.querySelectorAll('.sidebar-view-header, .workspace-view-tabs, .sidebar-navigation, [role="tablist"]'));
        return el ? [el] : [];
      }
      if (node.id === 'sidebar:files') {
        const el = firstVisible(aside.querySelectorAll('#sidebar-repository-panel, .file-tree, .tree-scroll'));
        return el ? [el] : [];
      }
      if (node.id === 'sidebar:plan') {
        const el = firstVisible(aside.querySelectorAll('#sidebar-plan-panel'));
        return el ? [el] : [];
      }
      if (node.id === 'sidebar:assistant') {
        const el = firstVisible(aside.querySelectorAll('.sidebar-assistant, .assistant-sidebar-list'));
        return el ? [el] : [];
      }
      if (node.id === 'sidebar:plugins') {
        const el = firstVisible(aside.querySelectorAll('.plugin-explorer'));
        return el ? [el] : [];
      }
      if (node.id === 'sidebar:mail') {
        const el = firstVisible(aside.querySelectorAll('#sidebar-view\\:mail'));
        return el ? [el] : [];
      }
      if (node.id.startsWith('sidebar:ext:')) {
        const el = firstVisible(aside.querySelectorAll('.extension-sidebar'));
        return el ? [el] : [];
      }
      if (node.id === 'sidebar:footer') {
        const el = firstVisible(aside.querySelectorAll('.sidebar-bottom, .sidebar-footer'));
        return el ? [el] : [];
      }
      return [];
    }
    case 'nav_item': {
      const aside = firstVisible(doc.querySelectorAll('aside.sidebar'));
      if (!aside || !node.label) return [];
      const buttons = [...aside.querySelectorAll('button')].filter(
        el =>
          visible(el) &&
          (el.getAttribute('aria-label')?.includes(node.label!) ||
            el.getAttribute('data-tooltip')?.includes(node.label!) ||
            el.textContent?.trim() === node.label),
      );
      return buttons[0] ? [buttons[0]] : [];
    }
    case 'status': {
      const bar = firstVisible(doc.querySelectorAll('.plugin-status-bar, [data-region="status-bar"]'));
      if (!bar) return [];
      if (node.id === 'status_bar:safe-mode') {
        const safeEl = firstVisible(bar.querySelectorAll('.safe-mode-badge, [data-safe-mode], button'));
        return safeEl ? [safeEl] : [bar];
      }
      if (node.label) {
        const hit = [...bar.querySelectorAll('button, span, div')].find(
          el => visible(el) && el.textContent?.trim().includes(node.label!),
        );
        if (hit) return [hit];
      }
      return [bar];
    }
    case 'item': {
      if (node.id.startsWith('status_bar:cmd:')) {
        const bar = firstVisible(doc.querySelectorAll('.plugin-status-bar, [data-region="status-bar"]'));
        if (!bar) return [];
        const hit = node.label
          ? [...bar.querySelectorAll('button')].find(
              el =>
                visible(el) &&
                (el.getAttribute('aria-label')?.includes(node.label!) ||
                  el.getAttribute('data-tooltip')?.includes(node.label!) ||
                  el.textContent?.trim().includes(node.label!)),
            )
          : undefined;
        return hit ? [hit] : [bar];
      }
      const aside = firstVisible(doc.querySelectorAll('aside.sidebar'));
      if (!aside) return [];
      if (node.id.startsWith('sidebar:btn:') && node.label) {
        const buttons = [...aside.querySelectorAll('button')].filter(
          el =>
            visible(el) &&
            (el.getAttribute('aria-label')?.includes(node.label!) ||
              el.getAttribute('data-tooltip')?.includes(node.label!) ||
              el.textContent?.trim().includes(node.label!)),
        );
        return buttons[0] ? [buttons[0]] : [];
      }
      if (node.id.startsWith('sidebar:files:entry:') && node.label) {
        const rows = [...aside.querySelectorAll('.tree-row, .file-tree button, [role="treeitem"]')].filter(
          el => visible(el) && el.textContent?.trim().includes(node.label!),
        );
        return rows[0] ? [rows[0]] : [];
      }
      return [];
    }
    case 'window': {
      if (node.id !== 'window:main') return [];
      const column = firstVisible(doc.querySelectorAll('.main-column'));
      return column ? [column] : [];
    }
    case 'pane': {
      const pane = paneElement(doc, node.id);
      return pane ? [pane] : [];
    }
    case 'split': {
      const panes: Element[] = [];
      const walk = (item: UiTreeNode) => {
        if (item.kind === 'pane') {
          const el = paneElement(doc, item.id);
          if (el) panes.push(el);
          return;
        }
        for (const child of item.children ?? []) walk(child);
      };
      walk(node);
      return panes;
    }
    case 'modal': {
      const dialogs = dialogElements(doc);
      if (node.id === 'modal:command-palette') {
        const palette = firstVisible(doc.querySelectorAll('.command-palette'));
        return palette ? [palette] : [];
      }
      if (node.id === 'modal:settings') {
        const settings = firstVisible(doc.querySelectorAll('.settings-dialog'));
        return settings ? [settings] : [];
      }
      const last = dialogs[dialogs.length - 1];
      return last ? [last] : [];
    }
    case 'modal_layer':
      return dialogElements(doc);
    case 'commands': {
      const palette = firstVisible(doc.querySelectorAll('.command-palette'));
      return palette ? [palette] : [];
    }
    case 'heading': {
      const match = HEADING_RE.exec(node.id);
      const tab = path[path.length - 2];
      const pane = ancestor('pane');
      if (!match || !pane || !tab || tab.state?.paneActive === false) return [];
      const paneEl = paneElement(doc, pane.id);
      const editor = paneEl?.querySelector('.ProseMirror');
      const heading = editor?.querySelectorAll('h1, h2, h3, h4, h5, h6')[Number(match[2])];
      return visible(heading) ? [heading] : [];
    }
    default: {
      if (node.id.startsWith('tab:') && node.kind.endsWith('_tab')) {
        const tab = tabElement(doc, node.id, ancestor('pane')?.id);
        return tab ? [tab] : [];
      }
      return [];
    }
  }
}

export interface HighlightTarget {
  node: UiTreeNode;
  path: readonly UiTreeNode[];
}

export interface ResolvedHighlight {
  /** Node whose element is actually painted (may be an ancestor). */
  node: UiTreeNode;
  elements: Element[];
  /** False when we fell back to the nearest ancestor with a DOM counterpart. */
  exact: boolean;
}

export function resolveHighlight(
  doc: Document,
  path: readonly UiTreeNode[],
  resolveDirectElement?: DirectElementResolver,
): ResolvedHighlight | null {
  for (let end = path.length; end > 0; end--) {
    const sub = path.slice(0, end);
    const elements = resolveNodeElements(doc, sub, resolveDirectElement);
    // Don't fall all the way back to the app root: highlighting the whole
    // window for an off-screen node tells the user nothing.
    if (elements.length && (end === path.length || sub[sub.length - 1]!.kind !== 'app')) {
      return { node: sub[sub.length - 1]!, elements, exact: end === path.length };
    }
  }
  return null;
}

/**
 * Element → node index for the "pick an element" mode. Deeper nodes win so
 * a tab inside a pane resolves to the tab.
 */
export function buildElementIndex(
  doc: Document,
  root: UiTreeNode,
  resolveDirectElement?: DirectElementResolver,
): Map<Element, UiTreeNode[]> {
  const index = new Map<Element, UiTreeNode[]>();
  const walk = (node: UiTreeNode, path: UiTreeNode[]) => {
    const next = [...path, node];
    if (node.kind !== 'split' && node.kind !== 'modal_layer') {
      const elements = resolveNodeElements(doc, next, resolveDirectElement);
      if (elements.length === 1) index.set(elements[0]!, next);
    }
    for (const child of node.children ?? []) walk(child, next);
  };
  walk(root, []);
  return index;
}

export function pickNodeAt(index: Map<Element, UiTreeNode[]>, target: EventTarget | null): UiTreeNode[] | null {
  let el = target instanceof Element ? target : (target as Node | null)?.parentElement ?? null;
  while (el) {
    const hit = index.get(el);
    if (hit) return hit;
    el = el.parentElement;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Overlay painter
// ---------------------------------------------------------------------------

const COLORS = {
  content: 'rgba(111, 168, 220, 0.62)',
  padding: 'rgba(147, 196, 125, 0.55)',
  border: 'rgba(255, 229, 153, 0.66)',
  margin: 'rgba(246, 178, 107, 0.62)',
  approx: 'rgba(111, 168, 220, 0.9)',
};

function px(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function formatSize(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, '');
}

export interface DomHighlighter {
  show(target: ResolvedHighlight, requested: UiTreeNode): void;
  hide(): void;
  destroy(): void;
}

export function createDomHighlighter(doc: Document): DomHighlighter {
  let host: HTMLDivElement | null = null;
  let frame = 0;
  let current: { target: ResolvedHighlight; requested: UiTreeNode } | null = null;
  let painted = '';

  function ensureHost(): HTMLDivElement {
    if (host?.isConnected) return host;
    host = doc.createElement('div');
    host.setAttribute('data-autp-highlight', '');
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, {
      position: 'fixed',
      inset: '0',
      pointerEvents: 'none',
      zIndex: '2147483647',
      contain: 'strict',
    } satisfies Partial<CSSStyleDeclaration>);
    doc.body.appendChild(host);
    return host;
  }

  function box(left: number, top: number, width: number, height: number, style: Partial<CSSStyleDeclaration>) {
    const el = doc.createElement('div');
    Object.assign(el.style, {
      position: 'absolute',
      left: `${left}px`,
      top: `${top}px`,
      width: `${Math.max(0, width)}px`,
      height: `${Math.max(0, height)}px`,
      boxSizing: 'border-box',
      ...style,
    });
    return el;
  }

  /** A ring = a box whose borders are the coloured band (inside the rect). */
  function ring(
    rect: { left: number; top: number; width: number; height: number },
    widths: [number, number, number, number],
    color: string,
  ) {
    return box(rect.left, rect.top, rect.width, rect.height, {
      borderStyle: 'solid',
      borderColor: color,
      borderWidth: widths.map(w => `${Math.max(0, w)}px`).join(' '),
    });
  }

  function paintBoxModel(layer: HTMLElement, element: Element) {
    const rect = element.getBoundingClientRect();
    const view = doc.defaultView;
    const cs = view?.getComputedStyle(element);
    const m = cs ? [px(cs.marginTop), px(cs.marginRight), px(cs.marginBottom), px(cs.marginLeft)] : [0, 0, 0, 0];
    const b = cs ? [px(cs.borderTopWidth), px(cs.borderRightWidth), px(cs.borderBottomWidth), px(cs.borderLeftWidth)] : [0, 0, 0, 0];
    const p = cs ? [px(cs.paddingTop), px(cs.paddingRight), px(cs.paddingBottom), px(cs.paddingLeft)] : [0, 0, 0, 0];
    const marginRect = {
      left: rect.left - m[3]!, top: rect.top - m[0]!,
      width: rect.width + m[1]! + m[3]!, height: rect.height + m[0]! + m[2]!,
    };
    layer.appendChild(ring(marginRect, m as [number, number, number, number], COLORS.margin));
    layer.appendChild(ring(rect, b as [number, number, number, number], COLORS.border));
    const paddingRect = {
      left: rect.left + b[3]!, top: rect.top + b[0]!,
      width: rect.width - b[1]! - b[3]!, height: rect.height - b[0]! - b[2]!,
    };
    layer.appendChild(ring(paddingRect, p as [number, number, number, number], COLORS.padding));
    layer.appendChild(box(
      paddingRect.left + p[3]!, paddingRect.top + p[0]!,
      paddingRect.width - p[1]! - p[3]!, paddingRect.height - p[0]! - p[2]!,
      { background: COLORS.content },
    ));
  }

  function union(elements: Element[]) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const el of elements) {
      const r = el.getBoundingClientRect();
      left = Math.min(left, r.left); top = Math.min(top, r.top);
      right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom);
    }
    return { left, top, width: right - left, height: bottom - top };
  }

  function tooltip(
    layer: HTMLElement,
    rect: { left: number; top: number; width: number; height: number },
    target: ResolvedHighlight,
    requested: UiTreeNode,
  ) {
    const view = doc.defaultView;
    const vw = view?.innerWidth ?? 0;
    const vh = view?.innerHeight ?? 0;
    // Follow the main window's theme tokens (dark mode, custom palettes).
    const rootStyle = view?.getComputedStyle(doc.documentElement);
    const token = (name: string, fallback: string) => rootStyle?.getPropertyValue(name).trim() || fallback;
    const tip = doc.createElement('div');
    Object.assign(tip.style, {
      position: 'absolute',
      maxWidth: '360px',
      padding: '6px 9px',
      borderRadius: '4px',
      background: token('--surface-raised', token('--paper', '#ffffff')),
      color: token('--text', '#222222'),
      border: `1px solid ${token('--line', 'transparent')}`,
      boxShadow: '0 1px 2px rgba(0,0,0,0.18), 0 4px 14px rgba(0,0,0,0.16)',
      font: '11px/1.45 var(--font-mono, ui-monospace, Consolas, monospace)',
      whiteSpace: 'nowrap',
    } satisfies Partial<CSSStyleDeclaration>);

    const head = doc.createElement('div');
    head.style.display = 'flex';
    head.style.gap = '10px';
    head.style.alignItems = 'baseline';
    const name = doc.createElement('span');
    name.style.overflow = 'hidden';
    name.style.textOverflow = 'ellipsis';
    const kind = doc.createElement('span');
    kind.textContent = requested.kind;
    kind.style.color = token('--syntax-purple', '#881280');
    kind.style.fontWeight = '600';
    const id = doc.createElement('span');
    id.textContent = `#${requested.id}`;
    id.style.color = token('--syntax-blue', '#1a1aa6');
    name.append(kind, id);
    const size = doc.createElement('span');
    size.textContent = `${formatSize(Math.round(rect.width * 100) / 100)} × ${formatSize(Math.round(rect.height * 100) / 100)}`;
    size.style.color = token('--muted', '#777777');
    size.style.marginLeft = 'auto';
    size.style.flex = 'none';
    head.append(name, size);
    tip.appendChild(head);

    const lines: string[] = [];
    if (requested.label) lines.push(requested.label);
    if (!target.exact) lines.push(`不在屏幕上 · 显示最近的祖先 ${target.node.kind}`);
    else if (requested.actions?.length) lines.push(`${requested.actions.length} 个可用动作`);
    for (const text of lines) {
      const line = doc.createElement('div');
      line.textContent = text;
      line.style.color = token('--text-secondary', '#555555');
      line.style.fontFamily = 'var(--font-ui-system, system-ui, sans-serif)';
      line.style.overflow = 'hidden';
      line.style.textOverflow = 'ellipsis';
      tip.appendChild(line);
    }
    layer.appendChild(tip);

    // Below the box when there's room, else above, else pinned inside the top.
    const tipRect = tip.getBoundingClientRect();
    const gap = 6;
    let top = rect.top + rect.height + gap;
    if (top + tipRect.height > vh) top = rect.top - tipRect.height - gap;
    if (top < 0) top = Math.min(Math.max(rect.top, 0) + gap, vh - tipRect.height - gap);
    const left = Math.min(Math.max(rect.left, gap), Math.max(gap, vw - tipRect.width - gap));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function paint() {
    frame = 0;
    if (!current) return;
    const layer = ensureHost();
    const { target, requested } = current;
    const live = target.elements.filter(el => el.isConnected);
    const view = doc.defaultView ?? window;
    const signature = `${requested.id}|${view.innerWidth}x${view.innerHeight}|` + live.map(el => {
      const r = el.getBoundingClientRect();
      return `${r.left},${r.top},${r.width},${r.height}`;
    }).join(';');
    if (signature === painted && layer.childElementCount) {
      frame = view.requestAnimationFrame(paint);
      return;
    }
    painted = signature;
    layer.replaceChildren();
    if (!live.length) return;
    if (!target.exact) {
      const rect = union(live);
      layer.appendChild(box(rect.left, rect.top, rect.width, rect.height, {
        border: `1.5px dashed ${COLORS.approx}`,
        background: 'rgba(111, 168, 220, 0.12)',
      }));
      tooltip(layer, rect, target, requested);
    } else if (live.length === 1) {
      paintBoxModel(layer, live[0]!);
      tooltip(layer, live[0]!.getBoundingClientRect(), target, requested);
    } else {
      for (const el of live) {
        const r = el.getBoundingClientRect();
        layer.appendChild(box(r.left, r.top, r.width, r.height, { background: COLORS.content }));
      }
      const rect = union(live);
      layer.appendChild(box(rect.left, rect.top, rect.width, rect.height, {
        border: `1px dashed ${COLORS.approx}`,
      }));
      tooltip(layer, rect, target, requested);
    }
    // Keep following layout changes (resizes, scrolling, animations) while shown.
    frame = (doc.defaultView ?? window).requestAnimationFrame(paint);
  }

  return {
    show(target, requested) {
      current = { target, requested };
      if (!frame) paint();
    },
    hide() {
      current = null;
      painted = '';
      if (frame) (doc.defaultView ?? window).cancelAnimationFrame(frame);
      frame = 0;
      host?.replaceChildren();
    },
    destroy() {
      this.hide();
      host?.remove();
      host = null;
    },
  };
}
