import { forceCollide, forceLink, forceSimulation, forceX, forceY } from 'd3-force';
import type { SimulationNodeDatum } from 'd3-force';
import type { DocumentGraph, GraphNode } from '@tano.page/workspace/documents/document-graph';
import { createSmoothManyBodyForce } from './graph/smooth-many-body';

export interface LayoutNode extends GraphNode, SimulationNodeDatum {
  x: number;
  y: number;
}
export interface LayoutEdge {
  id: string;
  source: LayoutNode;
  target: LayoutNode;
}

// Shared physics defaults: gravity keeps clusters together while springs,
// charge and collision leave enough room to read titles and drag individual nodes.
export const graphPhysics = Object.freeze({
  center: 0.042,
  attraction: 0.2,
  repulsion: 140,
  distance: 130,
  damping: 0.32,
  collision: 26,
});
export interface GraphPhysics {
  center: number;
  attraction: number;
  repulsion: number;
  distance: number;
}
export function nodeRadius(node: GraphNode) {
  return 5 + Math.min(5, Math.sqrt(node.degree) * 1.5);
}

/** Turns edges into a right-facing cone using tangential impulses, without a preferred length or position. */
export function createGraphDirectionForce(edges: readonly LayoutEdge[], strength = 0.55) {
  const pairs = new Set(edges.map(({ source, target }) => JSON.stringify([source.id, target.id])));
  const maxAngle = Math.PI / 5;
  const force = (alpha: number) => {
    for (const edge of edges) {
      // Reciprocal references cannot both point right; let the shared layout settle them.
      if (pairs.has(JSON.stringify([edge.target.id, edge.source.id]))) continue;
      const dx = edge.target.x - edge.source.x;
      const dy = edge.target.y - edge.source.y;
      const angle = Math.atan2(dy, dx);
      const error = angle - Math.max(-maxAngle, Math.min(maxAngle, angle));
      if (!error || Math.hypot(dx, dy) < 0.001) continue;
      const turn = Math.max(-0.3, Math.min(0.3, error * strength * alpha));
      const vx = dy * turn;
      const vy = -dx * turn;
      const sourceFree = edge.source.fx == null && edge.source.fy == null;
      const targetFree = edge.target.fx == null && edge.target.fy == null;
      const share = sourceFree && targetFree ? 0.5 : 1;
      if (sourceFree) {
        edge.source.vx = (edge.source.vx ?? 0) - vx * share;
        edge.source.vy = (edge.source.vy ?? 0) - vy * share;
      }
      if (targetFree) {
        edge.target.vx = (edge.target.vx ?? 0) + vx * share;
        edge.target.vy = (edge.target.vy ?? 0) + vy * share;
      }
    }
  };
  return force;
}

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * Untangle connected components and weakly-bridged clusters before physics
 * begins using O(V + E) BFS component packing and 2D spectral power iteration
 * (Fiedler embedding). Prevents large clusters from starting interleaved on
 * top of each other around the origin.
 */
