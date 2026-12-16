<script setup lang="ts">
import { ChevronDown, CornerDownLeft, GripVertical, ListOrdered, Pencil, Play, X } from 'lucide-vue-next';
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import { queuedMessagePreview, type AssistantQueuedMessage } from '../composer/message-queue';

const props = defineProps<{
  items: readonly AssistantQueuedMessage[];
  busy: boolean;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  steer: [id: string];
  edit: [id: string];
  remove: [id: string];
  reorder: [id: string, toIndex: number];
  resume: [];
}>();

const listId = useId();
const collapsed = ref(false);
const listRef = ref<HTMLUListElement | null>(null);
const draggingId = ref<string | null>(null);
const dragTargetIndex = ref<number | null>(null);
const dragDeltaY = ref(0);
const dragStride = ref(0);
let stopDrag: (() => void) | null = null;

const draggingIndex = computed(() =>
  draggingId.value ? props.items.findIndex(item => item.id === draggingId.value) : -1,
);

function itemDragStyle(itemId: string, index: number): Record<string, string> | undefined {
  const from = draggingIndex.value;
  if (from < 0) return undefined;
  if (itemId === draggingId.value) {
    return { transform: `translate3d(0, ${dragDeltaY.value}px, 0)` };
  }
  const to = dragTargetIndex.value;
  if (to === null || to === from) return undefined;
  const stride = dragStride.value;
  if (!stride) return undefined;
  if (from < index && index <= to) {
    return { transform: `translate3d(0, ${-stride}px, 0)` };
  }
  if (to <= index && index < from) {
    return { transform: `translate3d(0, ${stride}px, 0)` };
  }
  return undefined;
}

watch(() => props.items, items => {
  if (!items.length) collapsed.value = false;
  if (draggingId.value && (items.length < 2 || !items.some(item => item.id === draggingId.value))) {
    stopDrag?.();
  }
});

watch(() => props.disabled || collapsed.value, blocked => {
  if (blocked) stopDrag?.();
});

onBeforeUnmount(() => {
  stopDrag?.();
});

interface DragRowMetric {
  top: number;
  height: number;
  mid: number;
}

function measureDragRows(list: HTMLUListElement): { metrics: DragRowMetric[]; gap: number } {
  const listRect = list.getBoundingClientRect();
  const scrollTop = list.scrollTop;
  const rows = [...list.querySelectorAll<HTMLElement>(':scope > li[data-queued-id]')];
  const metrics = rows.map(row => {
    const rect = row.getBoundingClientRect();
    const top = rect.top - listRect.top + scrollTop;
    return { top, height: rect.height, mid: top + rect.height / 2 };
  });
  let gap = 2;
  if (metrics.length > 1) {
    const measuredGap = metrics[1]!.top - (metrics[0]!.top + metrics[0]!.height);
    if (Number.isFinite(measuredGap) && measuredGap >= 0) gap = measuredGap;
  }
  return { metrics, gap };
}

