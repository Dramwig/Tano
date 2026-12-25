import type { SimulationNodeDatum } from 'd3-force';

interface QuadNode<T extends SimulationNodeDatum> {
  x0: number;
  y0: number;
  size: number;
  // Center of mass & total strength accumulated bottom-up.
  cx: number;
  cy: number;
  value: number;
  // Leaf data (linked list for coincident points) or 4 quadrant children.
  data?: T;
  next?: QuadNode<T>;
  children?: (QuadNode<T> | undefined)[];
}

const MAX_TREE_DEPTH = 26;

function createQuad<T extends SimulationNodeDatum>(x0: number, y0: number, size: number): QuadNode<T> {
  return { x0, y0, size, cx: 0, cy: 0, value: 0 };
}

function insertNode<T extends SimulationNodeDatum>(
  root: QuadNode<T>,
  node: T,
  x: number,
  y: number,
): void {
  let quad = root;
  let depth = 0;

  while (true) {
    if (!quad.children) {
      if (!quad.data) {
        quad.data = node;
        return;
      }
      const existing = quad.data;
      const ex = existing.x ?? 0;
      const ey = existing.y ?? 0;
      if (depth >= MAX_TREE_DEPTH || (Math.abs(ex - x) < 1e-6 && Math.abs(ey - y) < 1e-6)) {
        // Coincident points share a leaf chain so recursion always terminates.
        const leaf = createQuad<T>(quad.x0, quad.y0, quad.size);
        leaf.data = node;
        leaf.next = quad.next;
        quad.next = leaf;
        return;
      }
      // Subdivide leaf into 4 quadrants and re-insert existing point(s).
      const half = quad.size * 0.5;
      const mx = quad.x0 + half;
      const my = quad.y0 + half;
      const children: (QuadNode<T> | undefined)[] = [undefined, undefined, undefined, undefined];
      const eq = (ex >= mx ? 1 : 0) | (ey >= my ? 2 : 0);
      const child = createQuad<T>(
        eq & 1 ? mx : quad.x0,
        eq & 2 ? my : quad.y0,
        half,
      );
      child.data = existing;
      child.next = quad.next;
      children[eq] = child;
      quad.data = undefined;
      quad.next = undefined;
      quad.children = children;
    }

    const half = quad.size * 0.5;
    const mx = quad.x0 + half;
    const my = quad.y0 + half;
    const idx = (x >= mx ? 1 : 0) | (y >= my ? 2 : 0);
    let next = quad.children[idx];
    if (!next) {
      next = createQuad<T>(idx & 1 ? mx : quad.x0, idx & 2 ? my : quad.y0, half);
      next.data = node;
      quad.children[idx] = next;
      return;
    }
    quad = next;
    depth++;
  }
}

function accumulate<T extends SimulationNodeDatum>(quad: QuadNode<T>, strength: number): void {
  if (quad.children) {
    let val = 0;
    let weight = 0;
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < 4; i++) {
      const child = quad.children[i];
      if (!child) continue;
      accumulate(child, strength);
      if (child.value !== 0) {
        const c = Math.abs(child.value);
        val += child.value;
        weight += c;
        cx += c * child.cx;
        cy += c * child.cy;
      }
    }
    quad.value = val;
    if (weight > 0) {
      quad.cx = cx / weight;
      quad.cy = cy / weight;
    }
    return;
  }

  if (!quad.data) return;
  quad.cx = quad.data.x ?? 0;
  quad.cy = quad.data.y ?? 0;
  let count = 1;
  let cursor = quad.next;
  while (cursor) {
    count++;
    cursor = cursor.next;
  }
  quad.value = strength * count;
}

/**
 * Barnes-Hut many-body repulsion with a smooth C1 quadratic taper to zero at
 * distanceMax:
 *   F(r) = (strength / r) * (1 - r / distanceMax)^2   for r < distanceMax
 *
 * Unlike a hard distanceMax step cutoff (which traps loose nodes in concentric
 * circular rings at r = distanceMax) and unlike infinite-range 1/r (which blasts
 * unlinked orphan nodes out into a distant Saturn ring with an empty moat), the
 * smooth taper keeps repulsion strictly local and continuous everywhere.
 */
