<script setup lang="ts">
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window, document } = useWindowContext();
const ResizeObserver = (window as Window & typeof globalThis).ResizeObserver;
const MutationObserver = (window as Window & typeof globalThis).MutationObserver;
import { t } from '@tano.page/workbench/i18n';
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  reactive,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { Focus, GitFork, Minus, Plus, Settings2, X } from 'lucide-vue-next';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { graphDocuments } from '@tano.page/workspace/documents/document-graph';
import { graphPhysics } from '../graph-layout';
import type { GraphContentUpdate, GraphUiSnapshot } from '../graph/graph-engine';
import { GraphHost } from '../graph/graph-host';
import { defaultGraphTheme, type GraphTheme } from '../graph/graph-renderer';
import RelationGraphSkeleton from './RelationGraphSkeleton.vue';

const props = withDefaults(defineProps<{ controlsTarget?: string; openInNewTab?: boolean }>(), {
  openInNewTab: true,
});

const READ_CONCURRENCY = 4;
const READ_BATCH_SIZE = 16;

const store = useWorkspaceStore();
const host = ref<HTMLElement>();
const viewport = ref<HTMLCanvasElement>();
const canvasKey = ref(0);
const size = reactive({ width: 800, height: 600 });
const physics = reactive({ ...graphPhysics });
const showOrphans = ref(true);
const settings = ref(false);
const loading = ref(true);
const failed = ref<string[]>([]);
const visible = ref(false);
const allowWorker = ref(true);

const snapshot = shallowRef<GraphUiSnapshot>({
  nodeCount: 0,
  visibleNodeCount: 0,
  edgeCount: 0,
  orphanCount: 0,
  camera: { x: 0, y: 0, k: 1 },
  hovered: null,
  focused: null,
  dragging: false,
  panning: false,
  zooming: false,
  settling: false,
  cursor: 'grab',
});

// Track file stamps on the main thread only to skip reading unchanged files.
// Parsed links, graph structure, force layout, and canvas rendering live in GraphHost/Worker.
const stampCache = new Map<string, { stamp: string; draft: string | undefined }>();
let revision = 0;
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
let observer: ResizeObserver | undefined;
let themeObserver: MutationObserver | undefined;
let motionQuery: MediaQueryList | undefined;
let activePointerId: number | undefined;
let cachedCanvasRect: { left: number; top: number; width: number; height: number } | null = null;
let documentVisible = typeof document === 'undefined' ? true : !document.hidden;

const graphHost = new GraphHost({
  onSnapshot: (next) => {
    snapshot.value = next;
  },
  onOpenNode: (id) => {
    openNode(id);
  },
  onWorkerFailed: () => {
    // Self-heal by remounting the canvas in local budgeted fallback mode.
    allowWorker.value = false;
    stampCache.clear();
    canvasKey.value += 1;
    void nextTick(() => {
      mountCanvas();
      graphHost.setReducedMotion(readReducedMotion());
      graphHost.setVisible(isEffectivelyVisible());
      graphHost.setPhysics(physics);
      graphHost.setShowOrphans(showOrphans.value);
      void reload();
    });
  },
});

const activeNode = computed(() => snapshot.value.focused ?? snapshot.value.hovered);
const showSkeleton = computed(() =>
  Boolean(
    store.workspaceLoading?.objects ||
      store.workspaceLoading?.relations ||
      (loading.value && !snapshot.value.nodeCount),
  ),
);
const viewportAriaLabel = computed(() => {
  const node = activeNode.value;
  if (!node) return t('文档关系网络，可拖动节点；方向键平移，加减键缩放，0 键居中');
  const base = t('打开文档：{0}，{1} 条连线', [node.label, node.degree]);
  if (!node.neighbours.length) return base;
  return `${base}：${node.neighbours.slice(0, 8).join('、')}${node.neighbours.length > 8 ? '…' : ''}`;
});

function isEffectivelyVisible(): boolean {
  return visible.value && documentVisible;
}

