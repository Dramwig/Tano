<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Ban,
  Check,
  ChevronRight,
  Copy,
  CornerLeftUp,
  Filter,
  Pause,
  Play,
  RefreshCw,
  SquareMousePointer,
} from 'lucide-vue-next';
import type { UiActResponse, UiCaptureResponse, UiStatePrimitive, UiTreeNode } from '@tano.page/protocol/ui-tree';
import { resolveWorkbenchUiTreeHost } from '@tano.page/workbench/runtime';
import { t } from '@tano.page/workbench/i18n/i18n';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import {
  buildElementIndex,
  createDomHighlighter,
  pickNodeAt,
  resolveHighlight,
} from '@tano.page/workbench/ui-tree/dom-highlight';
import UiTreeNodeRow from './UiTreeNodeRow.vue';

type ViewMode = 'tree' | 'compact' | 'json' | 'log';
type DetailTab = 'props' | 'actions';

interface ActionLogEntry {
  id: string;
  time: string;
  durationMs: number;
  nodeId: string;
  action: string;
  args: Record<string, unknown>;
  response: UiActResponse;
}

interface FlatRow {
  node: UiTreeNode;
  depth: number;
  path: UiTreeNode[];
}

const PANEL_TABS: readonly (readonly [ViewMode, string])[] = [
  ['tree', '语义树'],
  ['compact', 'Compact DSL'],
  ['json', 'JSON'],
  ['log', '动作日志'],
];

const host = resolveWorkbenchUiTreeHost();
const windowContext = useWindowContext();
/**
 * Auxiliary windows are popups driven by the main window's JS realm, so the
 * global `document` here is the main Tano window — the one we highlight in.
 */
const mainDocument = window.document;

const viewMode = ref<ViewMode>('tree');
const detailTab = ref<DetailTab>('props');
const revision = ref(0);
const focusedNodeId = ref<string | undefined>(undefined);
const rootNode = ref<UiTreeNode | null>(null);
const compactText = ref('');
const jsonText = ref('');
const selectedId = ref('workbench');
const hoveredId = ref<string | undefined>(undefined);
const expandedIds = ref<Set<string>>(new Set(['workbench', 'window:main', 'sidebar', 'modals']));
const initializedExpand = ref(false);
const filterQuery = ref('');
const matchedIds = ref<Set<string> | null>(null);
const autoRefresh = ref(true);
const allowConfirm = ref(false);
const includeSchemas = ref(false);
const actionArgsMap = ref<Record<string, string>>({});
const lastAct = ref<{ nodeId: string; action: string; response: UiActResponse } | null>(null);
const capturePreview = ref<UiCaptureResponse | null>(null);
const capturing = ref(false);
const supportsVisualCapture = computed(() => !!host?.capabilities().supportsVisualFallback);
const actionLogs = ref<ActionLogEntry[]>([]);
const expandedLogIds = ref<Set<string>>(new Set());
const statusError = ref('');
const copied = ref(false);
const drillRootId = ref<string | undefined>(undefined);
const picking = ref(false);
const treeEl = ref<HTMLElement | null>(null);
const splitEl = ref<HTMLElement | null>(null);

const compactBytes = computed(() => new TextEncoder().encode(compactText.value).length);
const estimatedTokens = computed(() => Math.max(1, Math.round(compactBytes.value / 3.8)));

function countTreeNodes(node: UiTreeNode | null): number {
  if (!node) return 0;
  let total = 1;
  for (const child of node.children ?? []) total += countTreeNodes(child);
  return total;
}

const totalNodeCount = computed(() => countTreeNodes(rootNode.value));

function findNodePath(node: UiTreeNode | null, targetId: string, acc: UiTreeNode[] = []): UiTreeNode[] | null {
  if (!node) return null;
  const next = [...acc, node];
  if (node.id === targetId) return next;
  for (const child of node.children ?? []) {
    const found = findNodePath(child, targetId, next);
    if (found) return found;
  }
  return null;
}

const selectedPath = computed(() => findNodePath(rootNode.value, selectedId.value) ?? (rootNode.value ? [rootNode.value] : []));
const selectedNode = computed(() => selectedPath.value[selectedPath.value.length - 1] ?? null);

const flatRows = computed<FlatRow[]>(() => {
  const rows: FlatRow[] = [];
  const walk = (node: UiTreeNode, depth: number, path: UiTreeNode[]) => {
    const next = [...path, node];
    rows.push({ node, depth, path: next });
    if (node.children?.length && expandedIds.value.has(node.id)) {
      for (const child of node.children) walk(child, depth + 1, next);
    }
  };
  if (rootNode.value) walk(rootNode.value, 0, []);
  return rows;
});

function collectDefaultExpanded(node: UiTreeNode, depth: number, target: Set<string>) {
  if (node.kind === 'commands') return;
  if (depth <= 4) target.add(node.id);
  for (const child of node.children ?? []) collectDefaultExpanded(child, depth + 1, target);
}

function localMatches(node: UiTreeNode | null, needle: string, out: Set<string>) {
  if (!node) return;
  if (node.id.toLowerCase().includes(needle) || node.kind.toLowerCase().includes(needle)
    || node.label?.toLowerCase().includes(needle)) out.add(node.id);
  for (const child of node.children ?? []) localMatches(child, needle, out);
}

let expandMatchesOnce = false;

