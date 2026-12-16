// SPDX-License-Identifier: Apache-2.0
import type { MindMapLayout, MindMapNode } from './model';

export interface InlineSpan {
  kind: 'text' | 'bold' | 'italic' | 'code' | 'strike' | 'link' | 'wikilink';
  text: string;
  href?: string;
}

export interface LayoutNode {
  id: string;
  text: string;
  spans: InlineSpan[];
  lines: InlineSpan[][];
  depth: number;
  branchIndex: number;
  side: 'center' | 'left' | 'right' | 'down';
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
  hasChildren: boolean;
  hiddenDescendantCount: number;
  parentId: string | null;
}

export interface LayoutEdge {
  fromId: string;
  toId: string;
  branchIndex: number;
  depth: number;
  side: 'left' | 'right' | 'down';
  path: string;
}

export interface MindMapLayoutResult {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  nodeCount: number;
}

const INLINE_RE =
  /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*\n]+\*|_[^_\n]+_|\[([^\]]+)\]\(([^)\s]+)\)|\[\[([^\]]+)\]\])/g;

/** Parses inline Markdown formatting (bold, italic, code, strike, links, wikilinks) into styled spans. */
export function parseInlineMarkdown(raw: string): InlineSpan[] {
  if (!raw) return [{ kind: 'text', text: '' }];
  const spans: InlineSpan[] = [];
  let lastIndex = 0;
  INLINE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = INLINE_RE.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      spans.push({ kind: 'text', text: raw.slice(lastIndex, match.index) });
    }
    const token = match[0]!;
    if (token.startsWith('`') && token.endsWith('`')) {
      spans.push({ kind: 'code', text: token.slice(1, -1) });
    } else if ((token.startsWith('**') && token.endsWith('**')) || (token.startsWith('__') && token.endsWith('__'))) {
      spans.push({ kind: 'bold', text: token.slice(2, -2) });
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      spans.push({ kind: 'strike', text: token.slice(2, -2) });
    } else if ((token.startsWith('*') && token.endsWith('*')) || (token.startsWith('_') && token.endsWith('_'))) {
      spans.push({ kind: 'italic', text: token.slice(1, -1) });
    } else if (match[2] !== undefined && match[3] !== undefined) {
      spans.push({ kind: 'link', text: match[2], href: match[3] });
    } else if (match[4] !== undefined) {
      const target = match[4];
      const pipe = target.indexOf('|');
      spans.push({
        kind: 'wikilink',
        text: pipe >= 0 ? target.slice(pipe + 1) : target,
        href: pipe >= 0 ? target.slice(0, pipe) : target,
      });
    } else {
      spans.push({ kind: 'text', text: token });
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < raw.length) {
    spans.push({ kind: 'text', text: raw.slice(lastIndex) });
  }
  return spans.length > 0 ? spans : [{ kind: 'text', text: raw }];
}

function charWidthUnits(cp: number): number {
  if (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0x1f000 && cp <= 0x1fbff)
  ) {
    return 1.04;
  }
  if (cp >= 0x41 && cp <= 0x5a) return 0.68; // Uppercase ASCII
  if (cp === 0x20 || cp === 0x69 || cp === 0x6c || cp === 0x2e || cp === 0x2c) return 0.34;
  return 0.57;
}

export function measureTextWidth(text: string, fontSize: number, bold = false): number {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x20;
    // Skip variation selectors & zero-width joiners
    if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) continue;
    units += charWidthUnits(cp);
  }
  return units * fontSize * (bold ? 1.06 : 1);
}