export function createSmoothManyBodyForce<T extends SimulationNodeDatum>(options: {
  strength: number;
  distanceMin?: number;
  distanceMax?: number;
  theta?: number;
}) {
  let nodes: T[] = [];
  const strength = options.strength;
  const distanceMin = options.distanceMin ?? 12;
  const distanceMax = options.distanceMax ?? 900;
  const theta = options.theta ?? 0.95;
  const dMin2 = distanceMin * distanceMin;
  const dMax2 = distanceMax * distanceMax;
  const invDMax = 1 / distanceMax;
  const theta2 = theta * theta;

  const force = (alpha: number) => {
    const n = nodes.length;
    if (n <= 1 || strength === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = nodes[i].x ?? 0;
      const y = nodes[i].y ?? 0;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const span = Math.max(maxX - minX, maxY - minY, 1) + 2;
    const root = createQuad<T>(minX - 1, minY - 1, span);
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      insertNode(root, node, node.x ?? 0, node.y ?? 0);
    }
    accumulate(root, strength);

    // Explicit stack avoids recursive closure overhead across thousands of nodes.
    const stack: QuadNode<T>[] = [];
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      const nx = node.x ?? 0;
      const ny = node.y ?? 0;
      let vx = node.vx ?? 0;
      let vy = node.vy ?? 0;

      stack.length = 0;
      stack.push(root);

      while (stack.length > 0) {
        const quad = stack.pop()!;
        if (quad.value === 0) continue;

        // Fast AABB distance check prunes entire subtrees beyond distanceMax.
        const closestX = nx < quad.x0 ? quad.x0 : nx > quad.x0 + quad.size ? quad.x0 + quad.size : nx;
        const closestY = ny < quad.y0 ? quad.y0 : ny > quad.y0 + quad.size ? quad.y0 + quad.size : ny;
        const bdx = closestX - nx;
        const bdy = closestY - ny;
        if (bdx * bdx + bdy * bdy >= dMax2) continue;

        let dx = quad.cx - nx;
        let dy = quad.cy - ny;
        let l = dx * dx + dy * dy;

        if (quad.children) {
          if ((quad.size * quad.size) / theta2 < l) {
            if (l < dMax2) {
              if (l < dMin2) l = Math.sqrt(dMin2 * l);
              const r = Math.sqrt(l);
              const t = 1 - r * invDMax;
              if (t > 0) {
                const k = (quad.value * alpha * t * t) / l;
                vx += dx * k;
                vy += dy * k;
              }
            }
            continue;
          }
          for (let c = 0; c < 4; c++) {
            const child = quad.children[c];
            if (child && child.value !== 0) stack.push(child);
          }
          continue;
        }

        if (l >= dMax2) continue;
        let cursor: QuadNode<T> | undefined = quad;
        while (cursor) {
          if (cursor.data && cursor.data !== node) {
            let lq = l;
            let lx = dx;
            let ly = dy;
            if (lq < 1e-6) {
              // Deterministic tiny nudge for coincident points.
              const angle = ((i * 2654435761) >>> 0) * 1e-6;
              lx = Math.cos(angle) * 1e-2;
              ly = Math.sin(angle) * 1e-2;
              lq = lx * lx + ly * ly;
            }
            if (lq < dMin2) lq = Math.sqrt(dMin2 * lq);
            const r = Math.sqrt(lq);
            const t = 1 - r * invDMax;
            if (t > 0) {
              const k = (strength * alpha * t * t) / lq;
              vx += lx * k;
              vy += ly * k;
            }
          }
          cursor = cursor.next;
        }
      }

      node.vx = vx;
      node.vy = vy;
    }
  };

  force.initialize = (nextNodes: T[]) => {
    nodes = nextNodes;
  };

  return force;
}
