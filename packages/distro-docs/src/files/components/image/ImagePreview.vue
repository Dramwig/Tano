<script setup lang="ts">
import { ref, watch } from 'vue';
import { Minus, Plus } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import PreviewSkeleton from '@tano.page/workspace/documents/components/PreviewSkeleton.vue';

const props = defineProps<{
  src: string;
  alt: string;
  path: string;
  loading?: boolean;
}>();

const emit = defineEmits<{
  load: [];
  error: [];
}>();

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8;
const ZOOM_STEP = 0.25;

const viewport = ref<HTMLElement>();
const zoom = ref(1);
const offset = ref({ x: 0, y: 0 });
const dragging = ref(false);
const animated = ref(false);
let dragOrigin: { pointer: number; x: number; y: number; offsetX: number; offsetY: number } | undefined;

watch(() => props.src, () => {
  zoom.value = 1;
  offset.value = { x: 0, y: 0 };
  dragging.value = false;
  animated.value = false;
  dragOrigin = undefined;
});

function clampZoom(value: number) {
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value)) * 100) / 100;
}

function setZoom(next: number, anchor?: { clientX: number; clientY: number }, smooth = false) {
  const previous = zoom.value;
  const clamped = clampZoom(next);
  animated.value = smooth;
  if (clamped === previous) return;
  zoom.value = clamped;
  if (clamped <= 1) {
    offset.value = { x: 0, y: 0 };
    return;
  }
  if (anchor && viewport.value) {
    const rect = viewport.value.getBoundingClientRect();
    const px = anchor.clientX - (rect.left + rect.width / 2);
    const py = anchor.clientY - (rect.top + rect.height / 2);
    const ratio = clamped / previous;
    offset.value = {
      x: px - (px - offset.value.x) * ratio,
      y: py - (py - offset.value.y) * ratio,
    };
  }
}

function zoomIn() { setZoom(zoom.value + ZOOM_STEP, undefined, true); }
function zoomOut() { setZoom(zoom.value - ZOOM_STEP, undefined, true); }
function resetZoom() {
  animated.value = true;
  zoom.value = 1;
  offset.value = { x: 0, y: 0 };
}

function onWheel(event: WheelEvent) {
  if (props.loading || event.deltaY === 0) return;
  event.preventDefault();
  const factor = Math.min(2, Math.max(0.5, Math.exp(-event.deltaY * 0.002)));
  setZoom(zoom.value * factor, { clientX: event.clientX, clientY: event.clientY }, false);
}

function onPointerDown(event: PointerEvent) {
  if (props.loading || event.button !== 0) return;
  const target = event.currentTarget as HTMLElement;
  target.focus({ preventScroll: true });
  dragOrigin = {
    pointer: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    offsetX: offset.value.x,
    offsetY: offset.value.y,
  };
  animated.value = false;
  dragging.value = true;
  target.setPointerCapture?.(event.pointerId);
  event.preventDefault();
}

function onPointerMove(event: PointerEvent) {
  if (!dragOrigin || dragOrigin.pointer !== event.pointerId) return;
  offset.value = {
    x: dragOrigin.offsetX + (event.clientX - dragOrigin.x),
    y: dragOrigin.offsetY + (event.clientY - dragOrigin.y),
  };
}

function onPointerUp(event: PointerEvent) {
  if (!dragOrigin || dragOrigin.pointer !== event.pointerId) return;
  const target = event.currentTarget as HTMLElement;
  if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
  dragOrigin = undefined;
  dragging.value = false;
}

function onDoubleClick(event: MouseEvent) {
  if (props.loading) return;
  if (zoom.value !== 1 || offset.value.x !== 0 || offset.value.y !== 0) resetZoom();
  else setZoom(2, { clientX: event.clientX, clientY: event.clientY }, true);
}

function onKeydown(event: KeyboardEvent) {
  if (props.loading) return;
  if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomIn(); }
  else if (event.key === '-') { event.preventDefault(); zoomOut(); }
  else if (event.key === '0') { event.preventDefault(); resetZoom(); }
}
</script>

<template>
  <div
    ref="viewport"
    class="image-preview"
    :class="{ 'is-dragging': dragging }"
    tabindex="0"
    :aria-busy="loading"
    :aria-label="alt || t('附件预览')"
    @wheel="onWheel"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @dblclick="onDoubleClick"
    @keydown="onKeydown"
  >
    <PreviewSkeleton v-if="loading" :path="path" />
    <img
      v-show="!loading"
      :key="src"
      class="image-preview-img"
      :class="{ 'is-animated': animated && !dragging }"
      :src="src"
      :alt="alt"
      :style="{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }"
      draggable="false"
      @load="emit('load')"
      @error="emit('error')"
    />
    <div
      v-if="!loading"
      class="image-preview-zoom"
      role="group"
      :aria-label="t('预览缩放')"
      @pointerdown.stop
      @dblclick.stop
    >
      <button
        type="button"
        class="image-preview-zoom-btn"
        :disabled="zoom <= MIN_ZOOM"
        :aria-label="t('缩小')"
        :title="t('缩小')"
        @click="zoomOut"
      >
        <Minus :size="15" />
      </button>
      <button
        type="button"
        class="image-preview-zoom-value"
        :aria-label="t('重置缩放')"
        :title="t('重置缩放')"
        @click="resetZoom"
      >
        {{ Math.round(zoom * 100) }}%
      </button>
      <button
        type="button"
        class="image-preview-zoom-btn"
        :disabled="zoom >= MAX_ZOOM"
        :aria-label="t('放大')"
        :title="t('放大')"
        @click="zoomIn"
      >
        <Plus :size="15" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.image-preview {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  padding: 24px;
  box-sizing: border-box;
  overflow: hidden;
  user-select: none;
  touch-action: none;
  cursor: grab;
  outline: none;
}
.image-preview.is-dragging {
  cursor: grabbing;
}
.image-preview:focus,
.image-preview:focus-visible {
  outline: none;
}
.image-preview > .preview-skeleton {
  width: 100%;
  height: 100%;
}
.image-preview-img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  user-select: none;
  transform-origin: center center;
}
.image-preview-img.is-animated {
  transition: transform 140ms var(--ease-standard, ease);
}
.image-preview-zoom {
  position: absolute;
  bottom: 18px;
  left: 50%;
  z-index: 2;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
  border-radius: 999px;
  background: var(--paper);
  box-shadow: var(--overlay-shadow, 0 6px 22px -4px rgb(0 0 0 / 16%));
  cursor: default;
}
.image-preview-zoom-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color var(--motion-quick, 120ms) var(--ease-standard, ease), color var(--motion-quick, 120ms) var(--ease-standard, ease);
}
.image-preview-zoom-btn:hover:not(:disabled) {
  background: var(--surface);
  color: var(--text);
}
.image-preview-zoom-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
.image-preview-zoom-value {
  min-width: 52px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background-color var(--motion-quick, 120ms) var(--ease-standard, ease);
}
.image-preview-zoom-value:hover {
  background: var(--surface);
}
@media (max-width: 640px) {
  .image-preview { padding: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .image-preview-img.is-animated { transition: none; }
}
</style>
