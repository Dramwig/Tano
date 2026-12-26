// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { LayoutEdge, LayoutNode } from '../graph-layout';
import { GraphHost } from './graph-host';
import {
  defaultGraphTheme,
  lerpColor,
  pickNodeIndex,
  renderBaseGraphLayer,
  renderGraphOverlay,
  renderGraphScene,
  syncNodeBuffers,
  truncateLabel,
  type GraphCanvasContext,
} from './graph-renderer';

afterEach(() => {
  vi.unstubAllGlobals();
});

function createMockContext() {
  const stats = {
    strokes: 0,
    fills: 0,
    moveTos: 0,
    lineTos: 0,
    arcs: 0,
    fillTexts: 0,
    strokeTexts: 0,
    edgeAlphas: [] as number[],
    strokeStyles: [] as string[],
    fillAlphas: [] as number[],
    fillStyles: [] as string[],
    drawnLabels: [] as string[],
    drawImages: 0,
    drawImageAlphas: [] as number[],
    measureCalls: 0,
  };
  let alpha = 1;
  const ctx = {
    lineCap: 'butt',
    lineJoin: 'round',
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    font: '',
    textAlign: 'center',
    textBaseline: 'top',
    get globalAlpha() {
      return alpha;
    },
    set globalAlpha(value: number) {
      alpha = value;
    },
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(() => {
      stats.moveTos++;
    }),
    lineTo: vi.fn(() => {
      stats.lineTos++;
    }),
    arc: vi.fn(() => {
      stats.arcs++;
    }),
    stroke: vi.fn(() => {
      stats.strokes++;
      stats.edgeAlphas.push(alpha);
      stats.strokeStyles.push(ctx.strokeStyle as string);
    }),
    fill: vi.fn(() => {
      stats.fills++;
      stats.fillAlphas.push(alpha);
      stats.fillStyles.push(ctx.fillStyle as string);
    }),
    drawImage: vi.fn(() => {
      stats.drawImages++;
      stats.drawImageAlphas.push(alpha);
    }),
    measureText: vi.fn((text: string) => {
      stats.measureCalls++;
      return { width: text.length * 7 };
    }),
    strokeText: vi.fn(() => {
      stats.strokeTexts++;
    }),
    fillText: vi.fn((text: string) => {
      stats.fillTexts++;
      stats.drawnLabels.push(text);
    }),
  } as unknown as GraphCanvasContext;
  return { ctx, stats };
}

it('batches draw calls, frustum-culls offscreen geometry, and caps non-overlapping labels on 2,000+ nodes', () => {
  const N = 2000;
  const E = 5000;
  const nodes: LayoutNode[] = Array.from({ length: N }, (_, i) => ({
    id: `n-${i}`,
    path: `folder/Note-${i}.md`,
    label: `Note ${i}`,
    degree: i < 1200 ? 8 : 0,
    x: ((i % 50) - 25) * 40,
    y: (Math.floor(i / 50) - 20) * 40,
  }));
  const edges: LayoutEdge[] = Array.from({ length: E }, (_, i) => ({
    id: `e-${i}`,
    source: nodes[i % 1200],
    target: nodes[(i * 7 + 13) % 1200],
  }));

  const nodeX = new Float32Array(N);
  const nodeY = new Float32Array(N);
  const nodeR = new Float32Array(N);
  const nodeDegree = new Int32Array(N);
  syncNodeBuffers(nodes, nodeX, nodeY, nodeR, nodeDegree);

  const edgeSource = new Int32Array(E);
  const edgeTarget = new Int32Array(E);
  for (let i = 0; i < E; i++) {
    edgeSource[i] = i % 1200;
    edgeTarget[i] = (i * 7 + 13) % 1200;
  }
  const degreeOrder = new Int32Array(N);
  for (let i = 0; i < N; i++) degreeOrder[i] = i;

  // Full zoomed-out overview: 5,000 edges render in ONE batched stroke call with adaptive reduced opacity.
  const overview = createMockContext();
  renderGraphScene(overview.ctx, {
    nodes,
    edges,
    degreeOrder,
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    edgeTarget,
    highlightedIndex: -1,
    neighbourMask: new Uint8Array(N),
    width: 1000,
    height: 700,
    dpr: 2,
    camera: { x: 0, y: 0, k: 0.35 },
    theme: defaultGraphTheme,
    interacting: false,
  });
  expect(overview.stats.strokes).toBe(1);
  expect(overview.stats.fills).toBe(2); // 1 batch for orphans + 1 batch for connected nodes
  expect(overview.stats.edgeAlphas[0]).toBeLessThan(0.6); // Adaptive alpha avoids dense hairball blob
  expect(overview.stats.fillTexts).toBe(0); // Labels hidden at far zoom

  // Zoomed-in view: offscreen nodes/edges are culled and labels are non-overlapping & capped.
  const zoomed = createMockContext();
  renderGraphScene(zoomed.ctx, {
    nodes,
    edges,
    degreeOrder,
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    edgeTarget,
    highlightedIndex: 0,
    neighbourMask: new Uint8Array(N).fill(1, 0, 10),
    width: 800,
    height: 600,
    dpr: 1,
    camera: { x: 0, y: 0, k: 1.4 },
    theme: defaultGraphTheme,
    interacting: false,
  });
  expect(zoomed.stats.strokes).toBeLessThanOrEqual(2);
  expect(zoomed.stats.arcs).toBeLessThan(N / 2); // Frustum culling skips offscreen nodes
  expect(zoomed.stats.fillTexts).toBeGreaterThan(0);
  expect(zoomed.stats.fillTexts).toBeLessThanOrEqual(150);

  // Hit-testing accurately picks target node in sub-millisecond time.
  const hit = pickNodeIndex(nodeX, nodeY, nodeR, nodeDegree, nodes[42].x + 1, nodes[42].y - 1, 1, -1);
  expect(hit).toBe(42);
});