function seedInitialPositions(
  graph: DocumentGraph,
  old: ReadonlyMap<string, LayoutNode>,
): { x: Float64Array; y: Float64Array } {
  const n = graph.nodes.length;
  const outX = new Float64Array(n);
  const outY = new Float64Array(n);

  // Small graphs or incremental updates with existing coordinates use the
  // lightweight golden-angle spiral for newly added nodes.
  if (n <= 60 || old.size > 0 || graph.edges.length === 0) {
    for (let i = 0; i < n; i++) {
      const saved = old.get(graph.nodes[i].id);
      if (saved) {
        outX[i] = saved.x;
        outY[i] = saved.y;
      } else {
        const angle = i * GOLDEN_ANGLE;
        const radius = 24 * Math.sqrt(i);
        outX[i] = Math.cos(angle) * radius;
        outY[i] = Math.sin(angle) * radius;
      }
    }
    return { x: outX, y: outY };
  }

  const indexById = new Map<string, number>();
  for (let i = 0; i < n; i++) indexById.set(graph.nodes[i].id, i);

  const adj: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i];
    const u = indexById.get(edge.source);
    const v = indexById.get(edge.target);
    if (u === undefined || v === undefined || u === v) continue;
    adj[u].push(v);
    adj[v].push(u);
  }

  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const components: number[][] = [];
  const orphans: number[] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    if (adj[i].length === 0) {
      visited[i] = 1;
      orphans.push(i);
      continue;
    }
    const comp: number[] = [];
    let head = 0;
    let tail = 0;
    visited[i] = 1;
    queue[tail++] = i;
    while (head < tail) {
      const u = queue[head++];
      comp.push(u);
      const nbrs = adj[u];
      for (let j = 0; j < nbrs.length; j++) {
        const v = nbrs[j];
        if (!visited[v]) {
          visited[v] = 1;
          queue[tail++] = v;
        }
      }
    }
    components.push(comp);
  }
  components.sort((a, b) => b.length - a.length);

  const xArr = new Float64Array(n);
  const yArr = new Float64Array(n);
  const nxArr = new Float64Array(n);
  const nyArr = new Float64Array(n);
  const placedDisks: { x: number; y: number; r: number }[] = [];

  for (let c = 0; c < components.length; c++) {
    const comp = components[c];
    const m = comp.length;
    const compRadius = Math.max(42, 21 * Math.sqrt(m));

    if (m >= 6) {
      // 2D spectral power iteration separates bridged clusters cleanly in O(E).
      for (let i = 0; i < m; i++) {
        const u = comp[i];
        const a = i * GOLDEN_ANGLE;
        xArr[u] = Math.cos(a);
        yArr[u] = Math.sin(a);
      }
      const iters = m > 300 ? 36 : 24;
      for (let iter = 0; iter < iters; iter++) {
        let meanX = 0;
        let meanY = 0;
        for (let i = 0; i < m; i++) {
          const u = comp[i];
          const nbrs = adj[u];
          let sx = 0;
          let sy = 0;
          for (let j = 0; j < nbrs.length; j++) {
            sx += xArr[nbrs[j]];
            sy += yArr[nbrs[j]];
          }
          const vx = 0.5 * xArr[u] + 0.5 * (sx / nbrs.length);
          const vy = 0.5 * yArr[u] + 0.5 * (sy / nbrs.length);
          nxArr[u] = vx;
          nyArr[u] = vy;
          meanX += vx;
          meanY += vy;
        }
        meanX /= m;
        meanY /= m;
        let normX = 0;
        for (let i = 0; i < m; i++) {
          const u = comp[i];
          nxArr[u] -= meanX;
          nyArr[u] -= meanY;
          normX += nxArr[u] * nxArr[u];
        }
        normX = Math.sqrt(normX / m) || 1;
        let dotXY = 0;
        let normX2 = 0;
        for (let i = 0; i < m; i++) {
          const u = comp[i];
          nxArr[u] /= normX;
          dotXY += nxArr[u] * nyArr[u];
          normX2 += nxArr[u] * nxArr[u];
        }
        const proj = normX2 > 0 ? dotXY / normX2 : 0;
        let normY = 0;
        for (let i = 0; i < m; i++) {
          const u = comp[i];
          nyArr[u] -= proj * nxArr[u];
          normY += nyArr[u] * nyArr[u];
        }
        normY = Math.sqrt(normY / m) || 1;
        for (let i = 0; i < m; i++) {
          const u = comp[i];
          xArr[u] = nxArr[u];
          yArr[u] = nyArr[u] / normY;
        }
      }
      // Clamp outliers and scale to the component's target radius.
      const scale = compRadius * 0.62;
      for (let i = 0; i < m; i++) {
        const u = comp[i];
        const a = i * GOLDEN_ANGLE;
        const sx = Math.max(-2.6, Math.min(2.6, xArr[u])) * scale;
        const sy = Math.max(-2.6, Math.min(2.6, yArr[u])) * scale;
        xArr[u] = sx + Math.cos(a) * 18;
        yArr[u] = sy + Math.sin(a) * 18;
      }
    } else {
      for (let i = 0; i < m; i++) {
        const u = comp[i];
        const a = i * GOLDEN_ANGLE;
        const r = 18 * Math.sqrt(i);
        xArr[u] = Math.cos(a) * r;
        yArr[u] = Math.sin(a) * r;
      }
    }

    // Pack each connected component into a non-overlapping disk around the origin.
    let cx = 0;
    let cy = 0;
    if (placedDisks.length > 0) {
      for (let step = 1; step < 3000; step++) {
        const a = step * 0.45;
        const dist = 26 * Math.sqrt(step);
        const tx = Math.cos(a) * dist;
        const ty = Math.sin(a) * dist;
        let ok = true;
        for (let d = 0; d < placedDisks.length; d++) {
          const disk = placedDisks[d];
          const gap = compRadius + disk.r + 32;
          const dx = tx - disk.x;
          const dy = ty - disk.y;
          if (dx * dx + dy * dy < gap * gap) {
            ok = false;
            break;
          }
        }
        if (ok) {
          cx = tx;
          cy = ty;
          break;
        }
      }
    }
    placedDisks.push({ x: cx, y: cy, r: compRadius });
    for (let i = 0; i < m; i++) {
      const u = comp[i];
      outX[u] = cx + xArr[u];
      outY[u] = cy + yArr[u];
    }
  }

  // Re-center connected nodes around origin and measure outer connected boundary.
  let sumX = 0;
  let sumY = 0;
  const connectedTotal = n - orphans.length;
  if (connectedTotal > 0) {
    for (let i = 0; i < n; i++) {
      if (adj[i].length > 0) {
        sumX += outX[i];
        sumY += outY[i];
      }
    }
    const meanX = sumX / connectedTotal;
    const meanY = sumY / connectedTotal;
    let outerR = 0;
    for (let i = 0; i < n; i++) {
      if (adj[i].length > 0) {
        outX[i] -= meanX;
        outY[i] -= meanY;
        const r = Math.hypot(outX[i], outY[i]);
        if (r > outerR) outerR = r;
      }
    }
    // Seed orphans snugly outside the connected boundary (no empty moat).
    const baseR2 = Math.max(120 * 120, outerR * outerR * 0.72);
    for (let i = 0; i < orphans.length; i++) {
      const u = orphans[i];
      const a = i * GOLDEN_ANGLE;
      const r = Math.sqrt(baseR2 + (i + 1) * 620);
      outX[u] = Math.cos(a) * r;
      outY[u] = Math.sin(a) * r;
    }
  } else {
    for (let i = 0; i < orphans.length; i++) {
      const u = orphans[i];
      const a = i * GOLDEN_ANGLE;
      const r = 24 * Math.sqrt(i);
      outX[u] = Math.cos(a) * r;
      outY[u] = Math.sin(a) * r;
    }
  }

  return { x: outX, y: outY };
}