function readTheme(): GraphTheme {
  const target = host.value ?? document.documentElement;
  if (!target || typeof window.getComputedStyle !== 'function') {
    return { ...defaultGraphTheme };
  }
  const style = window.getComputedStyle(target);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    paper: read('--paper', defaultGraphTheme.paper),
    edge: read('--graph-edge', defaultGraphTheme.edge),
    node: read('--graph-node', defaultGraphTheme.node),
    orphan: read('--graph-orphan', defaultGraphTheme.orphan),
    accent: read('--green', defaultGraphTheme.accent),
    label: read('--text-secondary', defaultGraphTheme.label),
    fontFamily: style.fontFamily || defaultGraphTheme.fontFamily,
  };
}

function readReducedMotion(): boolean {
  if (document?.documentElement?.getAttribute('data-motion') === 'reduced') return true;
  return Boolean(motionQuery?.matches);
}

function syncTheme() {
  graphHost.setTheme(readTheme());
  graphHost.setReducedMotion(readReducedMotion());
}

function mountCanvas() {
  invalidateCanvasRect();
  const canvas = viewport.value;
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  graphHost.mount(canvas, size.width, size.height, dpr, readTheme(), allowWorker.value);
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function reload() {
  const workspace = store.workspace;
  if (!visible.value) return;
  if (!workspace) {
    loading.value = false;
    return;
  }
  const version = ++revision;
  const expected = { id: workspace.id, path: workspace.path };
  const files = graphDocuments(workspace.files);
  const errors: string[] = [];
  const draftById = new Map<string, string>();
  for (const doc of store.documents) draftById.set(doc.id, doc.content);

  // Prune deleted files from cache first.
  const currentIds = new Set(files.map((file) => file.id));
  const removedIds: string[] = [];
  for (const id of stampCache.keys()) {
    if (!currentIds.has(id)) {
      stampCache.delete(id);
      removedIds.push(id);
    }
  }
  if (removedIds.length) graphHost.removeCachedIds(removedIds);

  // Identify only files whose metadata or draft content actually changed.
  const pending: { file: (typeof files)[number]; stamp: string; draft: string | undefined }[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const stamp = `${file.path}\0${file.size}\0${file.modified}`;
    const draft = draftById.get(file.id);
    const cached = stampCache.get(file.id);
    if (!cached || cached.stamp !== stamp || cached.draft !== draft) {
      pending.push({ file, stamp, draft });
    }
  }

  loading.value = true;

  // Read changed files in small bounded batches so I/O stays non-blocking and
  // the Worker can parse Markdown links in parallel with subsequent reads.
  for (let offset = 0; offset < pending.length; offset += READ_BATCH_SIZE) {
    if (version !== revision || !visible.value) return;
    const chunk = pending.slice(offset, offset + READ_BATCH_SIZE);
    const updates: GraphContentUpdate[] = [];
    let cursor = 0;

    const workerTask = async () => {
      while (cursor < chunk.length) {
        if (version !== revision || !visible.value) return;
        const item = chunk[cursor++];
        try {
          const content =
            item.draft !== undefined
              ? item.draft
              : await store.readGraphDocument(expected, item.file);
          if (version !== revision || !visible.value) return;
          updates.push({
            id: item.file.id,
            stamp: item.stamp,
            draft: item.draft,
            content,
          });
          stampCache.set(item.file.id, { stamp: item.stamp, draft: item.draft });
        } catch {
          stampCache.delete(item.file.id);
          graphHost.removeCachedIds([item.file.id]);
          errors.push(item.file.path);
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(READ_CONCURRENCY, chunk.length) },
      () => workerTask(),
    );
    await Promise.all(workers);

    if (version !== revision || !visible.value) return;
    if (updates.length) graphHost.ingestContents(updates);
    if (pending.length > READ_BATCH_SIZE && offset + READ_BATCH_SIZE < pending.length) {
      await yieldToUi();
    }
  }

  if (
    version !== revision ||
    !visible.value ||
    store.workspace?.id !== expected.id ||
    store.workspace.path !== expected.path
  )
    return;

  await graphHost.commitGraph(files, store.relations);

  if (
    version !== revision ||
    !visible.value ||
    store.workspace?.id !== expected.id ||
    store.workspace.path !== expected.path
  )
    return;

  failed.value = errors;
  loading.value = false;
}

function scheduleReload() {
  revision++;
  clearTimeout(reloadTimer);
  if (visible.value) reloadTimer = setTimeout(() => void reload(), 140);
}

function refresh() {
  stampCache.clear();
  graphHost.clearCache();
  void reload();
}

// When deactivated inside KeepAlive, returning null dynamically unsubscribes from
// workspace.files, documents, and relations so editing in other tabs has zero overhead.
watch(
  () => {
    if (!visible.value) return null;
    const ws = store.workspace;
    const files = ws?.files;
    let fileDigest = '';
    if (files) {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        fileDigest += `${f.id}:${f.path}:${f.size}:${f.modified};`;
      }
    }
    const docs = store.documents;
    const docRefs: string[] = [];
    for (let i = 0; i < docs.length; i++) {
      docRefs.push(docs[i].id, docs[i].content);
    }
    const relations = store.relations;
    let relDigest = '';
    for (let i = 0; i < relations.length; i++) {
      const r = relations[i];
      relDigest += `${r.id}:${r.source.type}:${r.source.id}:${r.target.type}:${r.target.id};`;
    }
    return {
      scope: `${ws?.id ?? ''}|${ws?.path ?? ''}`,
      fileDigest,
      docRefs,
      relDigest,
    };
  },
  (next, prev) => {
    if (!next || !prev) return;
    if (
      next.scope !== prev.scope ||
      next.fileDigest !== prev.fileDigest ||
      next.relDigest !== prev.relDigest ||
      next.docRefs.length !== prev.docRefs.length ||
      next.docRefs.some((value, index) => value !== prev.docRefs[index])
    ) {
      scheduleReload();
    }
  },
);

watch(physics, () => {
  graphHost.setPhysics(physics);
});

watch(showOrphans, (value) => {
  graphHost.setShowOrphans(value);
});

function invalidateCanvasRect() {
  cachedCanvasRect = null;
}

function readCanvasRect(force = false) {
  const el = viewport.value;
  if (!el) return null;
  if (!force && cachedCanvasRect && cachedCanvasRect.width > 0 && cachedCanvasRect.height > 0) {
    return cachedCanvasRect;
  }
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) {
    cachedCanvasRect = null;
    return null;
  }
  cachedCanvasRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  return cachedCanvasRect;
}

