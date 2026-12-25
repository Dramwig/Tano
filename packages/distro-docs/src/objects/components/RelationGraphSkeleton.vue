<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n';

defineOptions({ inheritAttrs: false });

withDefaults(defineProps<{ overlay?: boolean }>(), { overlay: false });

interface SkeletonNode {
  cx: number;
  cy: number;
  r: number;
  delay: string;
}

interface SkeletonEdge {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  delay: string;
}

const VIEWBOX_SIZE = 440;
const CENTER = VIEWBOX_SIZE / 2;
const RADIUS = 196;
const CYCLE_SECONDS = 2.8;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function waveDelay(nx: number, ny: number): string {
  const dist = Math.hypot(nx, ny);
  const phase = dist * 0.62 + (nx * 0.48 + ny * 0.38) * 0.38;
  const lag = (((phase * 1.15) % CYCLE_SECONDS) + CYCLE_SECONDS) % CYCLE_SECONDS;
  const advance = (CYCLE_SECONDS - lag) % CYCLE_SECONDS;
  return `-${advance.toFixed(2)}s`;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function buildConstellation(): {
  connected: SkeletonNode[];
  orphans: SkeletonNode[];
  edges: SkeletonEdge[];
} {
  const rng = mulberry32(4217);
  const clusters = [
    { cx: -0.05, cy: -0.26, r: 0.34, count: 48 },
    { cx: 0.04, cy: 0.28, r: 0.32, count: 44 },
    { cx: -0.45, cy: 0.04, r: 0.2, count: 17 },
    { cx: 0.43, cy: -0.05, r: 0.19, count: 16 },
  ];

  const rawConnected: { nx: number; ny: number; r: number; cluster: number }[] = [];
  const connected: SkeletonNode[] = [];
  const edges: SkeletonEdge[] = [];

  for (let c = 0; c < clusters.length; c++) {
    const cluster = clusters[c];
    const startIdx = rawConnected.length;
    for (let i = 0; i < cluster.count; i++) {
      const angle = i * GOLDEN_ANGLE + (rng() - 0.5) * 0.42;
      const contour = 0.89 + 0.06 * Math.sin(angle * 2 + c * 1.7) + rng() * 0.15;
      const dist = Math.sqrt((i + 0.5) / cluster.count) * cluster.r * contour;
      const nx = cluster.cx + Math.cos(angle) * dist;
      const ny = cluster.cy + Math.sin(angle) * dist;
      const r = round(1.55 + Math.pow(rng(), 2.2) * 1.65);
      rawConnected.push({ nx, ny, r, cluster: c });
      connected.push({
        cx: round(CENTER + nx * RADIUS),
        cy: round(CENTER + ny * RADIUS),
        r,
        delay: waveDelay(nx, ny),
      });
    }

    for (let i = startIdx; i < rawConnected.length; i++) {
      let links = 0;
      const a = rawConnected[i];
      for (let j = i + 1; j < rawConnected.length && links < 2; j++) {
        const b = rawConnected[j];
        const dx = a.nx - b.nx;
        const dy = a.ny - b.ny;
        if (dx * dx + dy * dy < 0.022 && rng() < 0.42) {
          edges.push({
            x1: round(CENTER + a.nx * RADIUS),
            y1: round(CENTER + a.ny * RADIUS),
            x2: round(CENTER + b.nx * RADIUS),
            y2: round(CENTER + b.ny * RADIUS),
            delay: waveDelay((a.nx + b.nx) * 0.5, (a.ny + b.ny) * 0.5),
          });
          links++;
        }
      }
    }
  }

  // Add subtle bridges between adjacent clusters so the constellation reads as one connected graph.
  const bridgePairs: [number, number][] = [
    [0, 1],
    [0, 2],
    [1, 3],
  ];
  for (const [ca, cb] of bridgePairs) {
    let bestA = -1;
    let bestB = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < rawConnected.length; i++) {
      if (rawConnected[i].cluster !== ca) continue;
      for (let j = 0; j < rawConnected.length; j++) {
        if (rawConnected[j].cluster !== cb) continue;
        const dx = rawConnected[i].nx - rawConnected[j].nx;
        const dy = rawConnected[i].ny - rawConnected[j].ny;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestA = i;
          bestB = j;
        }
      }
    }
    if (bestA >= 0 && bestB >= 0) {
      const a = rawConnected[bestA];
      const b = rawConnected[bestB];
      edges.push({
        x1: round(CENTER + a.nx * RADIUS),
        y1: round(CENTER + a.ny * RADIUS),
        x2: round(CENTER + b.nx * RADIUS),
        y2: round(CENTER + b.ny * RADIUS),
        delay: waveDelay((a.nx + b.nx) * 0.5, (a.ny + b.ny) * 0.5),
      });
    }
  }

  const orphans: SkeletonNode[] = [];
  const haloCount = 72;
  for (let i = 0; i < haloCount; i++) {
    const angle = i * GOLDEN_ANGLE + 0.3;
    const dist = 0.68 + Math.sqrt((i + 1) / haloCount) * 0.3;
    const nx = Math.cos(angle) * dist;
    const ny = Math.sin(angle) * dist;
    orphans.push({
      cx: round(CENTER + nx * RADIUS),
      cy: round(CENTER + ny * RADIUS),
      r: round(1.2 + rng() * 0.3),
      delay: waveDelay(nx, ny),
    });
  }

  return { connected, orphans, edges };
}