function wrapSpans(spans: InlineSpan[], fontSize: number, maxWidth: number): { lines: InlineSpan[][]; width: number } {
  const lines: InlineSpan[][] = [];
  let currentLine: InlineSpan[] = [];
  let currentWidth = 0;
  let maxLineWidth = 0;

  const pushLine = () => {
    if (currentLine.length > 0) {
      lines.push(currentLine);
      if (currentWidth > maxLineWidth) maxLineWidth = currentWidth;
      currentLine = [];
      currentWidth = 0;
    }
  };

  for (const span of spans) {
    const text = span.text;
    const isBold = span.kind === 'bold';
    const spanW = measureTextWidth(text, fontSize, isBold) + (span.kind === 'code' ? 6 : 0);
    if (currentWidth + spanW <= maxWidth || (currentLine.length === 0 && spanW <= maxWidth)) {
      currentLine.push(span);
      currentWidth += spanW;
      continue;
    }

    // Split span character-by-character safely using spread (preserves surrogate pairs).
    const chars = [...text];
    let buf = '';
    let bufW = 0;
    for (const ch of chars) {
      const chW = measureTextWidth(ch, fontSize, isBold);
      if (currentWidth + bufW + chW > maxWidth && (buf.length > 0 || currentLine.length > 0)) {
        if (buf.length > 0) {
          currentLine.push({ ...span, text: buf });
          currentWidth += bufW;
        }
        pushLine();
        buf = ch;
        bufW = chW;
      } else {
        buf += ch;
        bufW += chW;
      }
    }
    if (buf.length > 0) {
      currentLine.push({ ...span, text: buf });
      currentWidth += bufW;
    }
  }
  pushLine();

  if (lines.length === 0) {
    lines.push([{ kind: 'text', text: '' }]);
  }
  return { lines, width: maxLineWidth };
}

function countHiddenDescendants(node: MindMapNode): number {
  let total = 0;
  for (const child of node.children) {
    total += 1 + countHiddenDescendants(child);
  }
  return total;
}

interface BoxMetrics {
  node: MindMapNode;
  depth: number;
  branchIndex: number;
  spans: InlineSpan[];
  lines: InlineSpan[][];
  width: number;
  height: number;
  collapsed: boolean;
  hiddenDescendantCount: number;
  children: BoxMetrics[];
  subtreeSize: number; // height for horizontal layouts, width for org layout
}

const FONT_SIZE_BY_DEPTH = (depth: number) => (depth === 0 ? 16 : depth === 1 ? 14 : 13);
const LINE_HEIGHT_BY_DEPTH = (depth: number) => (depth === 0 ? 22 : depth === 1 ? 20 : 19);
const MAX_NODE_TEXT_WIDTH = 260;
const H_GAP = 54;
const V_GAP = 14;
const ORG_H_GAP = 22;
const ORG_V_GAP = 48;

function measureTree(
  node: MindMapNode,
  depth: number,
  branchIndex: number,
  maxDepth?: number,
): BoxMetrics {
  const fontSize = FONT_SIZE_BY_DEPTH(depth);
  const lineHeight = LINE_HEIGHT_BY_DEPTH(depth);
  const displayText = node.text;
  const spans = parseInlineMarkdown(displayText);
  const wrapped = wrapSpans(spans, fontSize, MAX_NODE_TEXT_WIDTH);
  const padX = depth === 0 ? 22 : depth === 1 ? 15 : 10;
  const padY = depth === 0 ? 11 : depth === 1 ? 7 : 5;
  const minW = depth === 0 ? 96 : depth === 1 ? 64 : 44;
  const width = Math.max(minW, Math.ceil(wrapped.width + padX * 2));
  const height = Math.max(depth === 0 ? 44 : depth === 1 ? 34 : 28, wrapped.lines.length * lineHeight + padY * 2);

  const forceCollapsed = maxDepth !== undefined && depth >= maxDepth && node.children.length > 0;
  const collapsed = Boolean(node.collapsed || forceCollapsed);
  const hiddenDescendantCount = collapsed ? countHiddenDescendants(node) : 0;

  const children: BoxMetrics[] = collapsed
    ? []
    : node.children.map((child, idx) =>
        measureTree(child, depth + 1, depth === 0 ? idx : branchIndex, maxDepth),
      );

  return {
    node,
    depth,
    branchIndex,
    spans,
    lines: wrapped.lines,
    width,
    height,
    collapsed,
    hiddenDescendantCount,
    children,
    subtreeSize: 0,
  };
}

function computeHorizontalSubtreeHeight(box: BoxMetrics): number {
  if (box.children.length === 0) {
    box.subtreeSize = box.height;
    return box.subtreeSize;
  }
  let sum = 0;
  for (let i = 0; i < box.children.length; i++) {
    sum += computeHorizontalSubtreeHeight(box.children[i]!);
    if (i > 0) sum += V_GAP;
  }
  box.subtreeSize = Math.max(box.height, sum);
  return box.subtreeSize;
}