function localPoint(event: { clientX: number; clientY: number }, refreshRect = false) {
  const rect = readCanvasRect(refreshRect);
  if (!rect) return { x: size.width / 2, y: size.height / 2 };
  return {
    x: ((event.clientX - rect.left) * size.width) / rect.width,
    y: ((event.clientY - rect.top) * size.height) / rect.height,
  };
}

function fit() {
  graphHost.fit();
}

function zoom(factor: number) {
  graphHost.zoom(factor);
}

function wheel(event: WheelEvent) {
  const pt = localPoint(event, true);
  graphHost.wheel(event.deltaY, event.deltaMode, pt.x, pt.y);
}

function startGesture(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary || activePointerId !== undefined) return;
  event.preventDefault();
  viewport.value?.focus({ preventScroll: true });
  activePointerId = event.pointerId;
  viewport.value?.setPointerCapture?.(event.pointerId);
  const pt = localPoint(event, true);
  graphHost.pointerDown(event.pointerId, pt.x, pt.y);
}

function moveGesture(event: PointerEvent) {
  const pt = localPoint(event);
  graphHost.pointerMove(event.pointerId, pt.x, pt.y, event.timeStamp);
}

function pointerEnter() {
  readCanvasRect(true);
}

function releasePointerCapture(pointerId: number) {
  if (viewport.value?.hasPointerCapture?.(pointerId)) {
    viewport.value.releasePointerCapture(pointerId);
  }
}

