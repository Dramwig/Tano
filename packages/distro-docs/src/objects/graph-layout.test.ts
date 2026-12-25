import { expect, it } from 'vitest';
import { createGraphDirectionForce, createGraphLayout } from './graph-layout';

it('turns steep directed edges with no radial impulse or position target', () => {
  const layout = createGraphLayout({
    nodes: ['source', 'target'].map((id) => ({ id, path: id, label: id, degree: 1 })),
    edges: [{ id: 'edge', source: 'source', target: 'target' }],
  });
  const [source, target] = layout.nodes;
  source.x = 30;
  source.y = -20;
  target.x = 40;
  target.y = 130;
  source.vx = source.vy = target.vx = target.vy = 0;
  createGraphDirectionForce(layout.edges)(1);
  const vx = target.vx! - source.vx!;
  const vy = target.vy! - source.vy!;
  expect(vx).toBeGreaterThan(0);
  expect(vy).toBeLessThan(0);
  expect(vx * 10 + vy * 150).toBeCloseTo(0);
  expect(source.vx! + target.vx!).toBeCloseTo(0);
  expect(source.vy! + target.vy!).toBeCloseTo(0);
  // A short, already horizontal edge must not be pulled apart.
  source.x = source.y = target.y = 0;
  target.x = 0.5;
  source.vx = source.vy = target.vx = target.vy = 0;
  createGraphDirectionForce(layout.edges)(1);
  expect([source.vx, source.vy, target.vx, target.vy]).toEqual([0, 0, 0, 0]);
});

it('settles connected and isolated nodes to finite positions and reacts to dragging', () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    id: String(i),
    path: `${i}.md`,
    label: String(i),
    degree: i < 10 ? 1 : 0,
  }));
  const edges = Array.from({ length: 9 }, (_, i) => ({
    id: String(i),
    source: '0',
    target: String(i + 1),
  }));
  const layout = createGraphLayout({ nodes, edges });
  layout.simulation.tick(250);
  expect(layout.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(
    true,
  );
  expect(
    new Set(layout.nodes.map((node) => `${node.x.toFixed(2)},${node.y.toFixed(2)}`)).size,
  ).toBe(60);
  const neighbour = { x: layout.nodes[1].x, y: layout.nodes[1].y };
  layout.nodes[0].fx = 400;
  layout.nodes[0].fy = 150;
  layout.simulation.alpha(0.8).tick(80);
  expect(layout.nodes[0].x).toBe(400);
  expect(layout.nodes[0].y).toBe(150);
  expect(
    Math.hypot(layout.nodes[1].x - neighbour.x, layout.nodes[1].y - neighbour.y),
  ).toBeGreaterThan(10);
  const changed = createGraphLayout(
    { nodes: nodes.map((node) => ({ ...node, path: `renamed/${node.path}` })), edges },
    layout.nodes,
  );
  expect(changed.nodes[0].x).toBe(400);
  expect(changed.nodes[0].fx).toBeUndefined();
  layout.simulation.stop();
  changed.simulation.stop();
});

it('keeps dense large graphs calm without explosive jumps when dragging a node', () => {
  const count = 1000;
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    path: `${i}.md`,
    label: String(i),
    degree: i < 700 ? 6 : 0,
  }));
  const edges = [];
  for (let i = 0; i < 700; i++) {
    for (let k = 1; k <= 3; k++) {
      edges.push({ id: `${i}-${k}`, source: String(i), target: String((i + k * 7) % 700) });
    }
  }
  const layout = createGraphLayout({ nodes, edges });
  layout.simulation.tick(200);

  // Reheat as if dragging node 0 by 100px: no node should suffer violent per-tick jumps.
  layout.nodes[0].fx = layout.nodes[0].x + 100;
  layout.nodes[0].fy = layout.nodes[0].y;
  layout.simulation.alpha(0.1).alphaTarget(0.1);

  let peakJump = 0;
  for (let t = 0; t < 15; t++) {
    const prevX = layout.nodes.map((n) => n.x);
    const prevY = layout.nodes.map((n) => n.y);
    layout.simulation.tick(1);
    for (let i = 1; i < count; i++) {
      const dist = Math.hypot(layout.nodes[i].x - prevX[i], layout.nodes[i].y - prevY[i]);
      if (dist > peakJump) peakJump = dist;
    }
  }
  expect(peakJump).toBeLessThan(8);
  layout.simulation.stop();
});

it('separates weakly bridged clusters and avoids orphan ring moats on initial layout', () => {
  const clusterSize = 180;
  const orphanSize = 140;
  const total = clusterSize * 2 + orphanSize;
  const nodes = Array.from({ length: total }, (_, i) => ({
    id: String(i),
    path: `${i}.md`,
    label: String(i),
    degree: 0,
  }));
  const edges: { id: string; source: string; target: string }[] = [];
  let seed = 7;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const connect = (a: number, b: number) => {
    if (a === b) return;
    edges.push({ id: `${a}-${b}-${edges.length}`, source: String(a), target: String(b) });
    nodes[a].degree++;
    nodes[b].degree++;
  };
  for (let c = 0; c < 2; c++) {
    const base = c * clusterSize;
    for (let i = 0; i < clusterSize; i++) {
      connect(base + i, base + (i % 10));
      connect(base + i, base + Math.floor(nextRand() * clusterSize));
      connect(base + i, base + Math.floor(nextRand() * clusterSize));
    }
  }
  // Bridge the two clusters with 3 cross-edges so they form one connected component.
  connect(0, clusterSize);
  connect(1, clusterSize + 1);
  connect(2, clusterSize + 2);

  const layout = createGraphLayout({ nodes, edges });
  layout.simulation.tick(120);

  let c0x = 0, c0y = 0, c1x = 0, c1y = 0;
  for (let i = 0; i < clusterSize; i++) {
    c0x += layout.nodes[i].x;
    c0y += layout.nodes[i].y;
    c1x += layout.nodes[clusterSize + i].x;
    c1y += layout.nodes[clusterSize + i].y;
  }
  c0x /= clusterSize;
  c0y /= clusterSize;
  c1x /= clusterSize;
  c1y /= clusterSize;
  const separation = Math.hypot(c1x - c0x, c1y - c0y);
  let r0 = 0, r1 = 0;
  for (let i = 0; i < clusterSize; i++) {
    r0 += Math.hypot(layout.nodes[i].x - c0x, layout.nodes[i].y - c0y);
    r1 += Math.hypot(layout.nodes[clusterSize + i].x - c1x, layout.nodes[clusterSize + i].y - c1y);
  }
  r0 /= clusterSize;
  r1 /= clusterSize;
  // The two clusters must settle apart rather than staying interleaved on top of each other.
  expect(separation).toBeGreaterThan((r0 + r1) * 0.85);

  // Orphans must sit naturally near the connected perimeter without a huge empty moat.
  const connR = layout.nodes
    .slice(0, clusterSize * 2)
    .map((n) => Math.hypot(n.x, n.y))
    .sort((a, b) => a - b);
  const orphR = layout.nodes
    .slice(clusterSize * 2)
    .map((n) => Math.hypot(n.x, n.y))
    .sort((a, b) => a - b);
  const connP95 = connR[Math.floor(connR.length * 0.95)];
  const orphP10 = orphR[Math.floor(orphR.length * 0.1)];
  expect(orphP10 - connP95).toBeLessThan(200);

  layout.simulation.stop();
});
