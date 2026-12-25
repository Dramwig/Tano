import type { LayoutEdge, LayoutNode } from '../graph-layout';
import { nodeRadius } from '../graph-layout';

export interface GraphCamera {
  x: number;
  y: number;
  k: number;
}

export interface GraphTheme {
  paper: string;
  edge: string;
  node: string;
  orphan: string;
  accent: string;
  label: string;
  fontFamily: string;
}

export const defaultGraphTheme: GraphTheme = Object.freeze({
  paper: '#ffffff',
  edge: '#c5ccd1',
  node: '#626971',
  orphan: '#b2b8be',
  accent: '#2e7d5b',
  label: '#5c646c',
  fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
});

export interface GraphRenderScene {
  nodes: readonly LayoutNode[];
  edges: readonly LayoutEdge[];
  /** Node indices sorted by degree descending for hub-prioritized label placement. */
  degreeOrder: Int32Array;
  /** Compact world-space coordinate & radius buffers for fast culling and picking. */
  nodeX: Float32Array;
  nodeY: Float32Array;
  nodeR: Float32Array;
  nodeDegree: Int32Array;
  /** Edge endpoint indices into the node arrays. */
  edgeSource: Int32Array;
  edgeTarget: Int32Array;
  /** Optional CSR adjacency buffers for O(degree) overlay edge & neighbour rendering. */
  adjOffsets?: Int32Array;
  adjNeighbors?: Int32Array;
  /** Optional pre-truncated labels and per-fontSize cached widths to avoid per-frame measureText. */
  truncatedLabels?: readonly string[];
  labelWidths?: Float32Array;
  /** Index of spotlight-focused node (selected/pinned), or -1 if none. */
  highlightedIndex: number;
  /** 0..1 smooth blend factor for spotlight dimming (defaults to 1 when highlightedIndex >= 0). */
  focusStrength?: number;
  /** Optional outgoing focused node index during A -> B focus cross-fade, or -1. */
  prevHighlightedIndex?: number;
  /** 0..1 remaining strength of the outgoing focused node during cross-fade. */
  prevFocusStrength?: number;
  /** Index of lightly hovered node (no background dimming), or -1 if none. */
  hoveredIndex?: number;
  /** 0..1 smooth blend factor for hover color/halo/edge fade (defaults to 1 when hoveredIndex >= 0). */
  hoverStrength?: number;
  /** Optional outgoing hovered node index during hover cross-fade, or -1. */
  prevHoveredIndex?: number;
  /** 0..1 remaining strength of the outgoing hovered node during fade-out. */
  prevHoverStrength?: number;
  /** Bitset (1 = focused or neighbour, 0 = other) when highlightedIndex >= 0. */
  neighbourMask: Uint8Array;
  width: number;
  height: number;
  dpr: number;
  camera: GraphCamera;
  theme: GraphTheme;
  interacting: boolean;
  /** True while force simulation is actively ticking; used to trim heavy text outlines in motion. */
  settling?: boolean;
}

export type GraphCanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const LABEL_FADE_START = 0.85;
const LABEL_FADE_END = 0.45;
const MAX_GENERAL_LABELS = 110;
const MAX_NEIGHBOUR_LABELS = 36;
const MAX_LABEL_CHARS = 28;
const TWO_PI = Math.PI * 2;

export function labelFontSizeForZoom(k: number): number {
  return Math.round(Math.max(11, Math.min(13.5, 12 * Math.sqrt(Math.max(0.85, Math.min(k, 1.4))))));
}

export function labelOpacityForZoom(k: number): number {
  const t = (k - LABEL_FADE_END) / (LABEL_FADE_START - LABEL_FADE_END);
  return Math.round(Math.max(0, Math.min(1, t)) * 100) / 100;
}

export function truncateLabel(label: string): string {
  if (label.length <= MAX_LABEL_CHARS) return label;
  const chars = [...label];
  return chars.length > MAX_LABEL_CHARS ? `${chars.slice(0, MAX_LABEL_CHARS - 1).join('')}…` : label;
}

/**
 * Fast hit-testing against compact Float32Array coordinate buffers.
 * Returns the index of the closest node under the pointer in world space, or -1.
 */
export function pickNodeIndex(
  nodeX: Float32Array,
  nodeY: Float32Array,
  nodeR: Float32Array,
  nodeDegree: Int32Array,
  worldX: number,
  worldY: number,
  k: number,
  highlightedIndex: number,
): number {
  const count = nodeX.length;
  if (!count) return -1;
  // Keep nodes clickable at far zoom without oversized overlapping hit targets in dense clusters.
  const safeK = Math.max(0.08, k);
  const minWorldHit = Math.min(20, 6.5 / safeK);
  const worldPad = Math.min(5, 3.5 / Math.max(0.25, k));
  let best = -1;
  let bestScore = Infinity;
  let bestPriority = -1;

  for (let i = 0; i < count; i++) {
    const r = Math.max(nodeR[i] + worldPad, minWorldHit);
    const dx = worldX - nodeX[i];
    if (dx > r || dx < -r) continue;
    const dy = worldY - nodeY[i];
    if (dy > r || dy < -r) continue;
    const distSq = dx * dx + dy * dy;
    if (distSq > r * r) continue;
    // Prefer the node genuinely closest to the pointer, with a mild bias for the focused node.
    const priority = i === highlightedIndex ? 2 : nodeDegree[i] > 0 ? 1 : 0;
    const score = i === highlightedIndex ? distSq * 0.72 : nodeDegree[i] > 0 ? distSq * 0.94 : distSq;
    if (
      best === -1 ||
      score < bestScore ||
      (score === bestScore && priority > bestPriority)
    ) {
      best = i;
      bestScore = score;
      bestPriority = priority;
    }
  }
  return best;
}