function cancelGesture() {
  if (activePointerId !== undefined) {
    releasePointerCapture(activePointerId);
    activePointerId = undefined;
  }
  graphHost.cancelGesture();
}

function endGesture(event: PointerEvent, cancelled = false) {
  if (activePointerId === undefined || activePointerId !== event.pointerId) return;
  releasePointerCapture(event.pointerId);
  activePointerId = undefined;
  graphHost.pointerUp(event.pointerId, cancelled, Boolean(event.ctrlKey || event.metaKey));
}

function pointerLeave() {
  invalidateCanvasRect();
  if (activePointerId === undefined) graphHost.pointerLeave();
}

function openNode(id: string) {
  const file = store.workspace?.files.find((file) => file.id === id);
  if (file) void (props.openInNewTab ? store.openFileInNewTab(file) : store.openFile(file));
}

function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    cancelGesture();
    settings.value = false;
    graphHost.clearSelection();
    return;
  }
  if (event.target !== viewport.value) return;
  if (event.key === '+' || event.key === '=') graphHost.zoom(1.2);
  else if (event.key === '-') graphHost.zoom(1 / 1.2);
  else if (event.key === '0') graphHost.fit();
  else if (event.key === 'ArrowLeft') graphHost.panBy(40, 0);
  else if (event.key === 'ArrowRight') graphHost.panBy(-40, 0);
  else if (event.key === 'ArrowUp') graphHost.panBy(0, 40);
  else if (event.key === 'ArrowDown') graphHost.panBy(0, -40);
  else if (event.key === 'Tab' && snapshot.value.visibleNodeCount > 0) {
    graphHost.focusNextNode(event.shiftKey);
  } else if (event.key === 'Enter' || event.key === ' ') {
    graphHost.openFocusedNode();
  } else return;
  event.preventDefault();
}

function onVisibilityChange() {
  documentVisible = !document.hidden;
  graphHost.setVisible(isEffectivelyVisible());
}

function activate() {
  if (visible.value) return;
  visible.value = true;
  invalidateCanvasRect();
  syncTheme();
  graphHost.setVisible(isEffectivelyVisible());
  void reload();
}

function deactivate() {
  visible.value = false;
  invalidateCanvasRect();
  revision++;
  clearTimeout(reloadTimer);
  cancelGesture();
  graphHost.setVisible(false);
}

onMounted(() => {
  if (host.value) {
    const rect = host.value.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      size.width = rect.width;
      size.height = rect.height;
    }
  }
  mountCanvas();
  graphHost.setPhysics(physics);
  graphHost.setShowOrphans(showOrphans.value);

  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        size.width = rect.width;
        size.height = rect.height;
        invalidateCanvasRect();
        graphHost.resize(rect.width, rect.height, window.devicePixelRatio || 1);
      }
    });
    if (host.value) observer.observe(host.value);
  }

  window.addEventListener('resize', invalidateCanvasRect);

  if (typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    motionQuery.addEventListener?.('change', syncTheme);
  }

  if (typeof MutationObserver === 'function' && document.documentElement) {
    themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-motion'],
    });
  }

  document.addEventListener('visibilitychange', onVisibilityChange);
  activate();
});

onActivated(activate);
onDeactivated(deactivate);

onBeforeUnmount(() => {
  deactivate();
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('resize', invalidateCanvasRect);
  motionQuery?.removeEventListener?.('change', syncTheme);
  observer?.disconnect();
  themeObserver?.disconnect();
  graphHost.dispose();
});

defineExpose({ graphHost, snapshot });
</script>

