// SPDX-License-Identifier: Apache-2.0
import { computeMindMapLayout, type InlineSpan, type LayoutNode, type MindMapLayoutResult } from './layout';
import { parseOutlineToTree, type MindMapLayout, type MindMapNode, type MindMapTheme } from './model';

export interface MindMapPalette {
  mode: 'light' | 'dark';
  paper: string;
  surface: string;
  surfaceRaised: string;
  text: string;
  textSecondary: string;
  muted: string;
  line: string;
  lineStrong: string;
  accent: string;
  accentFill: string;
  onAccent: string;
  selected: string;
  branches: readonly string[];
}

export const LIGHT_PALETTE: MindMapPalette = {
  mode: 'light',
  paper: '#ffffff',
  surface: '#f6f7f9',
  surfaceRaised: '#ffffff',
  text: '#1f2328',
  textSecondary: '#57606a',
  muted: '#6e7781',
  line: '#d8dee4',
  lineStrong: '#afb8c1',
  accent: '#1f6feb',
  accentFill: '#1f6feb',
  onAccent: '#ffffff',
  selected: '#ddf4ff',
  branches: ['#2563eb', '#0d9488', '#7c3aed', '#d97706', '#16a34a', '#dc2626'],
};

export const DARK_PALETTE: MindMapPalette = {
  mode: 'dark',
  paper: '#161b22',
  surface: '#1f2630',
  surfaceRaised: '#262f3b',
  text: '#e6edf3',
  textSecondary: '#9da7b3',
  muted: '#7d8590',
  line: '#30363d',
  lineStrong: '#484f58',
  accent: '#58a6ff',
  accentFill: '#1f6feb',
  onAccent: '#ffffff',
  selected: '#1f3a5f',
  branches: ['#60a5fa', '#2dd4bf', '#a78bfa', '#fbbf24', '#4ade80', '#f87171'],
};

export const CSS_VAR_PALETTE: MindMapPalette = {
  mode: 'light',
  paper: 'var(--paper, #ffffff)',
  surface: 'var(--surface, #f6f7f9)',
  surfaceRaised: 'var(--surface-raised, #ffffff)',
  text: 'var(--text, #1f2328)',
  textSecondary: 'var(--text-secondary, #57606a)',
  muted: 'var(--muted, #6e7781)',
  line: 'var(--line, #d8dee4)',
  lineStrong: 'var(--line-strong, #afb8c1)',
  accent: 'var(--green, var(--syntax-blue, #1f6feb))',
  accentFill: 'var(--green-fill, var(--green, #1f6feb))',
  onAccent: 'var(--on-accent, #ffffff)',
  selected: 'var(--selected, #ddf4ff)',
  branches: [
    'var(--syntax-blue, #2563eb)',
    'var(--syntax-teal, #0d9488)',
    'var(--syntax-purple, #7c3aed)',
    'var(--syntax-orange, #d97706)',
    'var(--syntax-green, #16a34a)',
    'var(--syntax-red, #dc2626)',
  ],
};

