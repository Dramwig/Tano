import type { FileEntry, WorkspaceRelation } from '@tano.page/protocol';
import { documentLinks, type DocumentLink } from '@tano.page/editor/document-links';
import {
  buildDocumentGraph,
  type DocumentGraph,
  type GraphNode,
} from '@tano.page/workspace/documents/document-graph';
import { createGraphLayout, graphPhysics, nodeRadius } from '../graph-layout';
import type { GraphPhysics, LayoutEdge, LayoutNode } from '../graph-layout';
import {
  defaultGraphTheme,
  labelFontSizeForZoom,
  pickNodeIndex,
  renderBaseGraphLayer,
  renderGraphOverlay,
  renderGraphScene,
  syncNodeBuffers,
  truncateLabel,
  type GraphCamera,
  type GraphCanvasContext,
  type GraphRenderScene,
  type GraphTheme,
} from './graph-renderer';

export interface GraphHoverSnapshot {
  id: string;
  label: string;
  path: string;
  degree: number;
  neighbours: string[];
}

export interface GraphUiSnapshot {
  nodeCount: number;
  visibleNodeCount: number;
  edgeCount: number;
  orphanCount: number;
  camera: GraphCamera;
  hovered: GraphHoverSnapshot | null;
  focused: GraphHoverSnapshot | null;
  dragging: boolean;
  panning: boolean;
  zooming: boolean;
  settling: boolean;
  cursor: 'grab' | 'grabbing' | 'pointer';
}

export interface GraphContentUpdate {
  id: string;
  stamp: string;
  draft: string | undefined;
  content: string;
}

export interface GraphEngineCallbacks {
  onSnapshot: (snapshot: GraphUiSnapshot) => void;
  onOpenNode: (id: string) => void;
}

const MIN_ZOOM = 0.08;
const MAX_ZOOM = 4;
const TICK_BUDGET_MS = 12;
const INITIAL_WARMUP_BUDGET_MS = 160;
const HOVER_DWELL_MS = 32;
const HOVER_SWEEP_DWELL_MS = 75;
const HOVER_SWEEP_SPEED = 0.85; // px/ms (~850 px/s)
const DOUBLE_CLICK_MS = 360;
const DOUBLE_CLICK_DIST = 10;
const FOCUS_FADE_MS = 240;
const HOVER_FADE_IN_MS = 160;
const HOVER_FADE_OUT_MS = 150;

function graphSignature(graph: DocumentGraph, showOrphans: boolean): string {
  // Fast structural signature avoids allocating huge JSON strings for every node/edge.
  const parts: string[] = [showOrphans ? '1' : '0', String(graph.nodes.length), String(graph.edges.length)];
  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i];
    parts.push(`${n.id}\x1f${n.label}\x1f${n.path}\x1f${n.degree}`);
  }
  for (let i = 0; i < graph.edges.length; i++) {
    const e = graph.edges[i];
    parts.push(e.id);
  }
  return parts.join('\x1e');
}

export class GraphEngine {
  private ctx: GraphCanvasContext | null = null;
  private canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  private baseCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  private baseCtx: GraphCanvasContext | null = null;
  private baseCacheKey = '';
  private layoutRevision = 0;
  private themeRevision = 0;
  private orphanCount = 0;
  private width = 800;
  private height = 600;
  private dpr = 1;
  private visible = false;
  private theme: GraphTheme = { ...defaultGraphTheme };
  private physics: GraphPhysics = { ...graphPhysics };
  private showOrphans = true;

  private linkCache = new Map<string, { stamp: string; draft: string | undefined; links: DocumentLink[] }>();
  private fullGraph: DocumentGraph = { nodes: [], edges: [] };
  private signature = '';
  private layout: ReturnType<typeof createGraphLayout> | undefined;
  private hasFittedOnce = false;

  // Render buffers synced from layout.
  private nodeIndexById = new Map<string, number>();
  private adjacency = new Map<string, Set<string>>();
  private degreeOrder = new Int32Array(0);
  private adjOffsets = new Int32Array(0);
  private adjNeighbors = new Int32Array(0);
  private truncatedLabels: string[] = [];
  private labelWidths = new Float32Array(0);
  private labelWidthFontKey = '';
  private nodeX = new Float32Array(0);
  private nodeY = new Float32Array(0);
  private nodeR = new Float32Array(0);
  private nodeDegree = new Int32Array(0);
  private edgeSource = new Int32Array(0);
  private edgeTarget = new Int32Array(0);
  private neighbourMask = new Uint8Array(0);

  private camera: GraphCamera = { x: 0, y: 0, k: 1 };
  private hoveredId = '';
  private renderHoverId = '';
  private hoverStrength = 0;
  private prevHoverId = '';
  private prevHoverStrength = 0;
  private focusedId = '';
  private renderFocusId = '';
  private focusStrength = 0;
  private prevFocusId = '';
  private prevFocusStrength = 0;
  private animLastTime = 0;
  private reducedMotion = false;
  private pendingHoverId = '';
  private hoverTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPointerSample: { x: number; y: number; time: number } | undefined;
  private lastClick: { id: string; x: number; y: number; time: number } | undefined;
  private dragging = false;
  private panning = false;
  private zooming = false;
  private pendingZoom = 1;
  private pendingZoomAnchor = { x: 400, y: 300 };
  private zoomEndTimer: ReturnType<typeof setTimeout> | undefined;

  private gesture:
    | {
        pointerId: number;
        startX: number;
        startY: number;
        camX: number;
        camY: number;
        moved: boolean;
        nodeIndex: number;
        offsetX: number;
        offsetY: number;
      }
    | undefined;