export function createGraphLayout(
  graph: DocumentGraph,
  previous: LayoutNode[] = [],
  physics: GraphPhysics = graphPhysics,
) {
  const old = new Map(previous.map((node) => [node.id, node]));
  const count = graph.nodes.length;
  const seeded = seedInitialPositions(graph, old);
  const nodes: LayoutNode[] = graph.nodes.map((node, i) => ({
    ...node,
    x: seeded.x[i],
    y: seeded.y[i],
    vx: 0,
    vy: 0,
  }));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const edges: LayoutEdge[] = graph.edges.map((edge) => ({
    ...edge,
    source: byId.get(edge.source)!,
    target: byId.get(edge.target)!,
  }));
  const large = count > 600;
  const veryLarge = count > 1500;
  const collide = forceCollide<LayoutNode>(
    (node) => nodeRadius(node) + (veryLarge ? 20 : graphPhysics.collision),
  ).iterations(count > 300 ? 1 : 2);
  // Scale collision impulse strictly linearly with alpha so the balance between
  // collision, repulsion, springs, and gravity is invariant across all alpha
  // values. Reheating on drag then nudges neighbours smoothly on one unified
  // plane without causing settled clusters to implode or jump.
  let collideNodes: LayoutNode[] = nodes;
  const alphaScaledCollide = Object.assign(
    (alpha: number) => {
      collide.strength(alpha * 0.9);
      collide(alpha);
      // Cap per-tick displacement to prevent sudden velocity spikes on rapid drags.
      const maxSpeed = 30 * Math.max(0.12, alpha);
      const maxSpeedSq = maxSpeed * maxSpeed;
      for (let i = 0; i < collideNodes.length; i++) {
        const node = collideNodes[i];
        const vx = node.vx ?? 0;
        const vy = node.vy ?? 0;
        const speedSq = vx * vx + vy * vy;
        if (speedSq > maxSpeedSq) {
          const scale = maxSpeed / Math.sqrt(speedSq);
          node.vx = vx * scale;
          node.vy = vy * scale;
        }
      }
    },
    {
      initialize(nextNodes: LayoutNode[], random: () => number) {
        collideNodes = nextNodes;
        collide.initialize(nextNodes, random);
      },
    },
  );
  const simulation = forceSimulation(nodes)
    .force('center-x', forceX(0).strength(physics.center))
    .force('center-y', forceY(0).strength(physics.center))
    .force(
      'repulsion',
      createSmoothManyBodyForce<LayoutNode>({
        strength: -physics.repulsion,
        distanceMin: 12,
        distanceMax: 900,
        theta: large ? 0.95 : 0.9,
      }),
    )
    .force(
      'links',
      forceLink<LayoutNode, LayoutEdge>(edges)
        .id((node) => node.id)
        .distance(physics.distance)
        .strength(physics.attraction),
    )
    .force('collision', alphaScaledCollide)
    .velocityDecay(large ? 0.38 : graphPhysics.damping)
    .alphaDecay(0.0228)
    .stop();
  return { nodes, edges, simulation };
}