export function paletteFromThemeTokens(
  mode: 'light' | 'dark',
  tokens?: Readonly<Record<string, string | undefined>>,
): MindMapPalette {
  const base = mode === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
  if (!tokens) return base;
  return {
    mode,
    paper: tokens.paper || base.paper,
    surface: tokens.surface || base.surface,
    surfaceRaised: tokens['surface-raised'] || base.surfaceRaised,
    text: tokens.text || base.text,
    textSecondary: tokens['text-secondary'] || base.textSecondary,
    muted: tokens.muted || base.muted,
    line: tokens.line || base.line,
    lineStrong: tokens['line-strong'] || base.lineStrong,
    accent: tokens.green || tokens['syntax-blue'] || base.accent,
    accentFill: tokens['green-fill'] || tokens.green || base.accentFill,
    onAccent: tokens['on-accent'] || base.onAccent,
    selected: tokens.selected || base.selected,
    branches: [
      tokens['syntax-blue'] || base.branches[0]!,
      tokens['syntax-teal'] || base.branches[1]!,
      tokens['syntax-purple'] || base.branches[2]!,
      tokens['syntax-orange'] || base.branches[3]!,
      tokens['syntax-green'] || base.branches[4]!,
      tokens['syntax-red'] || base.branches[5]!,
    ],
  };
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function branchColor(branchIndex: number, theme: MindMapTheme, palette: MindMapPalette): string {
  if (theme === 'minimal') return palette.lineStrong;
  const idx = branchIndex < 0 ? 0 : branchIndex % palette.branches.length;
  return palette.branches[idx] ?? palette.accent;
}

function renderSpanSvg(span: InlineSpan, palette: MindMapPalette, textFill: string): string {
  const escaped = escapeXml(span.text);
  if (span.kind === 'bold') {
    return `<tspan font-weight="600">${escaped}</tspan>`;
  }
  if (span.kind === 'italic') {
    return `<tspan font-style="italic">${escaped}</tspan>`;
  }
  if (span.kind === 'strike') {
    return `<tspan text-decoration="line-through" opacity="0.65">${escaped}</tspan>`;
  }
  if (span.kind === 'code') {
    return `<tspan font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="0.92em" fill="${escapeXml(palette.textSecondary)}">${escaped}</tspan>`;
  }
  if (span.kind === 'link' || span.kind === 'wikilink') {
    return `<tspan fill="${escapeXml(palette.accent)}" text-decoration="underline">${escaped}</tspan>`;
  }
  return `<tspan fill="${escapeXml(textFill)}">${escaped}</tspan>`;
}

function renderNodeSvg(
  node: LayoutNode,
  theme: MindMapTheme,
  palette: MindMapPalette,
  options: { selectedId?: string; interactive?: boolean },
): string {
  const isRoot = node.depth === 0;
  const isLevel1 = node.depth === 1;
  const isSelected = options.selectedId === node.id;
  const color = branchColor(node.branchIndex, theme, palette);
  const fontSize = isRoot ? 16 : isLevel1 ? 14 : 13;
  const lineHeight = isRoot ? 22 : isLevel1 ? 20 : 19;
  const fontWeight = isRoot ? 650 : isLevel1 ? 580 : 450;

  let shapeSvg = '';
  let textFill = palette.text;

  if (isRoot) {
    const fill = theme === 'minimal' ? palette.surfaceRaised : palette.accentFill;
    const stroke = theme === 'minimal' ? palette.lineStrong : palette.accentFill;
    textFill = theme === 'minimal' ? palette.text : palette.onAccent;
    shapeSvg = `<rect class="mm-node-box" x="${node.x.toFixed(1)}" y="${node.y.toFixed(1)}" width="${node.width.toFixed(1)}" height="${node.height.toFixed(1)}" rx="12" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${isSelected ? '2.5' : '1.5'}"/>`;
  } else if (isLevel1) {
    const fill = theme === 'colorful' ? palette.surface : palette.surfaceRaised;
    const stroke = theme === 'minimal' ? palette.line : color;
    shapeSvg = `<rect class="mm-node-box" x="${node.x.toFixed(1)}" y="${node.y.toFixed(1)}" width="${node.width.toFixed(1)}" height="${node.height.toFixed(1)}" rx="9" fill="${escapeXml(fill)}" stroke="${escapeXml(stroke)}" stroke-width="${isSelected ? '2.2' : '1.4'}"/>`;
  } else {
    // Restrained markmap-style clean bottom rule + subtle transparent hit area
    const yRule = (node.y + node.height - 2).toFixed(1);
    const x1 = node.x.toFixed(1);
    const x2 = (node.x + node.width).toFixed(1);
    const hitFill = isSelected ? palette.selected : 'transparent';
    shapeSvg =
      `<rect class="mm-node-hit" x="${x1}" y="${node.y.toFixed(1)}" width="${node.width.toFixed(1)}" height="${node.height.toFixed(1)}" rx="6" fill="${escapeXml(hitFill)}"/>` +
      `<line class="mm-node-rule" x1="${x1}" y1="${yRule}" x2="${x2}" y2="${yRule}" stroke="${escapeXml(color)}" stroke-width="${isSelected ? '2.2' : '1.4'}" stroke-opacity="${isSelected ? '1' : '0.68'}"/>`;
  }

  if (isSelected) {
    shapeSvg += `<rect class="mm-selection-ring" x="${(node.x - 3).toFixed(1)}" y="${(node.y - 3).toFixed(1)}" width="${(node.width + 6).toFixed(1)}" height="${(node.height + 6).toFixed(1)}" rx="${isRoot ? 14 : isLevel1 ? 11 : 8}" fill="none" stroke="${escapeXml(palette.accent)}" stroke-width="2" stroke-dasharray="none"/>`;
  }

  const totalTextHeight = node.lines.length * lineHeight;
  const startY = node.y + (node.height - totalTextHeight) / 2 + fontSize * 0.85;
  const padX = isRoot ? 22 : isLevel1 ? 15 : 10;
  const textX = isRoot ? node.x + node.width / 2 : node.x + padX;
  const textAnchor = isRoot ? 'middle' : 'start';

  const textLinesSvg = node.lines
    .map((lineSpans, idx) => {
      const y = (startY + idx * lineHeight).toFixed(1);
      const isEmptyLine = lineSpans.every((s) => s.text.length === 0);
      if (isEmptyLine && idx === 0 && node.lines.length === 1) {
        return `<text x="${textX.toFixed(1)}" y="${y}" text-anchor="${textAnchor}" font-size="${fontSize}" font-weight="${fontWeight}" fill="${escapeXml(palette.muted)}" font-style="italic">(空节点)</text>`;
      }
      const inner = lineSpans.map((span) => renderSpanSvg(span, palette, textFill)).join('');
      return `<text x="${textX.toFixed(1)}" y="${y}" text-anchor="${textAnchor}" font-size="${fontSize}" font-weight="${fontWeight}" fill="${escapeXml(textFill)}">${inner}</text>`;
    })
    .join('');

  let collapseSvg = '';
  if (node.hasChildren && !isRoot) {
    const cx =
      node.side === 'left'
        ? node.x - 10
        : node.side === 'down'
          ? node.x + node.width / 2
          : node.x + node.width + 10;
    const cy =
      node.side === 'down'
        ? node.y + node.height + 10
        : node.depth >= 2
          ? node.y + node.height - 2
          : node.y + node.height / 2;

    if (node.collapsed) {
      const label = `+${node.hiddenDescendantCount}`;
      const badgeW = Math.max(20, label.length * 7 + 8);
      const bx = node.side === 'left' ? node.x - badgeW - 4 : node.side === 'down' ? cx - badgeW / 2 : node.x + node.width + 4;
      const by = cy - 9;
      collapseSvg =
        `<g class="mm-collapse-btn" data-collapse-id="${escapeXml(node.id)}" role="button" tabindex="0" aria-label="展开 ${escapeXml(node.text || '节点')}（${node.hiddenDescendantCount} 项）">` +
        `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${badgeW.toFixed(1)}" height="18" rx="9" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(color)}" stroke-width="1.3"/>` +
        `<text x="${(bx + badgeW / 2).toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="${escapeXml(palette.textSecondary)}">${escapeXml(label)}</text>` +
        `</g>`;
    } else if (options.interactive) {
      collapseSvg =
        `<g class="mm-collapse-btn mm-collapse-dot" data-collapse-id="${escapeXml(node.id)}" role="button" tabindex="0" aria-label="折叠 ${escapeXml(node.text || '节点')}">` +
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5" fill="${escapeXml(palette.paper)}" stroke="${escapeXml(color)}" stroke-width="1.5"/>` +
        `</g>`;
    }
  }

  const attrs = options.interactive
    ? ` class="mm-node${isSelected ? ' is-selected' : ''}" data-node-id="${escapeXml(node.id)}" data-autp-id="mindmap-node-${escapeXml(node.id)}" role="treeitem" aria-selected="${isSelected}"${node.hasChildren ? ` aria-expanded="${!node.collapsed}"` : ''} aria-label="${escapeXml(node.text || '空节点')}"`
    : ` class="mm-node" data-node-id="${escapeXml(node.id)}"`;

  return `<g${attrs}>${shapeSvg}${textLinesSvg}${collapseSvg}</g>`;
}

export interface RenderSvgOptions {
  layout?: MindMapLayout;
  theme?: MindMapTheme;
  palette?: MindMapPalette;
  selectedId?: string;
  interactive?: boolean;
  standalone?: boolean;
  background?: boolean;
}

export function renderLayoutToSvg(
  layoutResult: MindMapLayoutResult,
  options?: RenderSvgOptions,
): string {
  const theme = options?.theme ?? 'auto';
  const palette = options?.palette ?? (options?.standalone ? LIGHT_PALETTE : CSS_VAR_PALETTE);
  const standalone = Boolean(options?.standalone);
  const includeBg = options?.background ?? standalone;

  const edgesSvg = layoutResult.edges
    .map((edge) => {
      const color = branchColor(edge.branchIndex, theme, palette);
      const sw = edge.depth === 1 ? '2.2' : '1.5';
      return `<path class="mm-edge" d="${edge.path}" fill="none" stroke="${escapeXml(color)}" stroke-width="${sw}" stroke-linecap="round" stroke-opacity="0.72"/>`;
    })
    .join('');

  const nodesSvg = layoutResult.nodes
    .map((node) =>
      renderNodeSvg(node, theme, palette, {
        selectedId: options?.selectedId,
        interactive: options?.interactive,
      }),
    )
    .join('');

  const fontFamily =
    standalone
      ? '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'
      : 'var(--font-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif)';

  const bgRect = includeBg
    ? `<rect width="${layoutResult.width}" height="${layoutResult.height}" fill="${escapeXml(palette.paper)}"/>`
    : '';

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layoutResult.width}" height="${layoutResult.height}" viewBox="0 0 ${layoutResult.width} ${layoutResult.height}" font-family='${escapeXml(fontFamily)}'>` +
    bgRect +
    `<g class="mm-edges">${edgesSvg}</g>` +
    `<g class="mm-nodes" role="tree" aria-label="思维导图节点树">${nodesSvg}</g>` +
    `</svg>`
  );
}