async function refresh() {
  if (!host) {
    statusError.value = '当前工作台未挂载语义化 UI 树宿主';
    return;
  }
  statusError.value = '';
  try {
    const [jsonRes, compactRes] = await Promise.all([
      host.inspect({ nodeId: drillRootId.value, depth: 8, format: 'json', includeActionSchemas: true }),
      host.inspect({
        nodeId: drillRootId.value,
        depth: 8,
        format: 'compact',
        includeActionSchemas: includeSchemas.value,
      }),
    ]);
    revision.value = jsonRes.revision;
    focusedNodeId.value = jsonRes.focusedNodeId;
    rootNode.value = jsonRes.root ?? null;
    compactText.value = compactRes.compact ?? '';
    jsonText.value = JSON.stringify(jsonRes, null, 2);
    pickIndex = null;

    if (rootNode.value && !initializedExpand.value) {
      const next = new Set(expandedIds.value);
      collectDefaultExpanded(rootNode.value, 0, next);
      expandedIds.value = next;
      initializedExpand.value = true;
    }

    const needle = filterQuery.value.trim();
    if (needle) {
      const q = await host.query({ labelContains: needle, limit: 100 });
      const matches = new Set(q.matches.map(m => m.id));
      localMatches(rootNode.value, needle.toLowerCase(), matches);
      matchedIds.value = matches;
      if (expandMatchesOnce) {
        expandMatchesOnce = false;
        const next = new Set(expandedIds.value);
        for (const id of matches) {
          const path = findNodePath(rootNode.value, id);
          path?.slice(0, -1).forEach(item => next.add(item.id));
        }
        expandedIds.value = next;
      }
    } else {
      matchedIds.value = null;
    }
  } catch (error) {
    statusError.value = error instanceof Error ? error.message : String(error);
  }
}

// ---------------------------------------------------------------------------
// Tree interaction
// ---------------------------------------------------------------------------

function toggleNode(nodeId: string, open?: boolean) {
  const next = new Set(expandedIds.value);
  const shouldOpen = open ?? !next.has(nodeId);
  if (shouldOpen) next.add(nodeId);
  else next.delete(nodeId);
  expandedIds.value = next;
}

function scrollRowIntoView(nodeId: string) {
  void nextTick(() => {
    const row = [...(treeEl.value?.querySelectorAll<HTMLElement>('[data-node-id]') ?? [])]
      .find(el => el.dataset.nodeId === nodeId);
    row?.scrollIntoView({ block: 'nearest' });
  });
}

function revealPath(path: readonly UiTreeNode[]) {
  const next = new Set(expandedIds.value);
  let changed = false;
  for (const item of path.slice(0, -1)) {
    if (!next.has(item.id)) {
      next.add(item.id);
      changed = true;
    }
  }
  if (changed) expandedIds.value = next;
  const last = path[path.length - 1];
  if (last) scrollRowIntoView(last.id);
}

function selectNode(nodeId: string) {
  selectedId.value = nodeId;
}

function onTreeKeydown(event: KeyboardEvent) {
  const rows = flatRows.value;
  if (!rows.length) return;
  const index = Math.max(0, rows.findIndex(row => row.node.id === selectedId.value));
  const row = rows[index]!;
  const expandable = !!row.node.children?.length;
  let target: string | undefined;
  switch (event.key) {
    case 'ArrowDown':
      target = rows[Math.min(rows.length - 1, index + 1)]!.node.id;
      break;
    case 'ArrowUp':
      target = rows[Math.max(0, index - 1)]!.node.id;
      break;
    case 'Home':
      target = rows[0]!.node.id;
      break;
    case 'End':
      target = rows[rows.length - 1]!.node.id;
      break;
    case 'ArrowRight':
      if (expandable && !expandedIds.value.has(row.node.id)) toggleNode(row.node.id, true);
      else if (expandable) target = row.node.children![0]!.id;
      break;
    case 'ArrowLeft':
      if (expandable && expandedIds.value.has(row.node.id)) toggleNode(row.node.id, false);
      else target = row.path[row.path.length - 2]?.id;
      break;
    case 'Enter':
    case ' ':
      if (expandable) toggleNode(row.node.id);
      break;
    default:
      return;
  }
  event.preventDefault();
  if (target) {
    selectNode(target);
    scrollRowIntoView(target);
    hoverNode(target);
  }
}

function drillInto(nodeId: string) {
  drillRootId.value = nodeId;
  selectedId.value = nodeId;
  initializedExpand.value = false;
  void refresh();
}

function resetDrill() {
  drillRootId.value = undefined;
  selectedId.value = 'workbench';
  initializedExpand.value = false;
  void refresh();
}

// ---------------------------------------------------------------------------
// Highlighting in the main window (hover + element picker)
// ---------------------------------------------------------------------------

const highlighter = createDomHighlighter(mainDocument);
let pickIndex: Map<Element, UiTreeNode[]> | null = null;

const resolveDirectEl = (id: string) => host?.resolveNodeElement?.(id) ?? null;

function hoverNode(nodeId: string | undefined) {
  hoveredId.value = nodeId;
  const path = nodeId ? findNodePath(rootNode.value, nodeId) : null;
  const resolved = path ? resolveHighlight(mainDocument, path, resolveDirectEl) : null;
  if (path && resolved) highlighter.show(resolved, path[path.length - 1]!);
  else highlighter.hide();
}

function leaveTree() {
  if (!picking.value) hoverNode(undefined);
}

function pickedPath(event: Event): UiTreeNode[] | null {
  if (!rootNode.value) return null;
  pickIndex ??= buildElementIndex(mainDocument, rootNode.value, resolveDirectEl);
  return pickNodeAt(pickIndex, event.target);
}

function onPickMove(event: MouseEvent) {
  const path = pickedPath(event);
  const node = path?.[path.length - 1];
  if (!path || !node) {
    if (hoveredId.value) hoverNode(undefined);
    return;
  }
  if (node.id === hoveredId.value) return;
  revealPath(path);
  hoverNode(node.id);
}

function swallow(event: Event) {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function onPickClick(event: MouseEvent) {
  swallow(event);
  const path = pickedPath(event);
  const node = path?.[path.length - 1];
  if (path && node) {
    revealPath(path);
    selectNode(node.id);
  }
  stopPicking();
  void windowContext.native?.setFocus().catch(() => {});
}

function onPickKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    swallow(event);
    stopPicking();
  }
}