<template>
  <main
    ref="host"
    class="relation-graph"
    :class="{ 'has-topbar': controlsTarget }"
    :aria-label="t('关系图谱')"
  >
    <div class="component-loading-content">
      <canvas
        :key="canvasKey"
        ref="viewport"
        class="graph-viewport"
        :class="{
          'is-dragging': snapshot.dragging,
          'is-panning': snapshot.panning,
          'is-zooming': snapshot.zooming,
          'is-hovering': Boolean(snapshot.hovered),
          'is-focused': Boolean(snapshot.focused),
          'is-obscured': showSkeleton,
        }"
        :style="{ cursor: snapshot.cursor }"
        :data-node-count="snapshot.visibleNodeCount"
        :data-edge-count="snapshot.edgeCount"
        :data-highlighted="activeNode?.id ?? ''"
        :data-focused="snapshot.focused?.id ?? ''"
        :data-hovered="snapshot.hovered?.id ?? ''"
        :data-camera="`${snapshot.camera.x.toFixed(2)},${snapshot.camera.y.toFixed(2)},${snapshot.camera.k.toFixed(4)}`"
        :title="snapshot.hovered?.path ?? undefined"
        tabindex="0"
        role="application"
        :aria-label="viewportAriaLabel"
        @pointerenter="pointerEnter"
        @pointerdown="startGesture"
        @pointermove="moveGesture"
        @pointerup="endGesture($event)"
        @pointercancel="endGesture($event, true)"
        @lostpointercapture="cancelGesture"
        @pointerleave="pointerLeave"
        @wheel.prevent="wheel"
        @keydown="keyboard"
      />
      <Transition name="graph-skeleton-fade">
        <RelationGraphSkeleton v-if="showSkeleton" overlay />
      </Transition>
      <Teleport v-if="visible" :to="controlsTarget ?? document.body" :disabled="!controlsTarget" defer>
        <div
          class="graph-controls"
          :class="{ 'graph-controls-inline': controlsTarget }"
          role="group"
          :aria-label="t('图谱操作')"
        >
          <button
            class="icon-button"
            :data-tooltip="t('布局设置')"
            :aria-label="t('布局设置')"
            :aria-expanded="settings"
            @click="settings = !settings"
          >
            <Settings2 :size="17" />
          </button>
          <button
            class="icon-button"
            :data-tooltip="t('放大')"
            :aria-label="t('放大图谱')"
            @click="zoom(1.25)"
          >
            <Plus :size="17" />
          </button>
          <button
            class="icon-button"
            :data-tooltip="t('缩小')"
            :aria-label="t('缩小图谱')"
            @click="zoom(0.8)"
          >
            <Minus :size="17" />
          </button>
          <button
            class="icon-button"
            :data-tooltip="t('适应窗口 · 0')"
            :aria-label="t('图谱居中')"
            @click="fit"
          >
            <Focus :size="17" />
          </button>
        </div>
      </Teleport>
      <section
        v-if="settings"
        class="graph-settings"
        :aria-label="t('布局设置')"
        @keydown.esc.stop="settings = false"
      >
        <header>
          <strong>{{ t('布局设置') }}</strong
          ><button class="icon-button" :aria-label="t('关闭布局设置')" @click="settings = false">
            <X :size="15" />
          </button>
        </header>
        <label class="graph-toggle"
          >{{ t('显示孤立节点') }}<input
            v-model="showOrphans"
            :aria-label="t('显示孤立节点')"
            type="checkbox"
        /></label>
        <label
          >{{ t('向心力') }}<input
            v-model.number="physics.center"
            :aria-label="t('向心力')"
            type="range"
            min="0.002"
            max="0.08"
            step="0.002"
        /></label>
        <label
          >{{ t('吸引力') }}<input
            v-model.number="physics.attraction"
            :aria-label="t('吸引力')"
            type="range"
            min="0.02"
            max="0.4"
            step="0.01"
        /></label>
        <label
          >{{ t('斥力') }}<input
            v-model.number="physics.repulsion"
            :aria-label="t('斥力')"
            type="range"
            min="0"
            max="1200"
            step="20"
        /></label>
        <label
          >{{ t('连线长度') }}<input
            v-model.number="physics.distance"
            :aria-label="t('连线长度')"
            type="range"
            min="50"
            max="240"
            step="5"
        /></label>
        <button class="graph-reset" @click="Object.assign(physics, graphPhysics); showOrphans = true">
          {{ t('恢复默认布局参数') }}
        </button>
      </section>
      <div v-if="!showSkeleton && !snapshot.nodeCount" class="graph-empty">
        <GitFork :size="32" />
        <p>{{ t('工作区还没有 Markdown 文档') }}</p>
        <span>{{ t('创建文档后，即可在这里查看它们的关系。') }}</span>
      </div>
      <div
        v-if="failed.length || store.relationError"
        class="graph-warning"
        role="status"
        :title="failed.join('\n')"
      >
        {{ failed.length ? t('有 {0} 篇文档未能读取，图谱可能不完整。', [failed.length]) : ''
        }}{{ store.relationError }}
        <button @click="refresh">{{ t('重试') }}</button>
      </div>
    </div>
  </main>