it('isolates rendering and computation into a dedicated Worker with OffscreenCanvas and cleans up on dispose', () => {
  const posted: { message: any; transfer?: any[] }[] = [];
  let terminated = false;
  let workerInstance: any;

  class MockWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    constructor() {
      workerInstance = this;
    }
    postMessage(message: any, transfer?: any[]) {
      posted.push({ message, transfer });
    }
    terminate() {
      terminated = true;
    }
  }
  vi.stubGlobal('Worker', MockWorker);

  const offscreen = { width: 800, height: 600 } as unknown as OffscreenCanvas;
  const canvas = document.createElement('canvas');
  canvas.transferControlToOffscreen = vi.fn(() => offscreen);

  const onSnapshot = vi.fn();
  const onOpenNode = vi.fn();
  const onWorkerFailed = vi.fn();
  const host = new GraphHost({ onSnapshot, onOpenNode, onWorkerFailed });
  host.mount(canvas, 800, 600, 2, defaultGraphTheme, true);

  expect(host.isIsolatedInWorker).toBe(true);
  expect(canvas.transferControlToOffscreen).toHaveBeenCalledTimes(1);
  expect(posted[0].message.type).toBe('init');
  expect(posted[0].transfer).toEqual([offscreen]);

  // Worker responses flow back cleanly.
  workerInstance.onmessage({ data: { type: 'openNode', id: 'doc-42' } } as MessageEvent);
  expect(onOpenNode).toHaveBeenCalledWith('doc-42');

  // Crash recovery invokes callback and terminates the failed worker.
  workerInstance.onerror(new Event('error'));
  expect(terminated).toBe(true);
  expect(host.isIsolatedInWorker).toBe(false);
  expect(onWorkerFailed).toHaveBeenCalledTimes(1);

  host.dispose();
});