function startDrag(event: PointerEvent, id: string) {
  if (props.disabled || props.items.length < 2) return;
  if (event.button !== 0 || event.isPrimary === false) return;
  const list = listRef.value;
  if (!list) return;
  const fromIndex = props.items.findIndex(item => item.id === id);
  if (fromIndex < 0) return;

  const handle = event.currentTarget as HTMLElement | null;
  const view = list.ownerDocument.defaultView ?? window;
  const doc = view.document;
  stopDrag?.();
  event.preventDefault();

  const startY = event.clientY;
  const startScrollTop = list.scrollTop;
  const pointerId = event.pointerId;
  const previousCursor = doc.body.style.cursor;
  let metrics: DragRowMetric[] = [];
  let minDeltaY = 0;
  let maxDeltaY = 0;
  let active = false;
  let finished = false;

  const cleanup = () => {
    if (finished) return;
    finished = true;
    stopDrag = null;
    view.removeEventListener('pointermove', onPointerMove);
    view.removeEventListener('pointerup', onPointerUp);
    view.removeEventListener('pointercancel', cleanup);
    view.removeEventListener('blur', cleanup);
    doc.removeEventListener('keydown', onKeyDown, true);
    if (active) doc.body.style.cursor = previousCursor;
    try {
      if (handle?.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
    } catch {
      // Ignore synthetic or already-released pointer captures.
    }
    draggingId.value = null;
    dragTargetIndex.value = null;
    dragDeltaY.value = 0;
    dragStride.value = 0;
  };

  const activate = () => {
    const measured = measureDragRows(list);
    if (measured.metrics.length < 2 || !measured.metrics[fromIndex]) {
      cleanup();
      return;
    }
    metrics = measured.metrics;
    const source = metrics[fromIndex]!;
    const first = metrics[0]!;
    const last = metrics[metrics.length - 1]!;
    minDeltaY = first.top - source.top;
    maxDeltaY = (last.top + last.height) - (source.top + source.height);

    active = true;
    draggingId.value = id;
    dragTargetIndex.value = fromIndex;
    dragDeltaY.value = 0;
    dragStride.value = source.height + measured.gap;
    doc.body.style.cursor = 'grabbing';
    try {
      handle?.setPointerCapture?.(pointerId);
    } catch {
      // Ignore pointer capture errors in unsupported environments.
    }
  };

  const updateDragPosition = (clientY: number) => {
    const source = metrics[fromIndex];
    if (!source) return;
    const rawDeltaY = (clientY - startY) + (list.scrollTop - startScrollTop);
    dragDeltaY.value = Math.max(minDeltaY, Math.min(maxDeltaY, rawDeltaY));

    const dragCenter = source.mid + rawDeltaY;
    let nextIndex = fromIndex;
    if (dragCenter > source.mid) {
      for (let i = fromIndex + 1; i < metrics.length; i++) {
        if (dragCenter > metrics[i]!.mid) nextIndex = i;
      }
    } else if (dragCenter < source.mid) {
      for (let i = fromIndex - 1; i >= 0; i--) {
        if (dragCenter < metrics[i]!.mid) nextIndex = i;
      }
    }
    dragTargetIndex.value = nextIndex;
  };

  const onPointerMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId) return;
    if (!active) {
      if (Math.abs(moveEvent.clientY - startY) < 3) return;
      activate();
      if (!active) return;
    }
    moveEvent.preventDefault();
    const listRect = list.getBoundingClientRect();
    if (moveEvent.clientY < listRect.top + 16) list.scrollTop -= 8;
    else if (moveEvent.clientY > listRect.bottom - 16) list.scrollTop += 8;
    updateDragPosition(moveEvent.clientY);
  };

  const onPointerUp = (upEvent: PointerEvent) => {
    if (upEvent.pointerId !== pointerId) return;
    const shouldCommit = active && draggingId.value === id;
    if (shouldCommit) updateDragPosition(upEvent.clientY);
    const toIndex = shouldCommit ? dragTargetIndex.value : null;
    cleanup();
    if (!shouldCommit || toIndex === null) return;
    const currentFrom = props.items.findIndex(item => item.id === id);
    if (currentFrom < 0 || toIndex === currentFrom) return;
    emit('reorder', id, toIndex);
  };

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key !== 'Escape') return;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    cleanup();
  };

  stopDrag = cleanup;
  view.addEventListener('pointermove', onPointerMove);
  view.addEventListener('pointerup', onPointerUp);
  view.addEventListener('pointercancel', cleanup);
  view.addEventListener('blur', cleanup);
  doc.addEventListener('keydown', onKeyDown, true);
}

async function handleDragKeydown(event: KeyboardEvent, index: number) {
  if (props.disabled || props.items.length < 2) return;
  const item = props.items[index];
  if (!item) return;
  let nextIndex = -1;
  if (event.key === 'ArrowUp' && index > 0) nextIndex = index - 1;
  else if (event.key === 'ArrowDown' && index < props.items.length - 1) nextIndex = index + 1;
  if (nextIndex < 0) return;
  event.preventDefault();
  const handle = event.currentTarget as HTMLElement | null;
  emit('reorder', item.id, nextIndex);
  await nextTick();
  handle?.focus();
}

function contextSummary(item: AssistantQueuedMessage): string {
  const parts: string[] = [];
  const refs = item.files.length + item.pluginContextKeys.length;
  if (refs > 0) parts.push(t('{0} 引用', [refs]));
  if (item.attachments.length > 0) parts.push(t('{0} 附件', [item.attachments.length]));
  return parts.join(' · ');
}
</script>