</template>

<style scoped>
.relation-graph {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  border-top-left-radius: var(--workspace-pane-surface-radius, 0px);
  background: transparent;
  contain: layout style paint;
  isolation: isolate;
}
.component-loading-content {
  position: relative;
  width: 100%;
  height: 100%;
}
.graph-viewport {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  user-select: none;
  cursor: grab;
  transition: opacity var(--motion-base, 220ms) var(--ease-standard, cubic-bezier(0.2, 0, 0, 1));
}
.graph-viewport.is-obscured {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .graph-viewport {
    transition: none;
  }
}
:global(:root[data-motion='reduced']) .graph-viewport {
  transition: none;
}
.graph-viewport.is-panning,
.graph-viewport.is-dragging {
  cursor: grabbing;
}
.graph-viewport:focus-visible {
  outline: 1px solid var(--line);
  outline-offset: -2px;
}
.graph-skeleton-fade-leave-active {
  transition: opacity var(--motion-base, 220ms) var(--ease-standard, cubic-bezier(0.2, 0, 0, 1));
}
.graph-skeleton-fade-leave-to {
  opacity: 0;
}
.graph-controls {
  position: absolute;
  right: 16px;
  top: 10px;
  z-index: 2;
  display: flex;
  gap: 3px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
}
.graph-controls .icon-button {
  width: 29px;
  height: 29px;
}
.graph-controls-inline {
  position: static;
  padding: 0;
  border: 0;
  background: transparent;
}
.has-topbar .graph-settings {
  top: var(--topbar-height, var(--workbench-topbar-height));
  right: 8px;
}
.graph-settings {
  position: absolute;
  top: 58px;
  right: 16px;
  width: 242px;
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper);
  box-shadow: 0 5px 24px #0000000c;
  font-size: 12px;
}
.graph-settings header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.graph-settings label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
}
.graph-settings input[type='range'] {
  width: 130px;
  accent-color: var(--green);
}
.graph-settings .graph-toggle input[type='checkbox'] {
  width: 15px;
  height: 15px;
  accent-color: var(--green);
  cursor: pointer;
}
.graph-reset {
  color: var(--muted);
  margin-top: 8px;
  padding: 6px 0;
}
.graph-empty {
  position: absolute;
  top: 45%;
  width: 100%;
  text-align: center;
  color: var(--muted);
  pointer-events: none;
}
.graph-empty p {
  font-size: 14px;
  color: var(--text-secondary);
}
.graph-empty span {
  font-size: 12px;
}
.graph-warning {
  position: absolute;
  bottom: 20px;
  left: 20px;
  right: 20px;
  padding: 8px 12px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: 12px;
}
.graph-warning button {
  color: var(--green);
  text-decoration: underline;
}
@media (max-width: 600px) {
  .graph-controls {
    right: 12px;
  }
  .graph-settings {
    right: 12px;
  }
}
</style>