it('keeps all nodes physically live on one plane without explosive jumps when dragging on a large graph', () => {
  const count = 240;
  const files = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    path: `Note-${i}.md`,
    name: `Note-${i}.md`,
    kind: 'file' as const,
    size: 0,
    modified: 0,
  }));
  const relations = [];
  for (let i = 0; i < 180; i++) {
    relations.push({
      id: `r-${i}`,
      type: 'related',
      source: { type: 'document' as const, id: String(i) },
      target: { type: 'document' as const, id: String((i + 1) % 180) },
    });
  }

  const host = new GraphHost({ onSnapshot: vi.fn(), onOpenNode: vi.fn() });
  const canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getContext').mockReturnValue(null);
  host.mount(canvas, 800, 600, 1, defaultGraphTheme, false);
  host.setVisible(true);
  void host.commitGraph(files, relations);

  const engine = host.debugEngine!;
  const layout = (engine as any).layout;
  const sim = layout.simulation;
  sim.tick(250);
  (engine as any).needsSimulation = false;

  const draggedStart = engine.getNodeScreenPosition('0')!;
  engine.pointerDown(1, draggedStart.x, draggedStart.y);
  engine.pointerMove(1, draggedStart.x + 80, draggedStart.y + 40);

  // No unrelated node should be artificially pinned (all nodes stay in the same live physics plane).
  const pinnedOthers = layout.nodes.filter((n: any) => n.id !== '0' && (n.fx != null || n.fy != null));
  expect(pinnedOthers).toHaveLength(0);

  let peakStep = 0;
  for (let t = 0; t < 10; t++) {
    const prevX = layout.nodes.map((n: any) => n.x);
    const prevY = layout.nodes.map((n: any) => n.y);
    sim.tick(1);
    for (let i = 1; i < count; i++) {
      const dist = Math.hypot(layout.nodes[i].x - prevX[i], layout.nodes[i].y - prevY[i]);
      if (dist > peakStep) peakStep = dist;
    }
  }
  expect(peakStep).toBeLessThan(6);

  engine.pointerUp(1, false);
  host.dispose();
});

it('keeps hover lightweight without background dimming and smoothly blends focus spotlight', () => {
  const nodes: LayoutNode[] = [
    { id: '0', path: 'Alpha.md', label: 'Alpha', degree: 2, x: 0, y: 0 },
    { id: '1', path: 'Beta.md', label: 'Beta', degree: 1, x: 180, y: 0 },
    { id: '2', path: 'Gamma.md', label: 'Gamma', degree: 1, x: -180, y: 0 },
    { id: '3', path: 'Delta.md', label: 'Delta', degree: 0, x: 0, y: 180 },
  ];
  const edges: LayoutEdge[] = [
    { id: '0->1', source: nodes[0], target: nodes[1] },
    { id: '0->2', source: nodes[0], target: nodes[2] },
  ];
  const nodeX = new Float32Array(4);
  const nodeY = new Float32Array(4);
  const nodeR = new Float32Array(4);
  const nodeDegree = new Int32Array(4);
  syncNodeBuffers(nodes, nodeX, nodeY, nodeR, nodeDegree);
  const edgeSource = new Int32Array([0, 0]);
  const edgeTarget = new Int32Array([1, 2]);
  const degreeOrder = new Int32Array([0, 1, 2, 3]);
  const mask = new Uint8Array([1, 1, 1, 0]);

  // 1. Lightweight hover (no focus): background edges & nodes remain full alpha, only hovered label draws at far zoom.
  const hoverOnly = createMockContext();
  renderGraphScene(hoverOnly.ctx, {
    nodes,
    edges,
    degreeOrder,
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    edgeTarget,
    highlightedIndex: -1,
    hoveredIndex: 0,
    neighbourMask: new Uint8Array(4),
    width: 800,
    height: 600,
    dpr: 1,
    camera: { x: 0, y: 0, k: 0.4 },
    theme: defaultGraphTheme,
    interacting: false,
  });
  expect(hoverOnly.stats.edgeAlphas[0]).toBe(1);
  expect(hoverOnly.stats.fillAlphas[0]).toBe(1); // Orphans untouched
  expect(hoverOnly.stats.fillAlphas[1]).toBe(1); // Connected nodes untouched
  expect(hoverOnly.stats.drawnLabels).toEqual(['Alpha']);

  // 2. Halfway focus blend smoothly interpolates dimmed alpha between 1 and 0.28.
  const halfFocus = createMockContext();
  renderGraphScene(halfFocus.ctx, {
    nodes,
    edges,
    degreeOrder,
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    edgeTarget,
    highlightedIndex: 0,
    focusStrength: 0.5,
    hoveredIndex: 3,
    neighbourMask: mask,
    width: 800,
    height: 600,
    dpr: 1,
    camera: { x: 0, y: 0, k: 0.4 },
    theme: defaultGraphTheme,
    interacting: false,
  });
  expect(halfFocus.stats.edgeAlphas[0]).toBeCloseTo(0.61, 2);
  expect(halfFocus.stats.fillAlphas[0]).toBeCloseTo(0.63, 2);
  // Focused node, hovered separate node, and neighbours all have readable labels.
  expect(halfFocus.stats.drawnLabels).toContain('Alpha');
  expect(halfFocus.stats.drawnLabels).toContain('Delta');
  expect(halfFocus.stats.drawnLabels).toContain('Beta');
});