function onPickLeave(event: MouseEvent) {
  if (!event.relatedTarget) hoverNode(undefined);
}

const SWALLOWED = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'contextmenu'] as const;

function startPicking() {
  if (picking.value) return;
  picking.value = true;
  pickIndex = null;
  mainDocument.addEventListener('mousemove', onPickMove, true);
  mainDocument.addEventListener('click', onPickClick, true);
  mainDocument.addEventListener('keydown', onPickKey, true);
  mainDocument.addEventListener('mouseout', onPickLeave, true);
  for (const type of SWALLOWED) mainDocument.addEventListener(type, swallow, true);
}

function stopPicking() {
  if (!picking.value) return;
  picking.value = false;
  mainDocument.removeEventListener('mousemove', onPickMove, true);
  mainDocument.removeEventListener('click', onPickClick, true);
  mainDocument.removeEventListener('keydown', onPickKey, true);
  mainDocument.removeEventListener('mouseout', onPickLeave, true);
  for (const type of SWALLOWED) mainDocument.removeEventListener(type, swallow, true);
  hoverNode(undefined);
}

function togglePicking() {
  if (picking.value) stopPicking();
  else startPicking();
}

function onWindowKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && picking.value) {
    event.preventDefault();
    stopPicking();
  }
  // Same chord as Chrome DevTools' "select an element" (Ctrl/⌘ + Shift + C).
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
    event.preventDefault();
    viewMode.value = 'tree';
    togglePicking();
  }
}

// The tree is replaced on every refresh; keep the overlay attached to the live node.
watch(rootNode, () => {
  if (hoveredId.value) hoverNode(hoveredId.value);
});

watch(viewMode, mode => {
  if (mode !== 'tree') stopPicking();
});

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function runAction(nodeId: string, actionName: string) {
  if (!host) return;
  statusError.value = '';
  const rawArgs = (actionArgsMap.value[`${nodeId}:${actionName}`] ?? '').trim();
  let parsedArgs: Record<string, unknown> = {};
  if (rawArgs) {
    try {
      const parsed = JSON.parse(rawArgs);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        statusError.value = '动作参数必须是 JSON 对象';
        return;
      }
      parsedArgs = parsed as Record<string, unknown>;
    } catch {
      statusError.value = '动作参数 JSON 解析失败';
      return;
    }
  }
  const started = performance.now();
  const response = await host.act(
    {
      nodeId,
      action: actionName,
      args: parsedArgs,
      expectedRevision: revision.value,
      reason: 'AUTP DevTools Inspector 手动试运行',
    },
    { access: allowConfirm.value ? 'write' : 'review', allowConfirmed: allowConfirm.value },
  );
  const durationMs = Math.max(1, Math.round(performance.now() - started));
  lastAct.value = { nodeId, action: actionName, response };
  actionLogs.value = [
    {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: new Date().toLocaleTimeString(),
      durationMs,
      nodeId,
      action: actionName,
      args: parsedArgs,
      response,
    },
    ...actionLogs.value.slice(0, 49),
  ];
  await refresh();
}

function argsPlaceholder(schema: unknown): string {
  const props = (schema as { properties?: Record<string, unknown>; required?: string[] }) ?? {};
  const required = new Set(props.required ?? []);
  const keys = Object.keys(props.properties ?? {});
  if (!keys.length) return '{}';
  return `{ ${keys.map(key => `"${key}"${required.has(key) ? '' : '?'}: …`).join(', ')} }`;
}

function toggleLog(id: string) {
  const next = new Set(expandedLogIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedLogIds.value = next;
}

async function copyPayload() {
  const text = viewMode.value === 'json' ? jsonText.value : compactText.value;
  try {
    await navigator.clipboard.writeText(text);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1200);
  } catch {
    statusError.value = '复制到剪贴板失败';
  }
}

async function captureSelectedNode() {
  if (!host || !selectedNode.value || capturing.value) return;
  statusError.value = '';
  capturing.value = true;
  try {
    const res = await host.capture({
      nodeId: selectedNode.value.id,
      expectedRevision: revision.value,
      padding: 8,
      maxDimension: 1200,
    });
    capturePreview.value = res;
    if (!res.ok) {
      statusError.value = res.message || '截取视觉快照失败';
    }
  } catch (error) {
    statusError.value = error instanceof Error ? error.message : String(error);
  } finally {
    capturing.value = false;
  }
}

// ---------------------------------------------------------------------------
// Properties formatting & code highlighting
// ---------------------------------------------------------------------------