<template>
  <section
    v-if="items.length"
    class="assistant-queue-tray"
    :class="{ 'is-collapsed': collapsed }"
    :aria-label="t('待发送队列')"
  >
    <header class="assistant-queue-header">
      <span class="assistant-queue-title">
        <ListOrdered :size="13" aria-hidden="true" />
        <span>{{ t('待发送队列') }}</span>
        <span class="assistant-queue-count">{{ items.length }}</span>
        <span v-if="!busy" class="assistant-queue-paused">{{ t('已暂停') }}</span>
      </span>
      <div class="assistant-queue-header-actions">
        <button
          v-if="!busy"
          type="button"
          class="assistant-queue-text-btn assistant-queue-resume"
          :disabled="disabled"
          @click="$emit('resume')"
        >
          <Play :size="11" aria-hidden="true" />
          <span>{{ t('继续发送') }}</span>
        </button>
        <button
          type="button"
          class="icon-button assistant-queue-toggle"
          :aria-expanded="!collapsed"
          :aria-controls="listId"
          :aria-label="collapsed ? t('展开') : t('收起')"
          :data-tooltip="collapsed ? t('展开') : t('收起')"
          @click="collapsed = !collapsed"
        >
          <ChevronDown :size="14" class="assistant-queue-toggle-icon" aria-hidden="true" />
        </button>
      </div>
    </header>
    <div
      :id="listId"
      class="assistant-queue-body"
      :class="{ 'is-collapsed': collapsed }"
      :inert="collapsed"
      :aria-hidden="collapsed"
    >
      <div class="assistant-queue-body-inner">
        <ul
          ref="listRef"
          class="assistant-queue-list panel-scrollbar"
          :class="{ 'is-reordering': draggingId !== null }"
        >
      <li
        v-for="(item, index) in items"
        :key="item.id"
        class="assistant-queue-item"
        :class="{ 'is-dragging': draggingId === item.id }"
        :style="itemDragStyle(item.id, index)"
        :data-queued-id="item.id"
      >
        <button
          type="button"
          class="assistant-queue-drag"
          :draggable="false"
          :disabled="disabled"
          :aria-disabled="items.length < 2 || undefined"
          :aria-label="t('拖动调整顺序')"
          :data-tooltip="t('拖动调整顺序')"
          @pointerdown="startDrag($event, item.id)"
          @keydown="handleDragKeydown($event, index)"
        >
          <GripVertical :size="13" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="assistant-queue-preview"
          :disabled="disabled"
          :title="item.prompt || queuedMessagePreview(item)"
          @click="$emit('edit', item.id)"
        >
          <span class="assistant-queue-text">{{ queuedMessagePreview(item) }}</span>
          <small v-if="contextSummary(item)" class="assistant-queue-meta">{{ contextSummary(item) }}</small>
        </button>
        <div class="assistant-queue-actions">
          <button
            type="button"
            class="icon-button assistant-queue-action"
            :disabled="disabled"
            :aria-label="busy ? t('中断当前生成并立即发送') : t('立即发送')"
            :data-tooltip="busy ? t('中断当前生成并立即发送') : t('立即发送')"
            @click="$emit('steer', item.id)"
          >
            <CornerDownLeft :size="13" />
          </button>
          <button
            type="button"
            class="icon-button assistant-queue-action"
            :disabled="disabled"
            :aria-label="t('编辑这条消息')"
            :data-tooltip="t('编辑')"
            @click="$emit('edit', item.id)"
          >
            <Pencil :size="13" />
          </button>
          <button
            type="button"
            class="icon-button assistant-queue-action"
            :disabled="disabled"
            :aria-label="t('从队列移除')"
            :data-tooltip="t('移除')"
            @click="$emit('remove', item.id)"
          >
            <X :size="13" />
          </button>
        </div>
      </li>
        </ul>
      </div>
    </div>
  </section>
</template>

<style scoped>
@layer components {
.assistant-queue-tray {
  margin: 0 12px -1px;
  border: 1px solid color-mix(in srgb, var(--line) 75%, var(--paper));
  border-bottom: 0;
  border-radius: 14px 14px 0 0;
  background: color-mix(in srgb, var(--surface) 72%, var(--paper));
  overflow: hidden;
}

.assistant-queue-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px 5px 12px;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  font-size: 11px;
  color: var(--muted);
  transition: border-bottom-color var(--motion-base) var(--ease-standard);
}

.assistant-queue-tray.is-collapsed .assistant-queue-header {
  border-bottom-color: transparent;
}

.assistant-queue-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-weight: 500;
  color: var(--text-secondary);
}