interface PlacedLabel {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function overlapsAny(box: PlacedLabel, placed: PlacedLabel[]): boolean {
  for (let i = 0; i < placed.length; i++) {
    const other = placed[i];
    if (box.x1 < other.x2 && box.x2 > other.x1 && box.y1 < other.y2 && box.y2 > other.y1) {
      return true;
    }
  }
  return false;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

type RgbaTuple = readonly [number, number, number, number];
const parsedColorCache = new Map<string, RgbaTuple | null>();

function parseCssColor(input: string): RgbaTuple | null {
  const cached = parsedColorCache.get(input);
  if (cached !== undefined) return cached;

  const trimmed = input.trim();
  let parsed: RgbaTuple | null = null;
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
        parsed = [r, g, b, a];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
        parsed = [r, g, b, a];
      }
    }
  } else {
    const match = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
      trimmed,
    );
    if (match) {
      const r = Number(match[1]);
      const g = Number(match[2]);
      const b = Number(match[3]);
      let a = 1;
      if (match[4] !== undefined) {
        a = match[4].endsWith('%') ? Number(match[4].slice(0, -1)) / 100 : Number(match[4]);
      }
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b) && !Number.isNaN(a)) {
        parsed = [r, g, b, Math.max(0, Math.min(1, a))];
      }
    }
  }

  if (parsedColorCache.size > 64) parsedColorCache.clear();
  parsedColorCache.set(input, parsed);
  return parsed;
}

export function lerpColor(from: string, to: string, t: number): string {
  if (t <= 0.001 || from === to) return from;
  if (t >= 0.999) return to;
  const a = parseCssColor(from);
  const b = parseCssColor(to);
  if (!a || !b) return t >= 0.5 ? to : from;
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  const alpha = a[3] + (b[3] - a[3]) * t;
  return alpha >= 0.999
    ? `rgb(${r},${g},${bl})`
    : `rgba(${r},${g},${bl},${Math.round(alpha * 1000) / 1000})`;
}

function computeBaseEdgeStyle(edgeCount: number, k: number): { baseEdgeAlpha: number; baseLineWidth: number } {
  let baseEdgeAlpha = 1;
  if (edgeCount > 250) {
    const density = Math.min(1, (edgeCount - 250) / 2200);
    const zoomRestore = Math.max(0, Math.min(1, (k - 0.5) / 0.8));
    baseEdgeAlpha = 1 - density * (0.64 - 0.42 * zoomRestore);
  }
  const baseLineWidth = edgeCount > 900 && k < 0.45 ? 0.75 : 1;
  return { baseEdgeAlpha, baseLineWidth };
}

function getLabelText(scene: GraphRenderScene, index: number): string {
  return scene.truncatedLabels ? scene.truncatedLabels[index] : truncateLabel(scene.nodes[index].label);
}

function getLabelWidth(ctx: GraphCanvasContext, scene: GraphRenderScene, index: number, text: string): number {
  const cache = scene.labelWidths;
  if (cache && index < cache.length) {
    const cached = cache[index];
    if (cached > 0) return cached;
    const measured = ctx.measureText(text).width;
    cache[index] = measured > 0 ? measured : 0.1;
    return measured;
  }
  return ctx.measureText(text).width;
}

function drawIncidentEdges(
  ctx: GraphCanvasContext,
  scene: GraphRenderScene,
  centerIndex: number,
  cx: number,
  cy: number,
  k: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  strokeStyle: string,
  lineWidth: number,
  alpha: number,
): void {
  const { nodeX, nodeY, adjOffsets, adjNeighbors, edgeSource, edgeTarget } = scene;
  const x1 = nodeX[centerIndex];
  const y1 = nodeY[centerIndex];
  const sx1 = cx + x1 * k;
  const sy1 = cy + y1 * k;

  ctx.lineCap = 'butt';
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.globalAlpha = alpha;
  ctx.beginPath();

  let drewAny = false;
  if (adjOffsets && adjNeighbors && centerIndex + 1 < adjOffsets.length) {
    const start = adjOffsets[centerIndex];
    const end = adjOffsets[centerIndex + 1];
    for (let p = start; p < end; p++) {
      const nb = adjNeighbors[p];
      const x2 = nodeX[nb];
      const y2 = nodeY[nb];
      if (
        (x1 < minX && x2 < minX) ||
        (x1 > maxX && x2 > maxX) ||
        (y1 < minY && y2 < minY) ||
        (y1 > maxY && y2 > maxY)
      ) {
        continue;
      }
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(cx + x2 * k, cy + y2 * k);
      drewAny = true;
    }
  } else {
    const edgeCount = edgeSource.length;
    for (let i = 0; i < edgeCount; i++) {
      const s = edgeSource[i];
      const t = edgeTarget[i];
      if (s !== centerIndex && t !== centerIndex) continue;
      const ex1 = nodeX[s];
      const ey1 = nodeY[s];
      const ex2 = nodeX[t];
      const ey2 = nodeY[t];
      if (
        (ex1 < minX && ex2 < minX) ||
        (ex1 > maxX && ex2 > maxX) ||
        (ey1 < minY && ey2 < minY) ||
        (ey1 > maxY && ey2 > maxY)
      ) {
        continue;
      }
      ctx.moveTo(cx + ex1 * k, cy + ey1 * k);
      ctx.lineTo(cx + ex2 * k, cy + ey2 * k);
      drewAny = true;
    }
  }
  if (drewAny) ctx.stroke();
}