it('composites hover and focus overlays in O(degree) over a cached base surface and caches label widths', () => {
  const N = 1200;
  const E = 2400;
  const nodes: LayoutNode[] = Array.from({ length: N }, (_, i) => ({
    id: `n-${i}`,
    path: `Note-${i}.md`,
    label: `Note ${i}`,
    degree: i === 0 ? 3 : i <= 3 ? 1 : 2,
    x: i === 0 ? 0 : i === 1 ? 120 : i === 2 ? -120 : i === 3 ? 0 : ((i % 40) - 20) * 60,
    y: i === 0 ? 0 : i === 1 ? 0 : i === 2 ? 0 : i === 3 ? 120 : (Math.floor(i / 40) - 15) * 60,
  }));
  const edges: LayoutEdge[] = [];
  const edgeSource = new Int32Array(E);
  const edgeTarget = new Int32Array(E);
  // Node 0 connects only to nodes 1, 2, 3.
  const fixedEdges: [number, number][] = [
    [0, 1],
    [0, 2],
    [0, 3],
  ];
  for (let i = 0; i < E; i++) {
    const [s, t] = i < fixedEdges.length ? fixedEdges[i] : [(i % (N - 4)) + 4, ((i * 7 + 5) % (N - 4)) + 4];
    edgeSource[i] = s;
    edgeTarget[i] = t;
    edges.push({ id: `e-${i}`, source: nodes[s], target: nodes[t] });
  }
  const nodeX = new Float32Array(N);
  const nodeY = new Float32Array(N);
  const nodeR = new Float32Array(N);
  const nodeDegree = new Int32Array(N);
  syncNodeBuffers(nodes, nodeX, nodeY, nodeR, nodeDegree);
  const degreeOrder = new Int32Array(N);
  for (let i = 0; i < N; i++) degreeOrder[i] = i;
  const adjOffsets = new Int32Array(N + 1);
  adjOffsets[0] = 0;
  adjOffsets[1] = 3;
  for (let i = 2; i <= N; i++) adjOffsets[i] = 3;
  const adjNeighbors = new Int32Array([1, 2, 3]);
  const truncatedLabels = nodes.map((n) => truncateLabel(n.label));
  const labelWidths = new Float32Array(N);
  const mask = new Uint8Array(N);
  mask[0] = mask[1] = mask[2] = mask[3] = 1;

  const base = createMockContext();
  const baseScene = {
    nodes,
    edges,
    degreeOrder,
    adjOffsets,
    adjNeighbors,
    truncatedLabels,
    labelWidths,
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    edgeTarget,
    highlightedIndex: -1,
    focusStrength: 0,
    hoveredIndex: -1,
    neighbourMask: mask,
    width: 1000,
    height: 700,
    dpr: 2,
    camera: { x: 0, y: 0, k: 0.9 },
    theme: defaultGraphTheme,
    interacting: false,
  };
  renderBaseGraphLayer(base.ctx, baseScene);
  const initialMeasures = base.stats.measureCalls;
  expect(initialMeasures).toBeGreaterThan(0);

  // Second base render reuses cached label widths with zero additional measureText calls.
  const baseAgain = createMockContext();
  renderBaseGraphLayer(baseAgain.ctx, baseScene);
  expect(baseAgain.stats.measureCalls).toBe(0);

  // Overlay pass blits base surface once and only draws the 3 incident edges + 3 neighbours + focused node.
  const overlay = createMockContext();
  renderGraphOverlay(overlay.ctx, {} as CanvasImageSource, {
    ...baseScene,
    highlightedIndex: 0,
    focusStrength: 0.7,
    hoveredIndex: -1,
  });
  expect(overlay.stats.drawImages).toBe(1);
  expect(overlay.stats.strokes).toBe(1);
  expect(overlay.stats.lineTos).toBe(3); // Strictly O(degree) edges, NOT 2400!
  expect(overlay.stats.arcs).toBeLessThanOrEqual(8); // 3 neighbours + halo + 2 ring arcs + dot, NOT 1200!
  expect(overlay.stats.drawnLabels).toContain('Note 0');
});