function valueClass(value: unknown): string {
  if (typeof value === 'string') return 'tk-str';
  if (typeof value === 'number') return 'tk-num';
  return 'tk-kw';
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

const nodeProps = computed<[string, unknown][]>(() => {
  const node = selectedNode.value;
  if (!node) return [];
  const entries: [string, unknown][] = [['id', node.id], ['kind', node.kind]];
  if (node.ref) entries.push(['ref', node.ref]);
  if (node.label) entries.push(['label', node.label]);
  entries.push(['children', node.children?.length ?? 0]);
  if (node.hasMore) entries.push(['hasMore', true]);
  entries.push(['visualFallback', !!node.visualFallback]);
  if (node.untrustedSource) entries.push(['untrustedSource', node.untrustedSource]);
  return entries;
});

const stateEntries = computed<[string, UiStatePrimitive][]>(() =>
  Object.entries(selectedNode.value?.state ?? {}) as [string, UiStatePrimitive][]);

interface Token { t: string; c?: string }

const JSON_RE = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
const COMPACT_RE = /(\[n\d+\])|([A-Za-z_][\w:-]*)(#\S+)|("(?:[^"\\]|\\.)*")|(\*[\w:.-]+)|([A-Za-z_]\w*)(=)/g;

function tokenize(line: string, json: boolean): Token[] {
  if (!json && line.trimStart().startsWith('#')) return [{ t: line, c: 'tk-comment' }];
  const out: Token[] = [];
  let last = 0;
  for (const m of line.matchAll(json ? JSON_RE : COMPACT_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ t: line.slice(last, at) });
    if (json) {
      if (m[1]) {
        out.push({ t: m[1], c: m[2] ? 'tk-key' : 'tk-str' });
        if (m[2]) out.push({ t: m[2] });
      } else if (m[3]) out.push({ t: m[3], c: 'tk-kw' });
      else out.push({ t: m[4]!, c: 'tk-num' });
    } else if (m[1]) out.push({ t: m[1], c: 'tk-muted' });
    else if (m[2]) out.push({ t: m[2], c: 'tk-tag' }, { t: m[3]!, c: 'tk-num' });
    else if (m[4]) out.push({ t: m[4], c: 'tk-str' });
    else if (m[5]) out.push({ t: m[5], c: 'tk-attr' });
    else out.push({ t: m[6]!, c: 'tk-key' }, { t: m[7]! });
    last = at + m[0].length;
  }
  if (last < line.length) out.push({ t: line.slice(last) });
  return out;
}

const codeLines = computed(() => {
  const json = viewMode.value === 'json';
  const text = json ? jsonText.value : compactText.value;
  return text.split('\n').map(line => tokenize(line, json));
});

// ---------------------------------------------------------------------------
// Split resizing (sidebar width, like the Styles pane)
// ---------------------------------------------------------------------------

const SIDE_WIDTH_KEY = 'tano.autp-devtools.sidebar-width';
function readWidth(): number {
  try {
    const stored = Number(window.localStorage.getItem(SIDE_WIDTH_KEY));
    if (Number.isFinite(stored) && stored >= 240) return stored;
  } catch { /* storage unavailable */ }
  return 360;
}
const sideWidth = ref(readWidth());
const resizing = ref(false);

function startResize(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement;
  const total = splitEl.value?.clientWidth ?? 0;
  const startX = event.clientX;
  const start = sideWidth.value;
  handle.setPointerCapture(event.pointerId);
  resizing.value = true;
  const move = (ev: PointerEvent) => {
    sideWidth.value = Math.round(Math.min(Math.max(start - (ev.clientX - startX), 240), Math.max(240, total - 280)));
  };
  const end = () => {
    resizing.value = false;
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    try { window.localStorage.setItem(SIDE_WIDTH_KEY, String(sideWidth.value)); } catch { /* ignore */ }
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------------------

let timer: ReturnType<typeof setInterval> | undefined;

onMounted(() => {
  void refresh();
  timer = setInterval(() => {
    if (autoRefresh.value) void refresh();
  }, 1000);
  windowContext.window.addEventListener('keydown', onWindowKeydown);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
  windowContext.window.removeEventListener('keydown', onWindowKeydown);
  stopPicking();
  highlighter.destroy();
});

watch(filterQuery, () => {
  expandMatchesOnce = true;
  void refresh();
});
watch(includeSchemas, () => {
  void refresh();
});
</script>

<template>
  <div class="autp-devtools" :class="{ resizing }">
    <!-- Panel tabs, like the DevTools main toolbar -->
    <header class="autp-topbar">
      <button
        type="button"
        class="autp-icon-btn"
        :class="{ on: picking }"
        :aria-pressed="picking"
        :data-tooltip="t('在 Tano 窗口中选择一个元素以检查（Ctrl+Shift+C）')"
        @click="viewMode = 'tree'; togglePicking()"
      >
        <SquareMousePointer :size="15" :stroke-width="1.75" />
      </button>
      <span class="autp-sep" />
      <div class="autp-tabs" role="tablist">
        <button
          v-for="tab in PANEL_TABS"
          :key="tab[0]"
          type="button"
          role="tab"
          class="autp-tab"
          :aria-selected="viewMode === tab[0]"
          :class="{ active: viewMode === tab[0] }"
          @click="viewMode = tab[0]"
        >
          {{ tab[1] }}
          <span v-if="tab[0] === 'log' && actionLogs.length" class="autp-count">{{ actionLogs.length }}</span>
        </button>
      </div>
      <div class="autp-topbar-end">
        <span class="autp-meta" :data-tooltip="t('Compact 体积 {0} B', [compactBytes])">
          rev {{ revision }} · {{ t('{0} 节点', [totalNodeCount]) }} · ~{{ estimatedTokens }} tok
        </span>
        <span class="autp-sep" />
        <button
          type="button"
          class="autp-icon-btn"
          :aria-pressed="autoRefresh"
          :data-tooltip="autoRefresh ? t('暂停自动刷新') : t('恢复自动刷新（每秒）')"
          @click="autoRefresh = !autoRefresh"
        >
          <Pause v-if="autoRefresh" :size="14" :stroke-width="1.75" />
          <Play v-else :size="14" :stroke-width="1.75" />
        </button>
        <button type="button" class="autp-icon-btn" :data-tooltip="t('立即刷新')" @click="refresh">
          <RefreshCw :size="14" :stroke-width="1.75" />
        </button>
      </div>
    </header>

    <div v-if="statusError" class="autp-error" role="alert">{{ statusError }}</div>

    <!-- 语义树 = Elements panel -->
    <main
      v-if="viewMode === 'tree'"
      ref="splitEl"
      class="autp-split"
      :style="{ '--side-width': `${sideWidth}px` }"
    >
      <section class="autp-tree-col">
        <div class="autp-subbar">
          <button
            v-if="drillRootId"
            type="button"
            class="autp-icon-btn"
            :data-tooltip="t('返回根节点')"
            @click="resetDrill"
          >
            <CornerLeftUp :size="14" :stroke-width="1.75" />
          </button>
          <label class="autp-filter">
            <Filter :size="12" :stroke-width="1.75" />
            <input v-model="filterQuery" type="search" :placeholder="t('筛选（标签 / ID / 类型）')" spellcheck="false" />
          </label>
          <span v-if="matchedIds" class="autp-meta">{{ t('{0} 个匹配', [matchedIds.size]) }}</span>
        </div>

        <div
          ref="treeEl"
          class="autp-tree"
          role="tree"
          tabindex="0"
          :aria-label="t('语义 UI 树')"
          @keydown="onTreeKeydown"
          @mouseleave="leaveTree"
          @blur="leaveTree"
        >
          <UiTreeNodeRow
            v-for="row in flatRows"
            :key="row.node.id"
            :node="row.node"
            :depth="row.depth"
            :expandable="!!row.node.children?.length"
            :expanded="expandedIds.has(row.node.id)"
            :selected="row.node.id === selectedNode?.id"
            :hovered="row.node.id === hoveredId"
            :focused="row.node.id === focusedNodeId"
            :dimmed="!!matchedIds && !matchedIds.has(row.node.id)"
            @mouseenter="hoverNode(row.node.id)"
            @select="selectNode(row.node.id)"
            @toggle="toggleNode(row.node.id)"
            @drill="drillInto(row.node.id)"
          />
          <div v-if="!rootNode" class="autp-empty">{{ t('暂无语义树数据') }}</div>
        </div>

        <footer v-if="selectedPath.length" class="autp-crumbs" @mouseleave="leaveTree">
          <button
            v-for="item in selectedPath"
            :key="item.id"
            type="button"
            class="autp-crumb"
            :class="{ current: item.id === selectedNode?.id }"
            @mouseenter="hoverNode(item.id)"
            @click="selectNode(item.id)"
          >
            <span class="tk-tag">{{ item.kind }}</span><span class="tk-num">#{{ item.id.length > 18 ? `${item.id.slice(0, 17)}…` : item.id }}</span>
          </button>
        </footer>
      </section>

      <div
        class="autp-resizer"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('调整侧栏宽度')"
        @pointerdown="startResize"
      />

      <!-- Sidebar = Styles / Properties panes -->
      <aside class="autp-side-col">
        <div class="autp-side-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="autp-tab"
            :class="{ active: detailTab === 'props' }"
            :aria-selected="detailTab === 'props'"
            @click="detailTab = 'props'"
          >
            {{ t('属性') }}
          </button>
          <button
            type="button"
            role="tab"
            class="autp-tab"
            :class="{ active: detailTab === 'actions' }"
            :aria-selected="detailTab === 'actions'"
            @click="detailTab = 'actions'"
          >
            {{ t('动作') }}
            <span v-if="selectedNode?.actions?.length" class="autp-count">{{ selectedNode.actions.length }}</span>
          </button>
        </div>

        <div v-if="selectedNode && detailTab === 'props'" class="autp-side-body">
          <details class="autp-pane" open>
            <summary><ChevronRight class="autp-caret" :size="12" :stroke-width="2.25" />{{ t('节点') }}</summary>
            <dl class="autp-props">
              <template v-for="[key, value] in nodeProps" :key="key">
                <dt>{{ key }}</dt>
                <dd :class="valueClass(value)">{{ formatValue(value) }}</dd>
              </template>
            </dl>
          </details>
          <details class="autp-pane" open>
            <summary><ChevronRight class="autp-caret" :size="12" :stroke-width="2.25" />state</summary>
            <dl v-if="stateEntries.length" class="autp-props">
              <template v-for="[key, value] in stateEntries" :key="key">
                <dt>{{ key }}</dt>
                <dd :class="valueClass(value)">{{ formatValue(value) }}</dd>
              </template>
            </dl>
            <div v-else class="autp-empty">{{ t('无状态') }}</div>
          </details>
          <details v-if="selectedNode.visualFallback" class="autp-pane" open>
            <summary><ChevronRight class="autp-caret" :size="12" :stroke-width="2.25" />{{ t('视觉逃生舱 (ui.capture)') }}</summary>
            <div class="autp-capture-panel">
              <div class="autp-capture-bar">
                <button
                  type="button"
                  class="autp-run"
                  :disabled="!supportsVisualCapture || capturing"
                  @click="captureSelectedNode"
                >
                  <Play :size="11" :stroke-width="2" />
                  {{ capturing ? t('截取中…') : supportsVisualCapture ? t('截取快照') : t('宿主未注册截图驱动') }}
                </button>
                <button
                  v-if="capturePreview?.ok"
                  type="button"
                  class="autp-run"
                  @click="capturePreview = null"
                >
                  {{ t('清除预览') }}
                </button>
              </div>
              <div
                v-if="capturePreview?.ok && capturePreview.base64 && capturePreview.mime"
                class="autp-capture-preview"
              >
                <div class="autp-meta">
                  {{ capturePreview.nodeId }} · {{ capturePreview.width }}×{{ capturePreview.height }} · {{ capturePreview.mime }}
                </div>
                <img
                  class="autp-capture-img"
                  :src="`data:${capturePreview.mime};base64,${capturePreview.base64}`"
                  :alt="capturePreview.nodeId ?? 'AUTP capture'"
                />
              </div>
            </div>
          </details>
        </div>

        <div v-else-if="selectedNode" class="autp-side-body">
          <div class="autp-subbar autp-subbar-plain">
            <label class="autp-check">
              <input v-model="allowConfirm" type="checkbox" />
              {{ t('允许直接执行 confirm 动作') }}
            </label>
          </div>
          <div
            v-if="lastAct && lastAct.nodeId === selectedNode.id"
            class="autp-receipt"
            :class="lastAct.response.ok ? 'ok' : 'warn'"
          >
            <span class="autp-dot" />
            <span class="autp-mono">{{ lastAct.action }}</span>
            <span>→ {{ lastAct.response.status }}</span>
            <span class="autp-meta">rev {{ lastAct.response.revision }}</span>
            <span v-if="lastAct.response.message" class="autp-receipt-msg">{{ lastAct.response.message }}</span>
          </div>
          <div v-if="!selectedNode.actions?.length" class="autp-empty">{{ t('当前节点无可用动作') }}</div>
          <ul v-else class="autp-actions">
            <li v-for="act in selectedNode.actions" :key="act.name" class="autp-action">
              <div class="autp-action-head">
                <span class="autp-risk" :class="`risk-${act.risk}`" :data-tooltip="t('风险等级：{0}', [act.risk])" />
                <span class="autp-mono autp-action-name">{{ act.name }}</span>
                <span class="autp-risk-text">{{ act.risk }}</span>
                <button
                  type="button"
                  class="autp-run"
                  :data-tooltip="t('在 {0} 上执行 {1}', [selectedNode.id, act.name])"
                  @click="runAction(selectedNode.id, act.name)"
                >
                  <Play :size="11" :stroke-width="2" />
                  {{ t('运行') }}
                </button>
              </div>
              <div class="autp-action-desc">{{ act.description }}</div>
              <input
                v-if="act.paramsSchema"
                v-model="actionArgsMap[`${selectedNode.id}:${act.name}`]"
                class="autp-args"
                type="text"
                spellcheck="false"
                :placeholder="argsPlaceholder(act.paramsSchema)"
                @keydown.enter="runAction(selectedNode.id, act.name)"
              />
            </li>
          </ul>
          <pre
            v-if="lastAct && lastAct.nodeId === selectedNode.id && lastAct.response.diff"
            class="autp-pre-sm"
          >{{ JSON.stringify(lastAct.response.diff, null, 2) }}</pre>
        </div>
      </aside>
    </main>

    <!-- 动作日志 = Network panel -->
    <main v-else-if="viewMode === 'log'" class="autp-log">
      <div class="autp-subbar">
        <button
          type="button"
          class="autp-icon-btn"
          :data-tooltip="t('清空日志')"
          :disabled="!actionLogs.length"
          @click="actionLogs = []; expandedLogIds = new Set()"
        >
          <Ban :size="14" :stroke-width="1.75" />
        </button>
        <span class="autp-meta">{{ t('{0} 条调用', [actionLogs.length]) }}</span>
      </div>
      <div v-if="!actionLogs.length" class="autp-empty autp-empty-center">
        {{ t('暂无动作调用记录。在「语义树 › 动作」中运行任意动作，这里会记录耗时、回执与 Tree Diff。') }}
      </div>
      <div v-else class="autp-table" role="table">
        <div class="autp-tr autp-th" role="row">
          <span>{{ t('时间') }}</span><span>{{ t('状态') }}</span><span>{{ t('动作') }}</span><span>{{ t('节点') }}</span><span>{{ t('耗时') }}</span><span>rev</span>
        </div>
        <template v-for="entry in actionLogs" :key="entry.id">
          <div
            class="autp-tr"
            role="row"
            :class="{ open: expandedLogIds.has(entry.id), failed: !entry.response.ok }"
            @click="toggleLog(entry.id)"
          >
            <span class="autp-meta">{{ entry.time }}</span>
            <span class="autp-status"><span class="autp-dot" />{{ entry.response.status }}</span>
            <span class="autp-mono">{{ entry.action }}</span>
            <span class="autp-mono autp-ellipsis tk-num">{{ entry.nodeId }}</span>
            <span class="autp-meta">{{ entry.durationMs }} ms</span>
            <span class="autp-meta">{{ entry.response.revision }}</span>
          </div>
          <div v-if="expandedLogIds.has(entry.id)" class="autp-log-detail">
            <div v-if="entry.response.message">{{ entry.response.message }}</div>
            <div v-if="Object.keys(entry.args).length" class="autp-mono autp-meta">args {{ JSON.stringify(entry.args) }}</div>
            <pre v-if="entry.response.diff" class="autp-pre-sm">{{ JSON.stringify(entry.response.diff, null, 2) }}</pre>
          </div>
        </template>
      </div>
    </main>

    <!-- Compact DSL / JSON = Sources-like viewer -->
    <main v-else class="autp-code">
      <div class="autp-subbar">
        <label v-if="viewMode === 'compact'" class="autp-check">
          <input v-model="includeSchemas" type="checkbox" />
          {{ t('附带动作参数签名') }}
        </label>
        <span class="autp-meta">
          {{ viewMode === 'compact' ? t('{0} B · 约 {1} tokens', [compactBytes, estimatedTokens]) : t('{0} 行', [codeLines.length]) }}
        </span>
        <button
          type="button"
          class="autp-icon-btn autp-push"
          :data-tooltip="copied ? t('已复制') : t('复制全部')"
          @click="copyPayload"
        >
          <Check v-if="copied" :size="14" :stroke-width="1.75" />
          <Copy v-else :size="14" :stroke-width="1.75" />
        </button>
      </div>
      <div class="autp-code-scroll">
        <div v-for="(tokens, index) in codeLines" :key="index" class="autp-line">
          <span class="autp-ln">{{ index + 1 }}</span>
          <span class="autp-lc"><span v-for="(tok, ti) in tokens" :key="ti" :class="tok.c">{{ tok.t }}</span></span>
        </div>
      </div>
    </main>
  </div>
</template>

<style scoped>
.autp-devtools {
  --autp-line: var(--line, #ebebea);
  --autp-hover: color-mix(in srgb, var(--syntax-blue, #1766ba) 7%, transparent);
  --autp-selected: color-mix(in srgb, var(--syntax-blue, #1766ba) 15%, transparent);
  --autp-bar: var(--surface, #f7f7f5);
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  padding-top: var(--desktop-titlebar-height, 36px);
  background: var(--paper, #ffffff);
  color: var(--text, #37352f);
  font-family: var(--font-ui-system, system-ui, sans-serif);
  font-size: 12px;
}
.autp-devtools.resizing {
  cursor: col-resize;
  user-select: none;
}
.autp-mono,
.autp-props,
.autp-crumbs,
.autp-meta,
.autp-code-scroll {
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
}

/* ---- top bar ---------------------------------------------------------- */
.autp-topbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 30px;
  padding: 0 6px;
  border-top: 1px solid var(--autp-line);
  border-bottom: 1px solid var(--autp-line);
  background: var(--autp-bar);
}
.autp-topbar-end {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}
.autp-sep {
  width: 1px;
  height: 16px;
  margin: 0 4px;
  background: var(--autp-line);
  flex: none;
}
.autp-tabs {
  display: flex;
  align-self: stretch;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
  --tano-scrollbar: none; /* strip: no overlay scrollbar */
}
.autp-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--muted, #6e6d6a);
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.autp-tab:hover {
  color: var(--text, #37352f);
  background: var(--hover, #efefed);
}
.autp-tab.active {
  color: var(--text, #37352f);
}
.autp-tab.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: var(--syntax-blue, #1766ba);
}
.autp-count {
  min-width: 14px;
  padding: 0 4px;
  border-radius: 7px;
  background: var(--hover, #efefed);
  color: var(--muted, #6e6d6a);
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 10px;
  line-height: 14px;
  text-align: center;
}
.autp-icon-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted, #6e6d6a);
  cursor: pointer;
}
.autp-icon-btn:hover:not(:disabled) {
  color: var(--text, #37352f);
  background: var(--hover, #efefed);
}
.autp-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.autp-icon-btn.on {
  color: var(--syntax-blue, #1766ba);
  background: var(--autp-selected);
}
.autp-meta {
  color: var(--muted, #6e6d6a);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.autp-push {
  margin-left: auto;
}
.autp-error {
  flex: none;
  padding: 4px 10px;
  border-bottom: 1px solid color-mix(in srgb, var(--danger, #ab3e35) 25%, transparent);
  background: var(--danger-bg, #fcf1e8);
  color: var(--danger, #ab3e35);
}

/* ---- sub toolbars ----------------------------------------------------- */
.autp-subbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 6px;
  border-bottom: 1px solid var(--autp-line);
  background: var(--paper, #ffffff);
}
.autp-subbar-plain {
  padding: 0 10px;
}
.autp-filter {
  flex: 1;
  min-width: 0;
  max-width: 320px;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 4px;
  color: var(--muted, #6e6d6a);
}
.autp-filter:hover {
  background: var(--hover, #efefed);
}
.autp-filter:focus-within {
  background: var(--paper, #ffffff);
  border-color: var(--syntax-blue, #1766ba);
}
.autp-filter input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text, #37352f);
  font: inherit;
}
.autp-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-secondary, #5f5e5b);
  white-space: nowrap;
  cursor: pointer;
}
.autp-check input {
  margin: 0;
}

/* ---- elements split --------------------------------------------------- */
.autp-split {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 1px var(--side-width);
}
.autp-tree-col,
.autp-side-col {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.autp-tree {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 2px 0 8px;
  outline: none;
}
.autp-tree:focus-visible {
  box-shadow: inset 0 0 0 1px var(--syntax-blue, #1766ba);
}
.autp-tree:not(:focus-within) {
  --autp-selected: var(--selected, #ebeae8);
}
.autp-resizer {
  position: relative;
  background: var(--autp-line);
  cursor: col-resize;
  touch-action: none;
}
.autp-resizer::before {
  content: '';
  position: absolute;
  inset: 0 -3px;
}
.autp-resizer:hover,
.resizing .autp-resizer {
  background: var(--syntax-blue, #1766ba);
}
.autp-crumbs {
  flex: none;
  display: flex;
  align-items: center;
  height: 24px;
  padding: 0 4px;
  overflow-x: auto;
  scrollbar-width: none;
  --tano-scrollbar: none; /* strip: no overlay scrollbar */
  border-top: 1px solid var(--autp-line);
  background: var(--autp-bar);
  font-size: 11px;
}
.autp-crumb {
  flex: none;
  height: 100%;
  padding: 0 6px;
  border: 0;
  background: transparent;
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
}
.autp-crumb:hover {
  background: var(--hover, #efefed);
}
.autp-crumb.current {
  background: var(--autp-selected);
}

/* ---- sidebar ---------------------------------------------------------- */
.autp-side-tabs {
  flex: none;
  display: flex;
  height: 28px;
  padding: 0 4px;
  border-bottom: 1px solid var(--autp-line);
  background: var(--autp-bar);
}
.autp-side-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.autp-pane {
  border-bottom: 1px solid var(--autp-line);
}
.autp-pane summary {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 6px;
  list-style: none;
  font-weight: 600;
  color: var(--text-secondary, #5f5e5b);
  cursor: default;
  user-select: none;
}
.autp-pane summary::-webkit-details-marker {
  display: none;
}
.autp-pane summary:hover {
  background: var(--hover, #efefed);
}
.autp-caret {
  color: var(--muted, #6e6d6a);
  transition: transform 120ms ease;
}
.autp-pane[open] .autp-caret {
  transform: rotate(90deg);
}
.autp-props {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 2px 0;
  margin: 0;
  padding: 2px 12px 8px 22px;
  font-size: 11.5px;
  line-height: 18px;
}
.autp-props dt {
  color: var(--syntax-purple, #8653a8);
}
.autp-props dt::after {
  content: ':';
  margin-right: 8px;
  color: var(--text, #37352f);
}
.autp-props dd {
  margin: 0;
  word-break: break-all;
  user-select: text;
}
.autp-receipt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--autp-line);
  background: color-mix(in srgb, var(--syntax-teal, #087c69) 6%, transparent);
}
.autp-receipt.warn {
  background: var(--warning-bg, #faf0df);
}
.autp-receipt-msg {
  flex-basis: 100%;
  padding-left: 12px;
  color: var(--text-secondary, #5f5e5b);
}
.autp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--syntax-teal, #087c69);
}
.warn .autp-dot,
.failed .autp-dot {
  background: var(--warning, #805c20);
}
.autp-actions {
  margin: 0;
  padding: 0;
  list-style: none;
}
.autp-action {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--autp-line);
}
.autp-action:hover {
  background: color-mix(in srgb, var(--hover, #efefed) 50%, transparent);
}
.autp-action-head {
  display: flex;
  align-items: center;
  gap: 7px;
}
.autp-action-name {
  font-weight: 600;
}
.autp-risk {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}
.risk-read,
.risk-reversible {
  background: var(--syntax-teal, #087c69);
}
.risk-confirm {
  background: var(--warning, #d29922);
}
.risk-destructive {
  background: var(--danger, #ab3e35);
}
.autp-risk-text {
  color: var(--muted, #6e6d6a);
  font-size: 11px;
}
.autp-run {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--control-border, #d3d2ce);
  border-radius: 4px;
  background: var(--paper, #ffffff);
  color: var(--text, #37352f);
  font: inherit;
  cursor: pointer;
  opacity: 0.75;
}
.autp-action:hover .autp-run,
.autp-run:focus-visible {
  opacity: 1;
}
.autp-run:hover {
  border-color: var(--syntax-blue, #1766ba);
  color: var(--syntax-blue, #1766ba);
}
.autp-action-desc {
  padding-left: 14px;
  color: var(--text-secondary, #5f5e5b);
  line-height: 1.5;
}
.autp-args {
  margin-left: 14px;
  height: 22px;
  padding: 0 6px;
  border: 1px solid var(--autp-line);
  border-radius: 3px;
  background: var(--paper, #ffffff);
  color: var(--text, #37352f);
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 11px;
  outline: none;
}
.autp-args:focus {
  border-color: var(--syntax-blue, #1766ba);
}
.autp-pre-sm {
  margin: 8px 10px;
  padding: 8px 10px;
  max-height: 200px;
  overflow: auto;
  border: 1px solid var(--autp-line);
  border-radius: 4px;
  background: var(--autp-bar);
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 11px;
  line-height: 1.5;
}

/* ---- log (network-like table) ---------------------------------------- */
.autp-log,
.autp-code {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.autp-table {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.autp-tr {
  display: grid;
  grid-template-columns: 84px 108px minmax(110px, 1fr) minmax(120px, 1.4fr) 64px 44px;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  gap: 8px;
  border-bottom: 1px solid var(--autp-line);
  cursor: default;
}
.autp-tr:nth-child(even):not(.autp-th) {
  background: color-mix(in srgb, var(--autp-bar) 60%, transparent);
}
.autp-tr:not(.autp-th):hover {
  background: var(--autp-hover);
}
.autp-tr.open {
  background: var(--autp-selected) !important;
}
.autp-tr.failed .autp-status {
  color: var(--warning, #805c20);
}
.autp-th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--autp-bar);
  color: var(--text-secondary, #5f5e5b);
  font-weight: 600;
}
.autp-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.autp-ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.autp-log-detail {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 12px 8px 100px;
  border-bottom: 1px solid var(--autp-line);
}
.autp-log-detail .autp-pre-sm {
  margin: 0;
}

/* ---- code viewer ------------------------------------------------------ */
.autp-code-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 4px 0 12px;
  font-size: 11.5px;
  line-height: 17px;
}
.autp-line {
  display: flex;
  white-space: pre;
}
.autp-line:hover {
  background: var(--autp-hover);
}
.autp-ln {
  position: sticky;
  left: 0;
  flex: none;
  width: 44px;
  padding-right: 10px;
  text-align: right;
  color: color-mix(in srgb, var(--muted, #6e6d6a) 70%, transparent);
  background: var(--paper, #ffffff);
  border-right: 1px solid var(--autp-line);
  user-select: none;
}
.autp-lc {
  padding-left: 10px;
}

/* ---- syntax tokens (DevTools palette mapped to Tano syntax vars) ------ */
.tk-tag { color: var(--syntax-purple, #8653a8); }
.tk-key { color: var(--syntax-purple, #8653a8); }
.tk-attr { color: var(--syntax-orange, #995a18); }
.tk-str { color: var(--syntax-red, #cf3156); }
.tk-num { color: var(--syntax-blue, #1766ba); }
.tk-kw { color: var(--syntax-teal, #087c69); }
.tk-muted { color: var(--muted, #6e6d6a); }
.tk-comment { color: var(--syntax-green, #658135); }

.autp-empty {
  padding: 8px 12px;
  color: var(--muted, #6e6d6a);
}
.autp-empty-center {
  margin: auto;
  max-width: 360px;
  text-align: center;
  line-height: 1.6;
}
.autp-capture-panel {
  padding: 8px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.autp-capture-bar {
  display: flex;
  align-items: center;
  gap: 6px;
}
.autp-capture-preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.autp-capture-img {
  max-width: 100%;
  max-height: 240px;
  object-fit: contain;
  border-radius: 4px;
  border: 1px solid var(--autp-line);
  background: var(--paper, #ffffff);
}

/* Narrow window: the sidebar docks under the tree, like DevTools. */
@container (max-width: 640px) {
  .autp-split {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) 1px minmax(180px, 45%);
  }
  .autp-resizer {
    pointer-events: none;
  }
  .autp-meta {
    max-width: 120px;
  }
}
</style>