function drawFocusedNodeShape(
  ctx: GraphCanvasContext,
  hsx: number,
  hsy: number,
  hr: number,
  k: number,
  focusBlend: number,
  baseColor: string,
  accent: string,
  dotAlpha = 1,
): void {
  ctx.fillStyle = accent;
  ctx.globalAlpha = 0.14 * focusBlend;
  ctx.beginPath();
  ctx.arc(hsx, hsy, hr + Math.max(4.5, 5.5 * k), 0, TWO_PI);
  ctx.fill();

  const ringInner = hr + Math.max(1.8, 2.2 * k);
  const ringOuter = ringInner + 1.35;
  ctx.globalAlpha = 0.42 * focusBlend;
  ctx.beginPath();
  ctx.arc(hsx, hsy, ringOuter, 0, TWO_PI, false);
  ctx.moveTo(hsx + ringInner, hsy);
  ctx.arc(hsx, hsy, ringInner, TWO_PI, 0, true);
  ctx.fill();

  ctx.fillStyle = lerpColor(baseColor, accent, focusBlend);
  ctx.globalAlpha = dotAlpha;
  ctx.beginPath();
  ctx.arc(hsx, hsy, hr, 0, TWO_PI);
  ctx.fill();
}

function drawHoveredNodeShape(
  ctx: GraphCanvasContext,
  sx: number,
  sy: number,
  r: number,
  k: number,
  fill: string,
  dotAlpha: number,
  accent: string,
  haloAlpha: number,
): void {
  ctx.fillStyle = accent;
  ctx.globalAlpha = haloAlpha;
  ctx.beginPath();
  ctx.arc(sx, sy, r + Math.max(3.5, 4.5 * k), 0, TWO_PI);
  ctx.fill();

  ctx.fillStyle = fill;
  ctx.globalAlpha = dotAlpha;
  ctx.beginPath();
  ctx.arc(sx, sy, r, 0, TWO_PI);
  ctx.fill();
}

/**
 * Render only the static, unhighlighted base graph (edges, nodes, and general labels)
 * into an offscreen cache surface so subsequent hover & focus-fade frames composite
 * in sub-millisecond time via drawImage + O(degree) overlay.
 */
export function renderBaseGraphLayer(ctx: GraphCanvasContext, scene: GraphRenderScene): void {
  renderGraphScene(ctx, {
    ...scene,
    highlightedIndex: -1,
    focusStrength: 0,
    prevHighlightedIndex: -1,
    prevFocusStrength: 0,
    hoveredIndex: -1,
    hoverStrength: 0,
    prevHoveredIndex: -1,
    prevHoverStrength: 0,
    interacting: false,
    settling: false,
  });
}

/**
 * Composite the dynamic hover / focus spotlight overlay on top of a pre-rendered
 * base canvas. Runs in O(degree) with smooth color & opacity transitions (including
 * focus A -> B cross-fades) so interactions stay 60-120fps on large graphs.
 */