  private frameHandle: number | ReturnType<typeof setTimeout> | undefined;
  private frameUsesRaf = false;
  private needsRender = false;
  private needsSimulation = false;
  private disposed = false;

  constructor(private callbacks: GraphEngineCallbacks) {}

  attachCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): void {
    this.canvas = canvas;
    try {
      this.ctx = canvas.getContext('2d') as GraphCanvasContext | null;
    } catch {
      this.ctx = null;
    }
    this.resizeCanvasSurface();
    this.scheduleFrame(true);
  }

  resize(width: number, height: number, dpr: number): void {
    const nextW = Math.max(1, Math.round(width));
    const nextH = Math.max(1, Math.round(height));
    const nextDpr = Math.max(1, Math.min(3, dpr || 1));
    if (nextW === this.width && nextH === this.height && nextDpr === this.dpr) return;
    this.width = nextW;
    this.height = nextH;
    this.dpr = nextDpr;
    this.resizeCanvasSurface();
    this.scheduleFrame(true);
  }

  setTheme(theme: Partial<GraphTheme>): void {
    this.theme = { ...this.theme, ...theme };
    this.themeRevision++;
    this.baseCacheKey = '';
    this.labelWidthFontKey = '';
    this.scheduleFrame(true);
  }

  setReducedMotion(reduced: boolean): void {
    if (this.reducedMotion === reduced) return;
    this.reducedMotion = reduced;
    if (reduced) {
      this.renderFocusId = this.focusedId;
      this.focusStrength = this.focusedId ? 1 : 0;
      this.prevFocusId = '';
      this.prevFocusStrength = 0;
      this.renderHoverId = this.hoveredId;
      this.hoverStrength = this.hoveredId ? 1 : 0;
      this.prevHoverId = '';
      this.prevHoverStrength = 0;
      this.animLastTime = 0;
      this.refreshNeighbourMask();
      this.scheduleFrame(true);
    }
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    if (!visible) {
      this.cancelGesture(false);
      this.stopLoop();
      this.clearHoverTimer();
      this.releaseBaseCanvas();
      this.hoveredId = '';
      this.renderHoverId = '';
      this.hoverStrength = 0;
      this.prevHoverId = '';
      this.prevHoverStrength = 0;
      this.focusedId = '';
      this.renderFocusId = '';
      this.focusStrength = 0;
      this.prevFocusId = '';
      this.prevFocusStrength = 0;
      this.animLastTime = 0;
      this.lastPointerSample = undefined;
      this.lastClick = undefined;
      this.zooming = false;
      clearTimeout(this.zoomEndTimer);
      this.emitSnapshot();
    } else {
      if (this.layout && this.layout.simulation.alpha() > this.layout.simulation.alphaMin()) {
        this.needsSimulation = true;
      }
      this.scheduleFrame(true);
    }
  }

  setPhysics(next: GraphPhysics): void {
    this.physics = { ...next };
    if (!this.layout) return;
    this.applyVisibleGraph(false, true);
  }

  setShowOrphans(show: boolean): void {
    if (this.showOrphans === show) return;
    this.showOrphans = show;
    if (!this.fullGraph.nodes.length) return;
    this.applyVisibleGraph(false, false);
  }

  clearCache(): void {
    this.linkCache.clear();
  }

  /**
   * Parse changed document contents in the engine (runs inside Worker when isolated)
   * and cache extracted links by file ID.
   */
  ingestContents(updates: readonly GraphContentUpdate[]): void {
    for (let i = 0; i < updates.length; i++) {
      const item = updates[i];
      const cached = this.linkCache.get(item.id);
      if (cached && cached.stamp === item.stamp && cached.draft === item.draft) continue;
      this.linkCache.set(item.id, {
        stamp: item.stamp,
        draft: item.draft,
        links: documentLinks(item.content),
      });
    }
  }

  removeCachedIds(ids: readonly string[]): void {
    for (const id of ids) this.linkCache.delete(id);
  }

  /**
   * Rebuild the document graph from the latest files & relations using cached parsed links.
   */
  commitGraph(files: FileEntry[], relations: readonly WorkspaceRelation[]): void {
    const validIds = new Set<string>();
    const linksMap = new Map<string, readonly DocumentLink[]>();
    for (let i = 0; i < files.length; i++) {
      const id = files[i].id;
      validIds.add(id);
      const cached = this.linkCache.get(id);
      if (cached) linksMap.set(id, cached.links);
    }
    for (const id of this.linkCache.keys()) {
      if (!validIds.has(id)) this.linkCache.delete(id);
    }
    this.fullGraph = buildDocumentGraph(files, linksMap, relations);
    let orphans = 0;
    for (let i = 0; i < this.fullGraph.nodes.length; i++) {
      if (this.fullGraph.nodes[i].degree === 0) orphans++;
    }
    this.orphanCount = orphans;
    this.applyVisibleGraph(!this.hasFittedOnce, false);
  }

  fit(): void {
    const all = this.layout?.nodes ?? [];
    if (!all.length) return;
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (let i = 0; i < all.length; i++) {
      const node = all[i];
      if (node.x - 70 < left) left = node.x - 70;
      if (node.x + 70 > right) right = node.x + 70;
      if (node.y - 25 < top) top = node.y - 25;
      if (node.y + 40 > bottom) bottom = node.y + 40;
    }
    this.camera.k = Math.max(
      MIN_ZOOM,
      Math.min(
        1.5,
        (this.width - 80) / Math.max(1, right - left),
        (this.height - 140) / Math.max(1, bottom - top),
      ),
    );
    this.camera.x = (-(left + right) / 2) * this.camera.k;
    this.camera.y = (-(top + bottom) / 2) * this.camera.k;
    this.hasFittedOnce = true;
    this.scheduleFrame(true);
    this.emitSnapshot();
  }

  zoom(factor: number, anchor?: { x: number; y: number }): void {
    if (this.gesture) return;
    const ax = anchor?.x ?? this.width / 2;
    const ay = anchor?.y ?? this.height / 2;
    const k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.camera.k * factor));
    const ratio = k / this.camera.k;
    this.camera.x = ax - this.width / 2 - (ax - this.width / 2 - this.camera.x) * ratio;
    this.camera.y = ay - this.height / 2 - (ay - this.height / 2 - this.camera.y) * ratio;
    this.camera.k = k;
    this.scheduleFrame(true);
    this.emitSnapshot();
  }

  panBy(dx: number, dy: number): void {
    this.camera.x += dx;
    this.camera.y += dy;
    this.scheduleFrame(true);
    this.emitSnapshot();
  }

  wheel(deltaY: number, deltaMode: number, localX: number, localY: number): void {
    const delta = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? this.height : 1);
    this.pendingZoom *= Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.002);
    this.pendingZoomAnchor = { x: localX, y: localY };
    this.clearHoverTimer();
    const hadHover = Boolean(this.hoveredId);
    if (hadHover) this.setHoveredId('');
    if (!this.zooming || hadHover) {
      this.zooming = true;
      this.emitSnapshot();
    }
    clearTimeout(this.zoomEndTimer);
    this.zoomEndTimer = setTimeout(() => {
      if (this.disposed) return;
      this.zooming = false;
      this.scheduleFrame(true);
      this.emitSnapshot();
    }, 120);
    this.scheduleFrame(true);
  }

  pointerDown(pointerId: number, localX: number, localY: number): boolean {
    if (this.gesture) return false;
    this.clearHoverTimer();
    const world = this.screenToWorld(localX, localY);
    const hit = this.pickAtWorld(world.x, world.y);
    const node = hit >= 0 ? this.layout?.nodes[hit] : undefined;
    this.gesture = {
      pointerId,
      startX: localX,
      startY: localY,
      camX: this.camera.x,
      camY: this.camera.y,
      moved: false,
      nodeIndex: hit,
      offsetX: node ? node.x - world.x : 0,
      offsetY: node ? node.y - world.y : 0,
    };
    const prevHover = this.hoveredId;
    if (node) {
      node.fx = node.x;
      node.fy = node.y;
      this.setHoveredId(node.id);
    } else {
      // Preserve focused spotlight on pointerDown so panning empty canvas does not drop selection.
      this.setHoveredId('');
    }
    // Avoid a redundant full redraw & Vue snapshot when pointerDown does not change visible state.
    if (this.hoveredId !== prevHover) {
      this.scheduleFrame(true);
      this.emitSnapshot();
    }
    return true;
  }

  pointerMove(pointerId: number, localX: number, localY: number, timestamp?: number): void {
    if (!this.gesture) {
      const now = timestamp !== undefined && timestamp > 0 ? timestamp : performance.now();
      let speed = 0;
      if (this.lastPointerSample) {
        const dt = now - this.lastPointerSample.time;
        if (dt > 0 && dt <= 180) {
          speed = Math.hypot(localX - this.lastPointerSample.x, localY - this.lastPointerSample.y) / dt;
        }
      }
      this.lastPointerSample = { x: localX, y: localY, time: now };
      if (this.zooming) {
        this.clearHoverTimer();
        return;
      }
      // Lightweight hover hit-testing with velocity-aware dwell filtering to prevent dense-cluster flicker.
      const world = this.screenToWorld(localX, localY);
      const hit = this.pickAtWorld(world.x, world.y);
      const nextId = hit >= 0 ? (this.layout?.nodes[hit]?.id ?? '') : '';
      this.scheduleHover(nextId, speed);
      return;
    }
    if (this.gesture.pointerId !== pointerId) return;
    const dx = localX - this.gesture.startX;
    const dy = localY - this.gesture.startY;
    if (!this.gesture.moved && Math.hypot(dx, dy) < 5) return;
    const node = this.gesture.nodeIndex >= 0 ? this.layout?.nodes[this.gesture.nodeIndex] : undefined;
    if (!this.gesture.moved && node && this.layout) {
      const large = this.layout.nodes.length > 200;
      const targetAlpha = large ? 0.12 : 0.16;
      this.layout.simulation
        .alpha(Math.max(this.layout.simulation.alpha(), targetAlpha))
        .alphaTarget(targetAlpha);
      this.needsSimulation = true;
    }
    this.gesture.moved = true;
    if (node) {
      this.dragging = true;
      const world = this.screenToWorld(localX, localY);
      node.x = node.fx = world.x + this.gesture.offsetX;
      node.y = node.fy = world.y + this.gesture.offsetY;
      this.nodeX[this.gesture.nodeIndex] = node.x;
      this.nodeY[this.gesture.nodeIndex] = node.y;
      this.layoutRevision++;
      this.scheduleFrame(true);
      this.emitSnapshot();
    } else {
      this.panning = true;
      this.camera.x = this.gesture.camX + dx;
      this.camera.y = this.gesture.camY + dy;
      this.scheduleFrame(true);
      this.emitSnapshot();
    }
  }

  pointerUp(pointerId: number, cancelled = false, modKey = false): void {
    if (!this.gesture || this.gesture.pointerId !== pointerId) return;
    const { nodeIndex, moved, startX, startY } = this.gesture;
    const node = nodeIndex >= 0 ? this.layout?.nodes[nodeIndex] : undefined;
    this.cancelGesture(false);

    if (cancelled || moved) {
      this.lastClick = undefined;
      if (cancelled || !node) this.setHoveredId('');
    } else if (node) {
      const now = performance.now();
      const isDoubleClick =
        this.lastClick !== undefined &&
        this.lastClick.id === node.id &&
        now - this.lastClick.time <= DOUBLE_CLICK_MS &&
        Math.hypot(startX - this.lastClick.x, startY - this.lastClick.y) <= DOUBLE_CLICK_DIST;

      this.setFocusedId(node.id);
      if (modKey || isDoubleClick) {
        this.lastClick = undefined;
        this.callbacks.onOpenNode(node.id);
      } else {
        this.lastClick = { id: node.id, x: startX, y: startY, time: now };
      }
    } else {
      // Clicking empty canvas clears spotlight focus.
      this.lastClick = undefined;
      this.setFocusedId('');
      this.setHoveredId('');
    }

    this.scheduleFrame(true);
    this.emitSnapshot();
  }

  pointerLeave(): void {
    if (this.gesture) return;
    this.clearHoverTimer();
    this.lastPointerSample = undefined;
    if (this.hoveredId) {
      this.setHoveredId('');
      this.scheduleFrame(true);
      this.emitSnapshot();
    }
  }

  cancelGesture(emit = true): void {
    const previous = this.gesture;
    this.gesture = undefined;
    this.dragging = false;
    this.panning = false;
    if (previous && previous.nodeIndex >= 0 && this.layout) {
      const node = this.layout.nodes[previous.nodeIndex];
      if (node) {
        node.fx = null;
        node.fy = null;
      }
    }
    if (this.layout) {
      this.layout.simulation.alphaTarget(0);
      if (this.layout.simulation.alpha() > this.layout.simulation.alphaMin()) {
        this.needsSimulation = true;
      }
    }
    if (emit) {
      this.scheduleFrame(true);
      this.emitSnapshot();
    }
  }

  focusNextNode(reverse = false): boolean {
    const nodes = this.layout?.nodes ?? [];
    if (!nodes.length) return false;
    const order = this.degreeOrder;
    const currentIndex = this.focusedId ? (this.nodeIndexById.get(this.focusedId) ?? -1) : -1;
    let pos = -1;
    if (currentIndex >= 0) {
      for (let i = 0; i < order.length; i++) {
        if (order[i] === currentIndex) {
          pos = i;
          break;
        }
      }
    }
    const nextPos = reverse
      ? pos <= 0
        ? order.length - 1
        : pos - 1
      : pos < 0 || pos >= order.length - 1
        ? 0
        : pos + 1;
    const nextNode = nodes[order[nextPos]];
    if (!nextNode) return false;
    this.setFocusedId(nextNode.id);
    this.scheduleFrame(true);
    this.emitSnapshot();
    return true;
  }

  setFocusedNode(id: string): void {
    if (id && !this.nodeIndexById.has(id)) return;
    this.setFocusedId(id);
    this.scheduleFrame(true);
    this.emitSnapshot();
  }

  openFocusedNode(): boolean {
    const target = this.focusedId || this.hoveredId;
    if (!target || !this.nodeIndexById.has(target)) return false;
    this.callbacks.onOpenNode(target);
    return true;
  }

  clearSelection(): void {
    this.cancelGesture(false);
    this.clearHoverTimer();
    this.lastClick = undefined;
    this.setHoveredId('');
    this.setFocusedId('');
    this.scheduleFrame(true);
    this.emitSnapshot();
  }

  /** Exposed for tests & inspection without leaking mutable arrays across worker boundaries. */
  getNodeScreenPosition(id: string): { x: number; y: number; worldX: number; worldY: number } | null {
    const idx = this.nodeIndexById.get(id);
    if (idx === undefined) return null;
    const wx = this.nodeX[idx];
    const wy = this.nodeY[idx];
    return {
      x: this.width / 2 + this.camera.x + wx * this.camera.k,
      y: this.height / 2 + this.camera.y + wy * this.camera.k,
      worldX: wx,
      worldY: wy,
    };
  }

  getNodeIds(): string[] {
    return (this.layout?.nodes ?? []).map((n) => n.id);
  }

  getEdgeCount(): number {
    return this.edgeSource.length;
  }

  dispose(): void {
    this.disposed = true;
    this.stopLoop();
    this.clearHoverTimer();
    this.releaseBaseCanvas();
    clearTimeout(this.zoomEndTimer);
    this.layout?.simulation.stop();
    this.layout = undefined;
    this.ctx = null;
    this.canvas = null;
    this.linkCache.clear();
  }

  private applyVisibleGraph(first: boolean, forceRebuild: boolean): void {
    const visibleGraph = this.filterVisibleGraph(this.fullGraph);
    const nextSig = graphSignature(visibleGraph, this.showOrphans);
    if (nextSig === this.signature && this.layout) {
      if (forceRebuild) this.rebuildLayout(visibleGraph, false);
      return;
    }
    this.signature = nextSig;
    this.rebuildLayout(visibleGraph, first);
  }

  private filterVisibleGraph(graph: DocumentGraph): DocumentGraph {
    if (this.showOrphans) return graph;
    const nodes = graph.nodes.filter((node) => node.degree > 0);
    if (nodes.length === graph.nodes.length) return graph;
    const kept = new Set(nodes.map((node) => node.id));
    const edges = graph.edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target));
    return { nodes, edges };
  }

  private rebuildLayout(graph: DocumentGraph, first: boolean): void {
    this.cancelGesture(false);
    const previous = this.layout?.nodes ?? [];
    this.layout?.simulation.stop();
    const next = createGraphLayout(graph, previous, this.physics);
    this.layout = next;
    this.rebuildIndices(next.nodes, next.edges);

    if (this.hoveredId && !this.nodeIndexById.has(this.hoveredId)) this.hoveredId = '';
    if (this.renderHoverId && !this.nodeIndexById.has(this.renderHoverId)) {
      this.renderHoverId = '';
      this.hoverStrength = 0;
    }
    if (this.prevHoverId && !this.nodeIndexById.has(this.prevHoverId)) {
      this.prevHoverId = '';
      this.prevHoverStrength = 0;
    }
    if (this.pendingHoverId && !this.nodeIndexById.has(this.pendingHoverId)) this.clearHoverTimer();
    if (this.focusedId && !this.nodeIndexById.has(this.focusedId)) {
      this.focusedId = '';
    }
    if (this.renderFocusId && !this.nodeIndexById.has(this.renderFocusId)) {
      this.renderFocusId = '';
      this.focusStrength = 0;
    }
    if (this.prevFocusId && !this.nodeIndexById.has(this.prevFocusId)) {
      this.prevFocusId = '';
      this.prevFocusStrength = 0;
    }
    this.refreshNeighbourMask();

    if (first && next.nodes.length > 0) {
      // Generous off-main-thread warm-up (runs inside Worker) lets large
      // clusters fully separate before the first fitted frame is shown.
      const maxTicks = next.nodes.length > 1000 ? 90 : next.nodes.length > 400 ? 110 : 120;
      const start = performance.now();
      for (let i = 0; i < maxTicks; i++) {
        next.simulation.tick(1);
        if (i >= 16 && performance.now() - start >= INITIAL_WARMUP_BUDGET_MS) break;
      }
      syncNodeBuffers(next.nodes, this.nodeX, this.nodeY, this.nodeR, this.nodeDegree);
      this.fit();
    } else {
      syncNodeBuffers(next.nodes, this.nodeX, this.nodeY, this.nodeR, this.nodeDegree);
    }

    this.needsSimulation = next.nodes.length > 0 && next.simulation.alpha() > next.simulation.alphaMin();
    this.layoutRevision++;
    this.baseCacheKey = '';
    this.scheduleFrame(true);
    this.emitSnapshot();
  }

  private rebuildIndices(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[]): void {
    const n = nodes.length;
    const m = edges.length;
    this.nodeIndexById.clear();
    this.adjacency.clear();
    this.nodeX = new Float32Array(n);
    this.nodeY = new Float32Array(n);
    this.nodeR = new Float32Array(n);
    this.nodeDegree = new Int32Array(n);
    this.neighbourMask = new Uint8Array(n);
    this.truncatedLabels = new Array<string>(n);
    this.labelWidths = new Float32Array(n);
    this.labelWidthFontKey = '';

    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      this.nodeIndexById.set(node.id, i);
      this.nodeX[i] = node.x;
      this.nodeY[i] = node.y;
      this.nodeR[i] = nodeRadius(node);
      this.nodeDegree[i] = node.degree;
      this.truncatedLabels[i] = truncateLabel(node.label);
    }

    this.edgeSource = new Int32Array(m);
    this.edgeTarget = new Int32Array(m);
    const adjSets: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
    for (let i = 0; i < m; i++) {
      const edge = edges[i];
      const s = this.nodeIndexById.get(edge.source.id) ?? 0;
      const t = this.nodeIndexById.get(edge.target.id) ?? 0;
      this.edgeSource[i] = s;
      this.edgeTarget[i] = t;
      if (s !== t) {
        adjSets[s].add(t);
        adjSets[t].add(s);
      }
      let sAdj = this.adjacency.get(edge.source.id);
      if (!sAdj) {
        sAdj = new Set();
        this.adjacency.set(edge.source.id, sAdj);
      }
      sAdj.add(edge.target.id);
      let tAdj = this.adjacency.get(edge.target.id);
      if (!tAdj) {
        tAdj = new Set();
        this.adjacency.set(edge.target.id, tAdj);
      }
      tAdj.add(edge.source.id);
    }

    // Build compact CSR adjacency sorted by neighbour degree descending for O(degree) overlay rendering.
    const offsets = new Int32Array(n + 1);
    let totalAdj = 0;
    for (let i = 0; i < n; i++) {
      offsets[i] = totalAdj;
      totalAdj += adjSets[i].size;
    }
    offsets[n] = totalAdj;
    const neighbors = new Int32Array(totalAdj);
    for (let i = 0; i < n; i++) {
      const list = Array.from(adjSets[i]);
      list.sort((a, b) => nodes[b].degree - nodes[a].degree || a - b);
      const base = offsets[i];
      for (let j = 0; j < list.length; j++) {
        neighbors[base + j] = list[j];
      }
    }
    this.adjOffsets = offsets;
    this.adjNeighbors = neighbors;

    // Degree-descending order for hub-prioritized labels and keyboard cycling.
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    order.sort((a, b) => nodes[b].degree - nodes[a].degree || a - b);
    this.degreeOrder = order;
  }

  private clearHoverTimer(): void {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
    this.pendingHoverId = '';
  }

  private scheduleHover(nextId: string, speed: number): void {
    if (nextId === this.hoveredId) {
      this.clearHoverTimer();
      return;
    }
    if (!nextId) {
      this.clearHoverTimer();
      if (this.hoveredId) {
        this.setHoveredId('');
        this.scheduleFrame(true);
        this.emitSnapshot();
      }
      return;
    }
    const fastSweep = speed > HOVER_SWEEP_SPEED;
    if (fastSweep && this.hoveredId) {
      this.setHoveredId('');
      this.scheduleFrame(true);
      this.emitSnapshot();
    }
    if (this.pendingHoverId === nextId && this.hoverTimer !== undefined && !fastSweep) {
      return;
    }
    this.clearHoverTimer();
    this.pendingHoverId = nextId;
    const delay = fastSweep ? HOVER_SWEEP_DWELL_MS : HOVER_DWELL_MS;
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = undefined;
      const targetId = this.pendingHoverId;
      this.pendingHoverId = '';
      if (this.disposed || !this.visible || this.gesture || this.zooming) return;
      if (!targetId || !this.nodeIndexById.has(targetId)) return;
      if (this.hoveredId !== targetId) {
        this.setHoveredId(targetId);
        this.scheduleFrame(true);
        this.emitSnapshot();
      }
    }, delay);
  }

  private hasActiveAnimation(): boolean {
    const focusTarget = this.focusedId ? 1 : 0;
    const hoverTarget = this.hoveredId ? 1 : 0;
    return (
      this.focusStrength !== focusTarget ||
      this.prevFocusStrength > 0 ||
      this.hoverStrength !== hoverTarget ||
      this.prevHoverStrength > 0
    );
  }

  private setHoveredId(id: string): void {
    if (this.hoveredId === id) return;
    if (this.reducedMotion) {
      this.hoveredId = id;
      this.renderHoverId = id;
      this.hoverStrength = id ? 1 : 0;
      this.prevHoverId = '';
      this.prevHoverStrength = 0;
      return;
    }
    const wasAnimating = this.hasActiveAnimation();
    this.hoveredId = id;
    if (id) {
      if (this.renderHoverId && this.renderHoverId !== id && this.hoverStrength > 0.001) {
        const resumed = this.prevHoverId === id ? this.prevHoverStrength : 0;
        this.prevHoverId = this.renderHoverId;
        this.prevHoverStrength = this.hoverStrength;
        this.renderHoverId = id;
        this.hoverStrength = resumed;
      } else {
        if (this.prevHoverId === id) {
          this.hoverStrength = Math.max(this.hoverStrength, this.prevHoverStrength);
          this.prevHoverId = '';
          this.prevHoverStrength = 0;
        }
        this.renderHoverId = id;
      }
    } else if (this.hoverStrength <= 0.001) {
      this.renderHoverId = '';
      this.hoverStrength = 0;
    }
    if (!wasAnimating) this.animLastTime = performance.now();
  }

  private setFocusedId(id: string): void {
    if (this.focusedId === id) return;
    if (this.reducedMotion) {
      this.focusedId = id;
      this.renderFocusId = id;
      this.focusStrength = id ? 1 : 0;
      this.prevFocusId = '';
      this.prevFocusStrength = 0;
      this.refreshNeighbourMask();
      return;
    }
    const wasAnimating = this.hasActiveAnimation();
    this.focusedId = id;
    if (id) {
      if (this.renderFocusId && this.renderFocusId !== id && this.focusStrength > 0.001) {
        const resumed = this.prevFocusId === id ? this.prevFocusStrength : 0;
        this.prevFocusId = this.renderFocusId;
        this.prevFocusStrength = this.focusStrength;
        this.renderFocusId = id;
        this.focusStrength = resumed;
      } else {
        if (this.prevFocusId === id) {
          this.focusStrength = Math.max(this.focusStrength, this.prevFocusStrength);
          this.prevFocusId = '';
          this.prevFocusStrength = 0;
        }
        this.renderFocusId = id;
      }
      this.refreshNeighbourMask();
    } else if (this.focusStrength <= 0.001) {
      this.renderFocusId = '';
      this.focusStrength = 0;
      this.refreshNeighbourMask();
    }
    if (!wasAnimating) this.animLastTime = performance.now();
  }

  private refreshNeighbourMask(): void {
    this.neighbourMask.fill(0);
    const id = this.renderFocusId;
    if (!id) return;
    const idx = this.nodeIndexById.get(id);
    if (idx === undefined) return;
    this.neighbourMask[idx] = 1;
    const adj = this.adjacency.get(id);
    if (adj) {
      for (const neighbourId of adj) {
        const nIdx = this.nodeIndexById.get(neighbourId);
        if (nIdx !== undefined) this.neighbourMask[nIdx] = 1;
      }
    }
  }

  private screenToWorld(localX: number, localY: number): { x: number; y: number } {
    return {
      x: (localX - this.width / 2 - this.camera.x) / this.camera.k,
      y: (localY - this.height / 2 - this.camera.y) / this.camera.k,
    };
  }

  private pickAtWorld(worldX: number, worldY: number): number {
    const preferredId = this.focusedId || this.hoveredId;
    const preferredIdx = preferredId ? (this.nodeIndexById.get(preferredId) ?? -1) : -1;
    return pickNodeIndex(
      this.nodeX,
      this.nodeY,
      this.nodeR,
      this.nodeDegree,
      worldX,
      worldY,
      this.camera.k,
      preferredIdx,
    );
  }

  private resizeCanvasSurface(): void {
    if (!this.canvas) return;
    const targetW = Math.max(1, Math.round(this.width * this.dpr));
    const targetH = Math.max(1, Math.round(this.height * this.dpr));
    if (this.canvas.width !== targetW) this.canvas.width = targetW;
    if (this.canvas.height !== targetH) this.canvas.height = targetH;
    this.baseCacheKey = '';
  }

  private ensureBaseCanvas(targetW: number, targetH: number): GraphCanvasContext | null {
    if (!this.baseCanvas) {
      try {
        if (typeof OffscreenCanvas === 'function') {
          this.baseCanvas = new OffscreenCanvas(targetW, targetH);
        } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
          const el = document.createElement('canvas');
          el.width = targetW;
          el.height = targetH;
          this.baseCanvas = el;
        } else {
          return null;
        }
        this.baseCtx = this.baseCanvas.getContext('2d') as GraphCanvasContext | null;
        if (!this.baseCtx) {
          this.baseCanvas = null;
          return null;
        }
      } catch {
        this.baseCanvas = null;
        this.baseCtx = null;
        return null;
      }
    }
    if (this.baseCanvas.width !== targetW || this.baseCanvas.height !== targetH) {
      this.baseCanvas.width = targetW;
      this.baseCanvas.height = targetH;
      this.baseCacheKey = '';
    }
    return this.baseCtx;
  }

  private releaseBaseCanvas(): void {
    if (this.baseCanvas) {
      this.baseCanvas.width = 0;
      this.baseCanvas.height = 0;
      this.baseCanvas = null;
    }
    this.baseCtx = null;
    this.baseCacheKey = '';
  }

  private scheduleFrame(render: boolean): void {
    if (this.disposed) return;
    if (render) this.needsRender = true;
    if (!this.visible) return;
    if (this.frameHandle !== undefined) return;
    if (typeof requestAnimationFrame === 'function') {
      this.frameUsesRaf = true;
      this.frameHandle = requestAnimationFrame(() => this.onFrame());
    } else {
      this.frameUsesRaf = false;
      this.frameHandle = setTimeout(() => this.onFrame(), 16);
    }
  }

  private stopLoop(): void {
    if (this.frameHandle === undefined) return;
    if (this.frameUsesRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.frameHandle as number);
    } else {
      clearTimeout(this.frameHandle as ReturnType<typeof setTimeout>);
    }
    this.frameHandle = undefined;
  }

  private onFrame(): void {
    this.frameHandle = undefined;
    if (this.disposed || !this.visible) return;

    // 1. Apply any pending wheel zoom atomically per frame.
    if (this.pendingZoom !== 1) {
      const factor = this.pendingZoom;
      this.pendingZoom = 1;
      this.zoom(factor, this.pendingZoomAnchor);
    }

    // 2. Step smooth hover & focus color/opacity transitions (including A -> B cross-fades).
    const animatingBefore = this.hasActiveAnimation();
    if (animatingBefore) {
      const now = performance.now();
      const dt = this.animLastTime > 0 ? Math.min(40, Math.max(1, now - this.animLastTime)) : 16;
      this.animLastTime = now;

      const focusTarget = this.focusedId ? 1 : 0;
      if (this.focusStrength !== focusTarget) {
        const focusStep = dt / FOCUS_FADE_MS;
        if (focusTarget > this.focusStrength) {
          this.focusStrength = Math.min(1, this.focusStrength + focusStep);
        } else {
          this.focusStrength = Math.max(0, this.focusStrength - focusStep);
          if (this.focusStrength === 0 && !this.focusedId) {
            this.renderFocusId = '';
            this.refreshNeighbourMask();
          }
        }
      }

      if (this.prevFocusStrength > 0) {
        this.prevFocusStrength = Math.max(0, this.prevFocusStrength - dt / FOCUS_FADE_MS);
        if (this.prevFocusStrength === 0) this.prevFocusId = '';
      }

      const hoverTarget = this.hoveredId ? 1 : 0;
      if (this.hoverStrength !== hoverTarget) {
        const hoverDuration = hoverTarget > this.hoverStrength ? HOVER_FADE_IN_MS : HOVER_FADE_OUT_MS;
        const hoverStep = dt / hoverDuration;
        if (hoverTarget > this.hoverStrength) {
          this.hoverStrength = Math.min(1, this.hoverStrength + hoverStep);
        } else {
          this.hoverStrength = Math.max(0, this.hoverStrength - hoverStep);
          if (this.hoverStrength === 0 && !this.hoveredId) {
            this.renderHoverId = '';
          }
        }
      }

      if (this.prevHoverStrength > 0) {
        this.prevHoverStrength = Math.max(0, this.prevHoverStrength - dt / HOVER_FADE_OUT_MS);
        if (this.prevHoverStrength === 0) this.prevHoverId = '';
      }

      if (!this.hasActiveAnimation()) {
        this.animLastTime = 0;
      }
      this.needsRender = true;
    }

    // 3. Step simulation within a strict per-frame time budget so interaction
    //    messages are never starved even on very large graphs.
    let wasSettling = this.needsSimulation;
    if (this.needsSimulation && this.layout) {
      const sim = this.layout.simulation;
      const start = performance.now();
      const maxSteps = this.dragging || animatingBefore ? 1 : 2;
      const budget = animatingBefore ? 5 : TICK_BUDGET_MS;
      for (let i = 0; i < maxSteps; i++) {
        sim.tick(1);
        if (sim.alpha() <= sim.alphaMin() && !this.dragging) {
          this.needsSimulation = false;
          break;
        }
        if (performance.now() - start >= budget) break;
      }
      const nodes = this.layout.nodes;
      let maxMoveSq = 0;
      const checkEarlySettle = !this.dragging && this.needsSimulation && sim.alpha() < 0.008;
      if (checkEarlySettle) {
        for (let i = 0; i < nodes.length; i++) {
          const dx = nodes[i].x - this.nodeX[i];
          const dy = nodes[i].y - this.nodeY[i];
          const d2 = dx * dx + dy * dy;
          if (d2 > maxMoveSq) maxMoveSq = d2;
        }
      }
      syncNodeBuffers(nodes, this.nodeX, this.nodeY, this.nodeR, this.nodeDegree);
      this.layoutRevision++;
      if (checkEarlySettle && maxMoveSq < 0.0004) {
        sim.alpha(0);
        sim.stop();
        this.needsSimulation = false;
      }
      this.needsRender = true;
    }

    // 4. Render Canvas if dirty.
    if (this.needsRender) {
      this.needsRender = false;
      this.renderNow();
    }

    if (wasSettling && !this.needsSimulation) {
      this.emitSnapshot();
    }

    // 5. Continue loop only while physics, wheel zoom, or color transitions are active.
    if (this.needsSimulation || this.pendingZoom !== 1 || this.hasActiveAnimation()) {
      this.scheduleFrame(false);
    }
  }

  private renderNow(): void {
    if (!this.ctx) return;
    const focusIdx = this.renderFocusId ? (this.nodeIndexById.get(this.renderFocusId) ?? -1) : -1;
    const prevFocusIdx = this.prevFocusId ? (this.nodeIndexById.get(this.prevFocusId) ?? -1) : -1;
    const hoverIdx = this.renderHoverId ? (this.nodeIndexById.get(this.renderHoverId) ?? -1) : -1;
    const prevHoverIdx = this.prevHoverId ? (this.nodeIndexById.get(this.prevHoverId) ?? -1) : -1;

    // Symmetric quadratic ease-out (rising: 1-(1-t)^2, falling: t^2) ensures
    // focusBlend + prevFocusBlend === 1 throughout A -> B cross-fades (zero background flicker).
    const easeOutQuad = (v: number) => 1 - (1 - v) * (1 - v);
    const easeInQuad = (v: number) => v * v;
    const easedFocus = this.focusedId ? easeOutQuad(this.focusStrength) : easeInQuad(this.focusStrength);
    const easedPrevFocus = easeInQuad(this.prevFocusStrength);
    const easedHover = this.hoveredId ? easeOutQuad(this.hoverStrength) : easeInQuad(this.hoverStrength);
    const easedPrevHover = easeInQuad(this.prevHoverStrength);

    const fontSize = labelFontSizeForZoom(this.camera.k);
    const fontKey = `${fontSize}|${this.theme.fontFamily}`;
    if (fontKey !== this.labelWidthFontKey) {
      this.labelWidths.fill(0);
      this.labelWidthFontKey = fontKey;
    }

    const interacting = this.panning || this.zooming || this.dragging;
    const scene: GraphRenderScene = {
      nodes: this.layout?.nodes ?? [],
      edges: this.layout?.edges ?? [],
      degreeOrder: this.degreeOrder,
      adjOffsets: this.adjOffsets,
      adjNeighbors: this.adjNeighbors,
      truncatedLabels: this.truncatedLabels,
      labelWidths: this.labelWidths,
      nodeX: this.nodeX,
      nodeY: this.nodeY,
      nodeR: this.nodeR,
      nodeDegree: this.nodeDegree,
      edgeSource: this.edgeSource,
      edgeTarget: this.edgeTarget,
      highlightedIndex: focusIdx,
      focusStrength: easedFocus,
      prevHighlightedIndex: prevFocusIdx,
      prevFocusStrength: easedPrevFocus,
      hoveredIndex: hoverIdx,
      hoverStrength: easedHover,
      prevHoveredIndex: prevHoverIdx,
      prevHoverStrength: easedPrevHover,
      neighbourMask: this.neighbourMask,
      width: this.width,
      height: this.height,
      dpr: this.dpr,
      camera: this.camera,
      theme: this.theme,
      interacting,
      settling: this.needsSimulation,
    };

    // When stationary, reuse a cached static base layer so hover & focus-fade run in < 1ms.
    if (!interacting && !this.needsSimulation && this.nodeX.length > 0) {
      const targetW = Math.max(1, Math.round(this.width * this.dpr));
      const targetH = Math.max(1, Math.round(this.height * this.dpr));
      const baseCtx = this.ensureBaseCanvas(targetW, targetH);
      if (baseCtx && this.baseCanvas) {
        const cacheKey = `${this.layoutRevision}|${this.themeRevision}|${targetW}|${targetH}|${this.camera.x}|${this.camera.y}|${this.camera.k}`;
        if (this.baseCacheKey !== cacheKey) {
          renderBaseGraphLayer(baseCtx, scene);
          this.baseCacheKey = cacheKey;
        }
        renderGraphOverlay(this.ctx, this.baseCanvas, scene);
        return;
      }
    }

    this.baseCacheKey = '';
    renderGraphScene(this.ctx, scene);
  }

  private buildHoverSnapshot(id: string): GraphHoverSnapshot | null {
    if (!id || !this.layout) return null;
    const idx = this.nodeIndexById.get(id);
    if (idx === undefined) return null;
    const node = this.layout.nodes[idx];
    const adj = this.adjacency.get(id);
    const neighbours: string[] = [];
    if (adj) {
      for (const nId of adj) {
        const nIdx = this.nodeIndexById.get(nId);
        if (nIdx !== undefined) {
          const label = this.layout.nodes[nIdx].label;
          if (!neighbours.includes(label)) neighbours.push(label);
        }
        if (neighbours.length >= 9) break;
      }
    }
    return {
      id: node.id,
      label: node.label,
      path: node.path,
      degree: node.degree,
      neighbours,
    };
  }

  private emitSnapshot(): void {
    const allNodes = this.fullGraph.nodes;
    const cursor: GraphUiSnapshot['cursor'] =
      this.dragging || this.panning ? 'grabbing' : this.hoveredId ? 'pointer' : 'grab';
    this.callbacks.onSnapshot({
      nodeCount: allNodes.length,
      visibleNodeCount: this.layout?.nodes.length ?? 0,
      edgeCount: this.edgeSource.length,
      orphanCount: this.orphanCount,
      camera: { ...this.camera },
      hovered: this.buildHoverSnapshot(this.hoveredId),
      focused: this.buildHoverSnapshot(this.focusedId),
      dragging: this.dragging,
      panning: this.panning,
      zooming: this.zooming,
      settling: this.needsSimulation,
      cursor,
    });
  }
}