function computeOrgSubtreeWidth(box: BoxMetrics): number {
  if (box.children.length === 0) {
    box.subtreeSize = box.width;
    return box.subtreeSize;
  }
  let sum = 0;
  for (let i = 0; i < box.children.length; i++) {
    sum += computeOrgSubtreeWidth(box.children[i]!);
    if (i > 0) sum += ORG_H_GAP;
  }
  box.subtreeSize = Math.max(box.width, sum);
  return box.subtreeSize;
}

function cubicHorizontalPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = (x2 - x1) * 0.52;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function cubicVerticalPath(x1: number, y1: number, x2: number, y2: number): string {
  const dy = (y2 - y1) * 0.52;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${x1.toFixed(1)} ${(y1 + dy).toFixed(1)}, ${x2.toFixed(1)} ${(y2 - dy).toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

/**
 * Computes an O(N) tidy tree layout for the mindmap in 'mindmap' (balanced left/right),
 * 'logical' (rightward), or 'org' (top-down) mode.
 */
export function computeMindMapLayout(
  root: MindMapNode,
  options?: { layout?: MindMapLayout; maxDepth?: number; padding?: number },
): MindMapLayoutResult {
  const layout = options?.layout ?? 'mindmap';
  const padding = options?.padding ?? 48;
  const rootBox = measureTree(root, 0, -1, options?.maxDepth);

  const nodes: LayoutNode[] = [];
  const edges: LayoutEdge[] = [];

  const toLayoutNode = (
    box: BoxMetrics,
    x: number,
    y: number,
    side: LayoutNode['side'],
    parentId: string | null,
  ): LayoutNode => ({
    id: box.node.id,
    text: box.node.text,
    spans: box.spans,
    lines: box.lines,
    depth: box.depth,
    branchIndex: box.branchIndex,
    side,
    x,
    y,
    width: box.width,
    height: box.height,
    collapsed: box.collapsed,
    hasChildren: box.node.children.length > 0,
    hiddenDescendantCount: box.hiddenDescendantCount,
    parentId,
  });

  if (layout === 'org') {
    computeOrgSubtreeWidth(rootBox);
    const placeOrg = (box: BoxMetrics, centerX: number, topY: number, parent: LayoutNode | null) => {
      const x = centerX - box.width / 2;
      const layoutNode = toLayoutNode(box, x, topY, box.depth === 0 ? 'center' : 'down', parent?.id ?? null);
      nodes.push(layoutNode);

      if (parent) {
        const px = parent.x + parent.width / 2;
        const py = parent.y + parent.height;
        const cx = layoutNode.x + layoutNode.width / 2;
        const cy = layoutNode.y;
        edges.push({
          fromId: parent.id,
          toId: layoutNode.id,
          branchIndex: box.branchIndex,
          depth: box.depth,
          side: 'down',
          path: cubicVerticalPath(px, py, cx, cy),
        });
      }

      if (box.children.length === 0) return;
      let totalW = 0;
      for (let i = 0; i < box.children.length; i++) {
        totalW += box.children[i]!.subtreeSize;
        if (i > 0) totalW += ORG_H_GAP;
      }
      let cursorX = centerX - totalW / 2;
      const childTopY = topY + box.height + ORG_V_GAP;
      for (const child of box.children) {
        placeOrg(child, cursorX + child.subtreeSize / 2, childTopY, layoutNode);
        cursorX += child.subtreeSize + ORG_H_GAP;
      }
    };
    placeOrg(rootBox, 0, 0, null);
  } else {
    // Horizontal layouts: 'logical' (all right) or 'mindmap' (balanced left & right)
    computeHorizontalSubtreeHeight(rootBox);

    const rightBranches: BoxMetrics[] = [];
    const leftBranches: BoxMetrics[] = [];

    if (layout === 'logical' || rootBox.children.length <= 2) {
      rightBranches.push(...rootBox.children);
    } else {
      // Balance left and right sides by subtree height while preserving logical order within each side.
      const half = Math.ceil(rootBox.children.length / 2);
      for (let i = 0; i < rootBox.children.length; i++) {
        if (i < half) rightBranches.push(rootBox.children[i]!);
        else leftBranches.push(rootBox.children[i]!);
      }
    }

    const rootNode = toLayoutNode(
      rootBox,
      -rootBox.width / 2,
      -rootBox.height / 2,
      'center',
      null,
    );
    nodes.push(rootNode);

    const placeHorizontalBranch = (
      box: BoxMetrics,
      parent: LayoutNode,
      side: 'left' | 'right',
      centerY: number,
    ) => {
      const gap = box.depth === 1 ? H_GAP + 8 : H_GAP;
      const x =
        side === 'right'
          ? parent.x + parent.width + gap
          : parent.x - gap - box.width;
      const y = centerY - box.height / 2;
      const layoutNode = toLayoutNode(box, x, y, side, parent.id);
      nodes.push(layoutNode);

      const parentAnchorX = side === 'right' ? parent.x + parent.width : parent.x;
      const parentAnchorY =
        parent.depth >= 2 ? parent.y + parent.height - 2 : parent.y + parent.height / 2;
      const childAnchorX = side === 'right' ? layoutNode.x : layoutNode.x + layoutNode.width;
      const childAnchorY =
        layoutNode.depth >= 2
          ? layoutNode.y + layoutNode.height - 2
          : layoutNode.y + layoutNode.height / 2;

      edges.push({
        fromId: parent.id,
        toId: layoutNode.id,
        branchIndex: box.branchIndex,
        depth: box.depth,
        side,
        path: cubicHorizontalPath(parentAnchorX, parentAnchorY, childAnchorX, childAnchorY),
      });

      if (box.children.length === 0) return;
      let totalH = 0;
      for (let i = 0; i < box.children.length; i++) {
        totalH += box.children[i]!.subtreeSize;
        if (i > 0) totalH += V_GAP;
      }
      let cursorY = centerY - totalH / 2;
      for (const child of box.children) {
        placeHorizontalBranch(child, layoutNode, side, cursorY + child.subtreeSize / 2);
        cursorY += child.subtreeSize + V_GAP;
      }
    };

    const placeSideGroup = (branches: BoxMetrics[], side: 'left' | 'right') => {
      if (branches.length === 0) return;
      let totalH = 0;
      for (let i = 0; i < branches.length; i++) {
        totalH += branches[i]!.subtreeSize;
        if (i > 0) totalH += V_GAP + 6;
      }
      let cursorY = -totalH / 2;
      for (const branch of branches) {
        placeHorizontalBranch(branch, rootNode, side, cursorY + branch.subtreeSize / 2);
        cursorY += branch.subtreeSize + V_GAP + 6;
      }
    };

    placeSideGroup(rightBranches, 'right');
    placeSideGroup(leftBranches, 'left');
  }

  // Normalize coordinates so everything fits neatly inside [padding, width - padding]
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const n of nodes) {
    const extraSide = n.hasChildren ? 24 : 0;
    const nx1 = n.x - (n.side === 'left' ? extraSide : 0);
    const nx2 = n.x + n.width + (n.side !== 'left' ? extraSide : 0);
    const ny1 = n.y;
    const ny2 = n.y + n.height + (n.side === 'down' && n.hasChildren ? 20 : 0);
    if (nx1 < minX) minX = nx1;
    if (ny1 < minY) minY = ny1;
    if (nx2 > maxX) maxX = nx2;
    if (ny2 > maxY) maxY = ny2;
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 200;
    maxY = 80;
  }

  const shiftX = padding - minX;
  const shiftY = padding - minY;
  for (const n of nodes) {
    n.x += shiftX;
    n.y += shiftY;
  }
  for (const e of edges) {
    // Re-shift edge SVG path numbers cleanly
    e.path = shiftPath(e.path, shiftX, shiftY);
  }

  const width = Math.ceil(maxX - minX + padding * 2);
  const height = Math.ceil(maxY - minY + padding * 2);

  return {
    nodes,
    edges,
    width,
    height,
    minX: 0,
    minY: 0,
    maxX: width,
    maxY: height,
    nodeCount: nodes.length,
  };
}

function shiftPath(path: string, dx: number, dy: number): string {
  // Path format: "M x1 y1 C cx1 cy1, cx2 cy2, x2 y2"
  return path.replace(
    /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g,
    (_m, xStr: string, yStr: string) =>
      `${(Number(xStr) + dx).toFixed(1)} ${(Number(yStr) + dy).toFixed(1)}`,
  );
}