export function renderGraphOverlay(
  ctx: GraphCanvasContext,
  baseSurface: CanvasImageSource,
  scene: GraphRenderScene,
): void {
  const {
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    adjOffsets,
    adjNeighbors,
    degreeOrder,
    highlightedIndex,
    neighbourMask,
    width,
    height,
    dpr,
    camera,
    theme,
  } = scene;

  if (width <= 0 || height <= 0) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const nodeCount = nodeX.length;
  if (!nodeCount) return;

  const hasFocusNode = highlightedIndex >= 0 && highlightedIndex < nodeCount;
  const focusBlend = hasFocusNode ? Math.max(0, Math.min(1, scene.focusStrength ?? 1)) : 0;
  const hasFocus = hasFocusNode && focusBlend > 0.001;

  const rawPrevFocus = scene.prevHighlightedIndex ?? -1;
  const hasPrevFocusNode = rawPrevFocus >= 0 && rawPrevFocus < nodeCount && rawPrevFocus !== highlightedIndex;
  const prevFocusBlend = hasPrevFocusNode ? Math.max(0, Math.min(1, scene.prevFocusStrength ?? 0)) : 0;
  const hasPrevFocus = hasPrevFocusNode && prevFocusBlend > 0.001;
  const bgFocusBlend = Math.min(1, focusBlend + prevFocusBlend);
  const hasAnyFocus = bgFocusBlend > 0.001;

  const rawHover = scene.hoveredIndex ?? -1;
  const hasHoverNode = rawHover >= 0 && rawHover < nodeCount;
  const hoverBlend = hasHoverNode ? Math.max(0, Math.min(1, scene.hoverStrength ?? 1)) : 0;
  const hasHover = hasHoverNode && hoverBlend > 0.001;

  const rawPrevHover = scene.prevHoveredIndex ?? -1;
  const hasPrevHoverNode = rawPrevHover >= 0 && rawPrevHover < nodeCount && rawPrevHover !== rawHover;
  const prevHoverBlend = hasPrevHoverNode ? Math.max(0, Math.min(1, scene.prevHoverStrength ?? 0)) : 0;
  const hasPrevHover = hasPrevHoverNode && prevHoverBlend > 0.001;

  // 1. Blit cached base graph in one 1:1 physical-pixel GPU texture copy (zero fractional-DPI blur).
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = hasAnyFocus ? lerp(1, 0.26, bgFocusBlend) : 1;
  ctx.drawImage(baseSurface, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (!hasAnyFocus && !hasHover && !hasPrevHover) {
    ctx.globalAlpha = 1;
    return;
  }

  const k = camera.k;
  const cx = width / 2 + camera.x;
  const cy = height / 2 + camera.y;
  const padWorld = 48 / Math.max(0.08, k);
  const minX = (0 - cx) / k - padWorld;
  const maxX = (width - cx) / k + padWorld;
  const minY = (0 - cy) / k - padWorld;
  const maxY = (height - cy) / k + padWorld;

  const minOrphanR = nodeCount > 800 ? 1.15 : 1.4;
  const minConnectedR = nodeCount > 800 ? 1.7 : 2.1;
  const { baseLineWidth } = computeBaseEdgeStyle(edgeSource.length, k);

  const drawFocusSlot = (centerIdx: number, blend: number, useMaskFallback: boolean) => {
    drawIncidentEdges(
      ctx,
      scene,
      centerIdx,
      cx,
      cy,
      k,
      minX,
      maxX,
      minY,
      maxY,
      lerpColor(theme.edge, theme.accent, blend),
      lerp(baseLineWidth, 1.7, blend),
      blend,
    );

    ctx.fillStyle = theme.node;
    ctx.globalAlpha = blend;
    ctx.beginPath();
    if (adjOffsets && adjNeighbors && centerIdx + 1 < adjOffsets.length) {
      const start = adjOffsets[centerIdx];
      const end = adjOffsets[centerIdx + 1];
      for (let p = start; p < end; p++) {
        const nb = adjNeighbors[p];
        const wx = nodeX[nb];
        const wy = nodeY[nb];
        if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
        const sx = cx + wx * k;
        const sy = cy + wy * k;
        const r = Math.max(minConnectedR + 0.5 * blend, nodeR[nb] * k);
        ctx.moveTo(sx + r, sy);
        ctx.arc(sx, sy, r, 0, TWO_PI);
      }
    } else if (useMaskFallback) {
      for (let i = 0; i < nodeCount; i++) {
        if (!neighbourMask[i] || i === centerIdx) continue;
        const wx = nodeX[i];
        const wy = nodeY[i];
        if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
        const sx = cx + wx * k;
        const sy = cy + wy * k;
        const r = Math.max(minConnectedR + 0.5 * blend, nodeR[i] * k);
        ctx.moveTo(sx + r, sy);
        ctx.arc(sx, sy, r, 0, TWO_PI);
      }
    }
    ctx.fill();

    const hwx = nodeX[centerIdx];
    const hwy = nodeY[centerIdx];
    if (hwx >= minX && hwx <= maxX && hwy >= minY && hwy <= maxY) {
      const isConnected = nodeDegree[centerIdx] > 0;
      const baseMin = isConnected ? minConnectedR : minOrphanR;
      const hr = Math.max(baseMin + 1.2 * blend, nodeR[centerIdx] * k);
      drawFocusedNodeShape(
        ctx,
        cx + hwx * k,
        cy + hwy * k,
        hr,
        k,
        blend,
        isConnected ? theme.node : theme.orphan,
        theme.accent,
        blend,
      );
    }
  };

  const drawHoverSlot = (hIdx: number, hBlend: number) => {
    const isFocusedCenter = hasFocus && hIdx === highlightedIndex;
    if (isFocusedCenter) return;
    const isConnected = nodeDegree[hIdx] > 0;
    const baseMin = isConnected ? minConnectedR : minOrphanR;
    const baseColor = isConnected ? theme.node : theme.orphan;

    if (!hasAnyFocus) {
      drawIncidentEdges(
        ctx,
        scene,
        hIdx,
        cx,
        cy,
        k,
        minX,
        maxX,
        minY,
        maxY,
        lerpColor(theme.edge, theme.accent, hBlend),
        lerp(baseLineWidth, Math.max(baseLineWidth, 1.35), hBlend),
        0.52 * hBlend,
      );
      const hwx = nodeX[hIdx];
      const hwy = nodeY[hIdx];
      if (hwx >= minX && hwx <= maxX && hwy >= minY && hwy <= maxY) {
        const hr = Math.max(baseMin + 1.0 * hBlend, nodeR[hIdx] * k);
        drawHoveredNodeShape(
          ctx,
          cx + hwx * k,
          cy + hwy * k,
          hr,
          k,
          lerpColor(baseColor, theme.accent, hBlend),
          hBlend,
          theme.accent,
          0.13 * hBlend,
        );
      }
    } else {
      const swx = nodeX[hIdx];
      const swy = nodeY[hIdx];
      if (swx >= minX && swx <= maxX && swy >= minY && swy <= maxY) {
        const sr = Math.max(baseMin + 0.8 * hBlend, nodeR[hIdx] * k);
        const targetFill = hasFocus && neighbourMask[hIdx] ? theme.accent : theme.node;
        drawHoveredNodeShape(
          ctx,
          cx + swx * k,
          cy + swy * k,
          sr,
          k,
          lerpColor(baseColor, targetFill, hBlend),
          0.92 * hBlend,
          theme.accent,
          0.16 * hBlend,
        );
      }
    }
  };

  // 2. Dynamic O(degree) edges & nodes (outgoing slots first so incoming slots layer cleanly on top).
  if (hasPrevFocus) drawFocusSlot(rawPrevFocus, prevFocusBlend, false);
  if (hasFocus) drawFocusSlot(highlightedIndex, focusBlend, true);
  if (hasPrevHover) drawHoverSlot(rawPrevHover, prevHoverBlend);
  if (hasHover) drawHoverSlot(rawHover, hoverBlend);

  // 3. Crisp overlay labels with smooth opacity & color transitions.
  const fontSize = labelFontSizeForZoom(k);
  ctx.font = `500 ${fontSize}px ${theme.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = theme.paper;
  ctx.lineWidth = 3.5;

  const placed: PlacedLabel[] = [];
  const tryDrawLabel = (index: number, color: string, alpha: number, force = false): boolean => {
    if (alpha <= 0.02) return false;
    const wx = nodeX[index];
    const wy = nodeY[index];
    if (wx < minX || wx > maxX || wy < minY || wy > maxY) return false;
    const sx = cx + wx * k;
    const sy = cy + wy * k;
    const r = Math.max(nodeDegree[index] > 0 ? minConnectedR : minOrphanR, nodeR[index] * k);
    const ly = sy + r + 5;
    if (ly < -20 || ly > height + 10 || sx < -120 || sx > width + 120) return false;
    const text = getLabelText(scene, index);
    const measured = getLabelWidth(ctx, scene, index, text);
    const box: PlacedLabel = {
      x1: sx - measured / 2 - 5,
      y1: ly - 2,
      x2: sx + measured / 2 + 5,
      y2: ly + fontSize + 3,
    };
    if (!force && overlapsAny(box, placed)) return false;
    placed.push(box);
    ctx.globalAlpha = alpha;
    ctx.strokeText(text, sx, ly);
    ctx.fillStyle = color;
    ctx.fillText(text, sx, ly);
    return true;
  };

  const hasSeparateHover = hasHover && (!hasFocus || rawHover !== highlightedIndex);
  const drawFocusLabels = (centerIdx: number, blend: number, useMaskFallback: boolean, forceCenter: boolean) => {
    if (blend <= 0.02) return;
    tryDrawLabel(centerIdx, lerpColor(theme.label, theme.accent, blend), blend, forceCenter);
    if (forceCenter && hasSeparateHover) {
      tryDrawLabel(rawHover, lerpColor(theme.label, theme.accent, hoverBlend), 0.96 * hoverBlend, true);
    }
    let neighbourLabels = 0;
    if (adjOffsets && adjNeighbors && centerIdx + 1 < adjOffsets.length) {
      const start = adjOffsets[centerIdx];
      const end = adjOffsets[centerIdx + 1];
      for (let p = start; p < end && neighbourLabels < MAX_NEIGHBOUR_LABELS; p++) {
        const nb = adjNeighbors[p];
        if (forceCenter && hasSeparateHover && nb === rawHover) continue;
        if (tryDrawLabel(nb, theme.label, blend, false)) neighbourLabels++;
      }
    } else if (useMaskFallback) {
      for (let p = 0; p < degreeOrder.length && neighbourLabels < MAX_NEIGHBOUR_LABELS; p++) {
        const idx = degreeOrder[p];
        if (idx === centerIdx || !neighbourMask[idx]) continue;
        if (forceCenter && hasSeparateHover && idx === rawHover) continue;
        if (tryDrawLabel(idx, theme.label, blend, false)) neighbourLabels++;
      }
    }
  };

  if (hasFocus) {
    drawFocusLabels(highlightedIndex, focusBlend, true, true);
  }
  if (hasPrevFocus) {
    drawFocusLabels(rawPrevFocus, prevFocusBlend, false, !hasFocus);
  }
  if (!hasFocus && hasHover) {
    tryDrawLabel(rawHover, lerpColor(theme.label, theme.accent, hoverBlend), hoverBlend, true);
  }
  if (hasPrevHover && (!hasFocus || rawPrevHover !== highlightedIndex)) {
    tryDrawLabel(rawPrevHover, lerpColor(theme.label, theme.accent, prevHoverBlend), prevHoverBlend, false);
  }

  ctx.globalAlpha = 1;
}

/**
 * Render the relation graph onto a 2D canvas (main-thread or OffscreenCanvas in Worker).
 * Uses frustum culling, batched path calls, adaptive dense-edge opacity, cached text metrics,
 * and hub-prioritized non-overlapping labels to keep large graphs readable and 60fps.
 */
export function renderGraphScene(ctx: GraphCanvasContext, scene: GraphRenderScene): void {
  const {
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    edgeTarget,
    adjOffsets,
    adjNeighbors,
    degreeOrder,
    highlightedIndex,
    neighbourMask,
    width,
    height,
    dpr,
    camera,
    theme,
    interacting,
    settling,
  } = scene;

  if (width <= 0 || height <= 0) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const nodeCount = nodeX.length;
  if (!nodeCount) return;

  const k = camera.k;
  const cx = width / 2 + camera.x;
  const cy = height / 2 + camera.y;
  const padWorld = 48 / Math.max(0.08, k);
  const minX = (0 - cx) / k - padWorld;
  const maxX = (width - cx) / k + padWorld;
  const minY = (0 - cy) / k - padWorld;
  const maxY = (height - cy) / k + padWorld;

  const hasFocusNode = highlightedIndex >= 0 && highlightedIndex < nodeCount;
  const focusBlend = hasFocusNode ? Math.max(0, Math.min(1, scene.focusStrength ?? 1)) : 0;
  const hasFocus = hasFocusNode && focusBlend > 0.001;
  const rawHover = scene.hoveredIndex ?? -1;
  const hasHoverNode = rawHover >= 0 && rawHover < nodeCount;
  const hoverBlend = hasHoverNode ? Math.max(0, Math.min(1, scene.hoverStrength ?? 1)) : 0;
  const hasHover = hasHoverNode && hoverBlend > 0.001;
  const hasSeparateHover = hasHover && (!hasFocus || rawHover !== highlightedIndex);
  const edgeCount = edgeSource.length;

  // 1. Edges (batched into at most 2 draw calls: normal/dimmed + focused or hover accent).
  if (edgeCount > 0) {
    const { baseEdgeAlpha, baseLineWidth } = computeBaseEdgeStyle(edgeCount, k);
    // During rapid pan/zoom on extreme graphs, skip ultra-short sub-pixel edges.
    const minScreenEdgeSq = interacting && edgeCount > 3500 ? 6 : 0;
    const dimmedEdgeAlpha = edgeCount > 1500 ? 0.18 : 0.22;

    ctx.lineCap = 'butt';
    ctx.strokeStyle = theme.edge;
    ctx.lineWidth = baseLineWidth;
    ctx.globalAlpha = hasFocus ? lerp(baseEdgeAlpha, dimmedEdgeAlpha, focusBlend) : baseEdgeAlpha;
    ctx.beginPath();

    let hasHighlightedEdge = false;
    let hasHoveredEdge = false;
    for (let i = 0; i < edgeCount; i++) {
      const s = edgeSource[i];
      const t = edgeTarget[i];
      if (hasFocus && (s === highlightedIndex || t === highlightedIndex)) {
        hasHighlightedEdge = true;
        continue;
      }
      if (!hasFocus && hasHover && (s === rawHover || t === rawHover)) {
        hasHoveredEdge = true;
      }
      const x1 = nodeX[s];
      const y1 = nodeY[s];
      const x2 = nodeX[t];
      const y2 = nodeY[t];
      // Frustum AABB cull.
      if (
        (x1 < minX && x2 < minX) ||
        (x1 > maxX && x2 > maxX) ||
        (y1 < minY && y2 < minY) ||
        (y1 > maxY && y2 > maxY)
      ) {
        continue;
      }
      const sx1 = cx + x1 * k;
      const sy1 = cy + y1 * k;
      const sx2 = cx + x2 * k;
      const sy2 = cy + y2 * k;
      if (minScreenEdgeSq > 0) {
        const dx = sx2 - sx1;
        const dy = sy2 - sy1;
        if (dx * dx + dy * dy < minScreenEdgeSq) continue;
      }
      ctx.moveTo(sx1, sy1);
      ctx.lineTo(sx2, sy2);
    }
    ctx.stroke();

    if (hasFocus && hasHighlightedEdge) {
      drawIncidentEdges(
        ctx,
        scene,
        highlightedIndex,
        cx,
        cy,
        k,
        minX,
        maxX,
        minY,
        maxY,
        lerpColor(theme.edge, theme.accent, focusBlend),
        lerp(baseLineWidth, 1.7, focusBlend),
        lerp(baseEdgeAlpha, 1, focusBlend),
      );
    } else if (!hasFocus && hasHover && hasHoveredEdge) {
      // Lightweight hover preview: gently emphasize direct edges without dimming the rest of the graph.
      drawIncidentEdges(
        ctx,
        scene,
        rawHover,
        cx,
        cy,
        k,
        minX,
        maxX,
        minY,
        maxY,
        lerpColor(theme.edge, theme.accent, hoverBlend),
        lerp(baseLineWidth, Math.max(baseLineWidth, 1.35), hoverBlend),
        0.52 * hoverBlend,
      );
    }
  }

  // 2. Nodes (batched by visual bucket: orphans, regular connected, dimmed, neighbours, focused, hovered).
  const minOrphanR = nodeCount > 800 ? 1.15 : 1.4;
  const minConnectedR = nodeCount > 800 ? 1.7 : 2.1;
  const orphanDimAtFarZoom = nodeCount > 350 && k < 0.45 ? 0.72 : 1;

  if (!hasFocus) {
    // Orphan nodes batch.
    ctx.fillStyle = theme.orphan;
    ctx.globalAlpha = orphanDimAtFarZoom;
    ctx.beginPath();
    for (let i = 0; i < nodeCount; i++) {
      if (nodeDegree[i] !== 0) continue;
      const wx = nodeX[i];
      const wy = nodeY[i];
      if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
      const sx = cx + wx * k;
      const sy = cy + wy * k;
      const r = Math.max(minOrphanR, nodeR[i] * k);
      ctx.moveTo(sx + r, sy);
      ctx.arc(sx, sy, r, 0, TWO_PI);
    }
    ctx.fill();

    // Connected nodes batch.
    ctx.fillStyle = theme.node;
    ctx.globalAlpha = 1;
    ctx.beginPath();
    for (let i = 0; i < nodeCount; i++) {
      if (nodeDegree[i] === 0) continue;
      const wx = nodeX[i];
      const wy = nodeY[i];
      if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
      const sx = cx + wx * k;
      const sy = cy + wy * k;
      const r = Math.max(minConnectedR, nodeR[i] * k);
      ctx.moveTo(sx + r, sy);
      ctx.arc(sx, sy, r, 0, TWO_PI);
    }
    ctx.fill();

    // Lightweight hover cue: soft halo + accent dot without dimming any background nodes.
    if (hasHover) {
      const hwx = nodeX[rawHover];
      const hwy = nodeY[rawHover];
      if (hwx >= minX && hwx <= maxX && hwy >= minY && hwy <= maxY) {
        const isConnected = nodeDegree[rawHover] > 0;
        const baseMin = isConnected ? minConnectedR : minOrphanR;
        const hr = Math.max(baseMin + 1.0 * hoverBlend, nodeR[rawHover] * k);
        drawHoveredNodeShape(
          ctx,
          cx + hwx * k,
          cy + hwy * k,
          hr,
          k,
          lerpColor(isConnected ? theme.node : theme.orphan, theme.accent, hoverBlend),
          hoverBlend,
          theme.accent,
          0.13 * hoverBlend,
        );
      }
    }
  } else {
    // Dimmed orphan nodes (smoothly blended by focusBlend).
    ctx.fillStyle = theme.orphan;
    ctx.globalAlpha = lerp(orphanDimAtFarZoom, 0.26, focusBlend);
    ctx.beginPath();
    for (let i = 0; i < nodeCount; i++) {
      if (neighbourMask[i] || nodeDegree[i] !== 0) continue;
      const wx = nodeX[i];
      const wy = nodeY[i];
      if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
      const sx = cx + wx * k;
      const sy = cy + wy * k;
      const r = Math.max(minOrphanR, nodeR[i] * k);
      ctx.moveTo(sx + r, sy);
      ctx.arc(sx, sy, r, 0, TWO_PI);
    }
    ctx.fill();

    // Dimmed connected nodes (smoothly blended by focusBlend).
    ctx.fillStyle = theme.node;
    ctx.globalAlpha = lerp(1, 0.28, focusBlend);
    ctx.beginPath();
    for (let i = 0; i < nodeCount; i++) {
      if (neighbourMask[i] || nodeDegree[i] === 0) continue;
      const wx = nodeX[i];
      const wy = nodeY[i];
      if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
      const sx = cx + wx * k;
      const sy = cy + wy * k;
      const r = Math.max(minConnectedR, nodeR[i] * k);
      ctx.moveTo(sx + r, sy);
      ctx.arc(sx, sy, r, 0, TWO_PI);
    }
    ctx.fill();

    // Neighbour nodes.
    ctx.fillStyle = theme.node;
    ctx.globalAlpha = 1;
    ctx.beginPath();
    if (adjOffsets && adjNeighbors && highlightedIndex + 1 < adjOffsets.length) {
      const start = adjOffsets[highlightedIndex];
      const end = adjOffsets[highlightedIndex + 1];
      for (let p = start; p < end; p++) {
        const nb = adjNeighbors[p];
        const wx = nodeX[nb];
        const wy = nodeY[nb];
        if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
        const sx = cx + wx * k;
        const sy = cy + wy * k;
        const r = Math.max(minConnectedR + 0.5 * focusBlend, nodeR[nb] * k);
        ctx.moveTo(sx + r, sy);
        ctx.arc(sx, sy, r, 0, TWO_PI);
      }
    } else {
      for (let i = 0; i < nodeCount; i++) {
        if (!neighbourMask[i] || i === highlightedIndex) continue;
        const wx = nodeX[i];
        const wy = nodeY[i];
        if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
        const sx = cx + wx * k;
        const sy = cy + wy * k;
        const r = Math.max(minConnectedR + 0.5 * focusBlend, nodeR[i] * k);
        ctx.moveTo(sx + r, sy);
        ctx.arc(sx, sy, r, 0, TWO_PI);
      }
    }
    ctx.fill();

    // Focused node halo + pin ring + core dot with smooth color transition.
    const hwx = nodeX[highlightedIndex];
    const hwy = nodeY[highlightedIndex];
    if (hwx >= minX && hwx <= maxX && hwy >= minY && hwy <= maxY) {
      const isConnected = nodeDegree[highlightedIndex] > 0;
      const baseMin = isConnected ? minConnectedR : minOrphanR;
      const hr = Math.max(baseMin + 1.2 * focusBlend, nodeR[highlightedIndex] * k);
      drawFocusedNodeShape(
        ctx,
        cx + hwx * k,
        cy + hwy * k,
        hr,
        k,
        focusBlend,
        isConnected ? theme.node : theme.orphan,
        theme.accent,
      );
    }

    // Subtle hover indicator on another node while keeping the focused spotlight anchored.
    if (hasSeparateHover) {
      const swx = nodeX[rawHover];
      const swy = nodeY[rawHover];
      if (swx >= minX && swx <= maxX && swy >= minY && swy <= maxY) {
        const isConnected = nodeDegree[rawHover] > 0;
        const baseMin = isConnected ? minConnectedR : minOrphanR;
        const sr = Math.max(baseMin + 0.8 * hoverBlend, nodeR[rawHover] * k);
        drawHoveredNodeShape(
          ctx,
          cx + swx * k,
          cy + swy * k,
          sr,
          k,
          lerpColor(isConnected ? theme.node : theme.orphan, neighbourMask[rawHover] ? theme.accent : theme.node, hoverBlend),
          0.92 * hoverBlend,
          theme.accent,
          0.16 * hoverBlend,
        );
      }
    }
  }

  // 3. Crisp non-overlapping labels (LOD + degree priority + cached widths).
  const generalAlpha = labelOpacityForZoom(k);
  const drawGeneral = generalAlpha > 0 && !(interacting && nodeCount > 1500 && k < 0.75);
  if (!hasFocus && !hasHover && !drawGeneral) {
    ctx.globalAlpha = 1;
    return;
  }

  const fontSize = labelFontSizeForZoom(k);
  ctx.font = `500 ${fontSize}px ${theme.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = theme.paper;
  ctx.lineWidth = 3.5;
  // Skip expensive glyph-outline strokeText for dense general labels while actively panning/zooming/settling.
  const strokeGeneral = !((interacting || settling) && nodeCount > 350);

  const placed: PlacedLabel[] = [];
  const tryDrawLabel = (
    index: number,
    color: string,
    alpha: number,
    force = false,
    stroke = true,
  ): boolean => {
    const wx = nodeX[index];
    const wy = nodeY[index];
    if (wx < minX || wx > maxX || wy < minY || wy > maxY) return false;
    const sx = cx + wx * k;
    const sy = cy + wy * k;
    const r = Math.max(nodeDegree[index] > 0 ? minConnectedR : minOrphanR, nodeR[index] * k);
    const ly = sy + r + 5;
    if (ly < -20 || ly > height + 10 || sx < -120 || sx > width + 120) return false;
    const text = getLabelText(scene, index);
    const measured = getLabelWidth(ctx, scene, index, text);
    const box: PlacedLabel = {
      x1: sx - measured / 2 - 5,
      y1: ly - 2,
      x2: sx + measured / 2 + 5,
      y2: ly + fontSize + 3,
    };
    if (!force && overlapsAny(box, placed)) return false;
    placed.push(box);
    ctx.globalAlpha = alpha;
    if (stroke) ctx.strokeText(text, sx, ly);
    ctx.fillStyle = color;
    ctx.fillText(text, sx, ly);
    return true;
  };

  if (hasFocus) {
    const focusLabelAlpha = Math.max(generalAlpha, focusBlend);
    tryDrawLabel(highlightedIndex, lerpColor(theme.label, theme.accent, focusBlend), focusLabelAlpha, true, true);
    if (hasSeparateHover) {
      tryDrawLabel(rawHover, lerpColor(theme.label, theme.accent, hoverBlend), 0.96 * hoverBlend, true, true);
    }
    let neighbourLabels = 0;
    if (adjOffsets && adjNeighbors && highlightedIndex + 1 < adjOffsets.length) {
      const start = adjOffsets[highlightedIndex];
      const end = adjOffsets[highlightedIndex + 1];
      for (let p = start; p < end && neighbourLabels < MAX_NEIGHBOUR_LABELS; p++) {
        const nb = adjNeighbors[p];
        if (hasSeparateHover && nb === rawHover) continue;
        if (tryDrawLabel(nb, theme.label, focusLabelAlpha, false, true)) neighbourLabels++;
      }
    } else {
      for (let p = 0; p < degreeOrder.length && neighbourLabels < MAX_NEIGHBOUR_LABELS; p++) {
        const idx = degreeOrder[p];
        if (idx === highlightedIndex || !neighbourMask[idx]) continue;
        if (hasSeparateHover && idx === rawHover) continue;
        if (tryDrawLabel(idx, theme.label, focusLabelAlpha, false, true)) neighbourLabels++;
      }
    }
  } else if (hasHover) {
    tryDrawLabel(rawHover, lerpColor(theme.label, theme.accent, hoverBlend), Math.max(generalAlpha, hoverBlend), true, true);
  }

  if (drawGeneral) {
    const labelAlpha = hasFocus ? lerp(generalAlpha, generalAlpha * 0.22, focusBlend) : generalAlpha;
    if (labelAlpha >= 0.05) {
      let drawn = 0;
      let attempts = 0;
      const limit = nodeCount < 180 ? nodeCount : MAX_GENERAL_LABELS;
      const maxAttempts = Math.max(limit * 3, 280);
      for (let p = 0; p < degreeOrder.length && drawn < limit && attempts < maxAttempts; p++) {
        const idx = degreeOrder[p];
        if (hasFocus && neighbourMask[idx]) continue;
        if (hasHover && idx === rawHover) continue;
        const wx = nodeX[idx];
        const wy = nodeY[idx];
        if (wx < minX || wx > maxX || wy < minY || wy > maxY) continue;
        attempts++;
        if (tryDrawLabel(idx, theme.label, labelAlpha, false, strokeGeneral)) drawn++;
      }
    }
  }

  ctx.globalAlpha = 1;
}

export function syncNodeBuffers(
  nodes: readonly LayoutNode[],
  nodeX: Float32Array,
  nodeY: Float32Array,
  nodeR: Float32Array,
  nodeDegree: Int32Array,
): void {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    nodeX[i] = node.x;
    nodeY[i] = node.y;
    nodeR[i] = nodeRadius(node);
    nodeDegree[i] = node.degree;
  }
}