it('coalesces high-frequency pointerMove events to one Worker message per frame', async () => {
  const posted: any[] = [];
  class MockWorker {
    onmessage: ((event: MessageEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    postMessage(message: any) {
      posted.push(message);
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', MockWorker);

  const canvas = document.createElement('canvas');
  canvas.transferControlToOffscreen = vi.fn(() => ({ width: 800, height: 600 }) as unknown as OffscreenCanvas);
  const host = new GraphHost({ onSnapshot: vi.fn(), onOpenNode: vi.fn() });
  host.mount(canvas, 800, 600, 1, defaultGraphTheme, true);
  posted.length = 0;

  for (let i = 0; i < 20; i++) {
    host.pointerMove(1, 100 + i, 200 + i, 1000 + i);
  }
  // Not flooded synchronously!
  expect(posted.filter((m) => m.type === 'pointerMove')).toHaveLength(0);

  await vi.waitFor(() => {
    expect(posted.filter((m) => m.type === 'pointerMove')).toHaveLength(1);
  });
  const sent = posted.find((m) => m.type === 'pointerMove');
  expect(sent.x).toBe(119);
  expect(sent.y).toBe(219);
  expect(sent.timestamp).toBe(1019);

  host.dispose();
});

it('interpolates CSS colors smoothly and cross-fades focus without background brightness flicker', () => {
  expect(lerpColor('#000000', '#ffffff', 0)).toBe('#000000');
  expect(lerpColor('#000000', '#ffffff', 1)).toBe('#ffffff');
  expect(lerpColor('#000000', '#ffffff', 0.5)).toBe('rgb(128,128,128)');
  expect(lerpColor('#0f0', 'rgb(0, 0, 255)', 0.5)).toBe('rgb(0,128,128)');

  const nodes: LayoutNode[] = [
    { id: '0', path: 'A.md', label: 'A', degree: 1, x: -80, y: 0 },
    { id: '1', path: 'B.md', label: 'B', degree: 1, x: 80, y: 0 },
    { id: '2', path: 'C.md', label: 'C', degree: 1, x: -80, y: 90 },
    { id: '3', path: 'D.md', label: 'D', degree: 1, x: 80, y: 90 },
  ];
  const edges: LayoutEdge[] = [
    { id: '0->2', source: nodes[0], target: nodes[2] },
    { id: '1->3', source: nodes[1], target: nodes[3] },
  ];
  const nodeX = new Float32Array(4);
  const nodeY = new Float32Array(4);
  const nodeR = new Float32Array(4);
  const nodeDegree = new Int32Array(4);
  syncNodeBuffers(nodes, nodeX, nodeY, nodeR, nodeDegree);
  const edgeSource = new Int32Array([0, 1]);
  const edgeTarget = new Int32Array([2, 3]);
  const degreeOrder = new Int32Array([0, 1, 2, 3]);
  const adjOffsets = new Int32Array([0, 1, 2, 3, 4]);
  const adjNeighbors = new Int32Array([2, 3, 0, 1]);
  const mask = new Uint8Array([0, 1, 0, 1]);

  // Midpoint cross-fade from node 0 (prevFocusStrength=0.25) to node 1 (focusStrength=0.75):
  // sum of blends is 1.0, so background stays steadily dimmed at 0.26 while both slots interpolate color.
  const cross = createMockContext();
  renderGraphOverlay(cross.ctx, {} as CanvasImageSource, {
    nodes,
    edges,
    degreeOrder,
    adjOffsets,
    adjNeighbors,
    nodeX,
    nodeY,
    nodeR,
    nodeDegree,
    edgeSource,
    edgeTarget,
    highlightedIndex: 1,
    focusStrength: 0.75,
    prevHighlightedIndex: 0,
    prevFocusStrength: 0.25,
    hoveredIndex: -1,
    hoverStrength: 0,
    neighbourMask: mask,
    width: 800,
    height: 600,
    dpr: 1,
    camera: { x: 0, y: 0, k: 1 },
    theme: defaultGraphTheme,
    interacting: false,
  });

  expect(cross.stats.drawImageAlphas[0]).toBeCloseTo(0.26, 2);
  expect(cross.stats.strokes).toBe(2); // Outgoing node 0 edge + incoming node 1 edge
  expect(cross.stats.strokeStyles[0]).toBe(lerpColor(defaultGraphTheme.edge, defaultGraphTheme.accent, 0.25));
  expect(cross.stats.strokeStyles[1]).toBe(lerpColor(defaultGraphTheme.edge, defaultGraphTheme.accent, 0.75));
  expect(cross.stats.drawnLabels).toContain('B');
  expect(cross.stats.drawnLabels).toContain('A');
});