const constellation = buildConstellation();
</script>

<template>
  <div
    class="graph-skeleton-overlay"
    :class="{ 'is-overlay': overlay }"
    role="status"
    aria-busy="true"
    :aria-label="t('正在构建关系图谱…')"
  >
    <svg
      class="graph-skeleton-figure"
      :viewBox="`0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`"
      aria-hidden="true"
    >
      <g class="graph-skeleton-edges">
        <line
          v-for="(edge, index) in constellation.edges"
          :key="`e-${index}`"
          :x1="edge.x1"
          :y1="edge.y1"
          :x2="edge.x2"
          :y2="edge.y2"
          :style="{ animationDelay: edge.delay }"
        />
      </g>
      <g class="graph-skeleton-orphans">
        <circle
          v-for="(node, index) in constellation.orphans"
          :key="`o-${index}`"
          :cx="node.cx"
          :cy="node.cy"
          :r="node.r"
          :style="{ animationDelay: node.delay }"
        />
      </g>
      <g class="graph-skeleton-nodes">
        <circle
          v-for="(node, index) in constellation.connected"
          :key="`n-${index}`"
          :cx="node.cx"
          :cy="node.cy"
          :r="node.r"
          :style="{ animationDelay: node.delay }"
        />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.graph-skeleton-overlay {
  position: relative;
  flex: 1;
  min-height: 0;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  padding: 28px 24px;
  border-top-left-radius: var(--workspace-pane-surface-radius, 0px);
  overflow: hidden;
  background: transparent;
  pointer-events: none;
  user-select: none;
}
.graph-skeleton-overlay.is-overlay {
  position: absolute;
  inset: 0;
  z-index: 1;
}
.graph-skeleton-figure {
  width: min(460px, 78%);
  height: min(460px, 100%);
  display: block;
}
.graph-skeleton-edges line {
  stroke: var(--graph-edge, #c5ccd1);
  stroke-width: 0.85;
  stroke-linecap: round;
  opacity: 0.1;
  animation: graph-skeleton-edge-breathe 2.8s ease-in-out infinite;
}
.graph-skeleton-orphans circle {
  fill: var(--graph-orphan, #b2b8be);
  opacity: 0.14;
  animation: graph-skeleton-orphan-breathe 2.8s ease-in-out infinite;
}
.graph-skeleton-nodes circle {
  fill: var(--graph-node, #626971);
  opacity: 0.16;
  animation: graph-skeleton-node-breathe 2.8s ease-in-out infinite;
}
@keyframes graph-skeleton-node-breathe {
  0%,
  100% {
    opacity: 0.16;
  }
  50% {
    opacity: 0.54;
  }
}
@keyframes graph-skeleton-orphan-breathe {
  0%,
  100% {
    opacity: 0.14;
  }
  50% {
    opacity: 0.42;
  }
}
@keyframes graph-skeleton-edge-breathe {
  0%,
  100% {
    opacity: 0.1;
  }
  50% {
    opacity: 0.36;
  }
}
@media (prefers-reduced-motion: reduce) {
  .graph-skeleton-edges line {
    animation: none;
    opacity: 0.22;
  }
  .graph-skeleton-orphans circle {
    animation: none;
    opacity: 0.28;
  }
  .graph-skeleton-nodes circle {
    animation: none;
    opacity: 0.34;
  }
}
:global(:root[data-motion='reduced']) .graph-skeleton-edges line {
  animation: none;
  opacity: 0.22;
}
:global(:root[data-motion='reduced']) .graph-skeleton-orphans circle {
  animation: none;
  opacity: 0.28;
}
:global(:root[data-motion='reduced']) .graph-skeleton-nodes circle {
  animation: none;
  opacity: 0.34;
}
</style>