export interface MindMapRenderServiceInput {
  markdown: string;
  layout?: MindMapLayout;
  theme?: 'auto' | 'light' | 'dark' | 'minimal' | 'colorful';
  maxDepth?: number;
  title?: string;
}

export interface MindMapRenderServiceOutput {
  svg: string;
  width: number;
  height: number;
  nodeCount: number;
}

/**
 * Pure Worker-safe renderer powering the `mindmap.render` (`tano.service.mind-map.render`)
 * capability and assistant `render_mindmap` tool. Zero DOM dependency.
 */
export function renderMarkdownToMindMapSvg(input: MindMapRenderServiceInput): MindMapRenderServiceOutput {
  const markdown = typeof input.markdown === 'string' ? input.markdown : '';
  const layoutMode: MindMapLayout = input.layout ?? 'mindmap';
  const rawTheme = input.theme ?? 'auto';
  const palette = rawTheme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE;
  const styleTheme: MindMapTheme =
    rawTheme === 'minimal' || rawTheme === 'colorful' ? rawTheme : 'auto';
  const root: MindMapNode = parseOutlineToTree(markdown, input.title ?? '思维导图');
  const laidOut = computeMindMapLayout(root, {
    layout: layoutMode,
    ...(typeof input.maxDepth === 'number' && input.maxDepth >= 1 ? { maxDepth: input.maxDepth } : {}),
  });
  const svg = renderLayoutToSvg(laidOut, {
    layout: layoutMode,
    theme: styleTheme,
    palette,
    standalone: true,
    background: true,
  });
  return {
    svg,
    width: laidOut.width,
    height: laidOut.height,
    nodeCount: laidOut.nodeCount,
  };
}