.assistant-queue-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 10%, transparent);
  color: var(--text);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.assistant-queue-paused {
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--warning, #b97a16) 14%, transparent);
  color: var(--warning, #9a620b);
  font-size: 10px;
  font-weight: 500;
}

.assistant-queue-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.assistant-queue-text-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 6px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.4;
  transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard);
}

.assistant-queue-text-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.assistant-queue-resume {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 7%, transparent);
}

.assistant-queue-toggle {
  width: 24px;
  height: 22px;
  border-radius: 6px;
  color: var(--muted);
}

.assistant-queue-toggle:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.assistant-queue-toggle-icon {
  transition: transform var(--motion-spring) var(--ease-spring-smooth);
}

.assistant-queue-tray.is-collapsed .assistant-queue-toggle-icon {
  transform: rotate(180deg);
}

.assistant-queue-body {
  display: grid;
  grid-template-rows: 1fr;
  opacity: 1;
  transition:
    grid-template-rows var(--motion-spring) var(--ease-spring-smooth),
    opacity var(--motion-base) var(--ease-standard);
}

.assistant-queue-body.is-collapsed {
  grid-template-rows: 0fr;
  opacity: 0;
}

.assistant-queue-body-inner {
  min-height: 0;
  overflow: hidden;
}

.assistant-queue-list {
  position: relative;
  list-style: none;
  margin: 0;
  padding: 4px 6px;
  max-height: 144px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.assistant-queue-list.is-reordering {
  cursor: grabbing;
  user-select: none;
}

.assistant-queue-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 3px;
  min-height: 28px;
  padding: 2px 4px 2px 3px;
  border-radius: 8px;
  transition: background-color var(--motion-quick) var(--ease-standard);
}

.assistant-queue-item:hover,
.assistant-queue-item:focus-within {
  background: color-mix(in srgb, var(--hover) 85%, transparent);
}

.assistant-queue-list.is-reordering .assistant-queue-item {
  will-change: transform;
}

.assistant-queue-list.is-reordering .assistant-queue-item:not(.is-dragging) {
  transition: transform var(--motion-base, 180ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1));
}

.assistant-queue-list.is-reordering .assistant-queue-item:hover {
  background: transparent;
}

.assistant-queue-item.is-dragging,
.assistant-queue-list.is-reordering .assistant-queue-item.is-dragging:hover {
  z-index: 3;
  background: color-mix(in srgb, var(--hover) 85%, var(--surface));
}

@media (prefers-reduced-motion: reduce) {
  .assistant-queue-list.is-reordering .assistant-queue-item:not(.is-dragging) {
    transition: none;
  }
}

.assistant-queue-drag {
  flex: 0 0 18px;
  width: 18px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  color: var(--muted);
  opacity: 0;
  pointer-events: none;
  cursor: grab;
  touch-action: none;
  transition:
    opacity var(--motion-quick) var(--ease-standard),
    color var(--motion-quick) var(--ease-standard);
}

.assistant-queue-item:hover .assistant-queue-drag,
.assistant-queue-item:focus-within .assistant-queue-drag,
.assistant-queue-item.is-dragging .assistant-queue-drag {
  opacity: 1;
  pointer-events: auto;
}

.assistant-queue-drag:hover:not(:disabled),
.assistant-queue-drag:active:not(:disabled) {
  background: transparent;
  color: var(--text);
}

.assistant-queue-list.is-reordering .assistant-queue-drag {
  cursor: grabbing;
}

.assistant-queue-list.is-reordering .assistant-queue-preview,
.assistant-queue-list.is-reordering .assistant-queue-actions {
  pointer-events: none;
}

.assistant-queue-preview {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 3px 2px 0;
  text-align: left;
  color: var(--text);
  font-size: 12px;
  line-height: 1.4;
}

.assistant-queue-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-queue-meta {
  flex-shrink: 0;
  font-size: 10px;
  color: var(--muted);
  white-space: nowrap;
}

.assistant-queue-actions {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  flex-shrink: 0;
  opacity: 0.65;
  transition: opacity var(--motion-quick) var(--ease-standard);
}

.assistant-queue-item:hover .assistant-queue-actions,
.assistant-queue-item:focus-within .assistant-queue-actions {
  opacity: 1;
}

@media (hover: none) {
  .assistant-queue-drag {
    opacity: 0.7;
    pointer-events: auto;
  }

  .assistant-queue-actions {
    opacity: 1;
  }
}

.assistant-queue-action {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--muted);
}

.assistant-queue-action:hover:not(:disabled) {
  background: var(--paper);
  color: var(--text);
}
}
</style>
