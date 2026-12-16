<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Minus, Plus, X } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';

const props = defineProps<{
  image: { url: string; label: string; dims?: string } | null;
}>();
const emit = defineEmits<{ close: [] }>();

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.25;

const zoom = ref(1);
const offset = ref({ x: 0, y: 0 });
const dragging = ref(false);
let dragOrigin: { pointer: number; x: number; y: number; offsetX: number; offsetY: number } | undefined;

watch(() => props.image?.url, () => {
  zoom.value = 1;
  offset.value = { x: 0, y: 0 };
  dragging.value = false;
  dragOrigin = undefined;
});

function setZoom(next: number) {
  const clamped = Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, next)) * 100) / 100;
  zoom.value = clamped;
  if (clamped <= 1) offset.value = { x: 0, y: 0 };
}
function zoomIn() { setZoom(zoom.value + ZOOM_STEP); }
function zoomOut() { setZoom(zoom.value - ZOOM_STEP); }
function resetZoom() {
  zoom.value = 1;
  offset.value = { x: 0, y: 0 };
}
function onWheel(event: WheelEvent) {
  if (!props.image) return;
  setZoom(zoom.value + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
}
function onPointerDown(event: PointerEvent) {
  if (zoom.value <= 1 || event.button !== 0) return;
  const target = event.currentTarget as HTMLElement;
  dragOrigin = { pointer: event.pointerId, x: event.clientX, y: event.clientY, offsetX: offset.value.x, offsetY: offset.value.y };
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
function onKeydown(event: KeyboardEvent) {
  if (!props.image) return;
  if (event.key === 'Escape') { event.preventDefault(); emit('close'); }
  else if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomIn(); }
  else if (event.key === '-') { event.preventDefault(); zoomOut(); }
  else if (event.key === '0') { event.preventDefault(); resetZoom(); }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="image"
      class="assistant-image-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="image.label"
      @click.self="emit('close')"
      @wheel.prevent="onWheel"
    >
      <button
        type="button"
        class="assistant-image-lightbox-close"
        :aria-label="t('关闭')"
        :data-tooltip="t('关闭')"
        @click="emit('close')"
      >
        <X :size="17" />
      </button>
      <img
        class="assistant-image-lightbox-img"
        :class="{ 'is-zoomed': zoom > 1, 'is-dragging': dragging }"
        :src="image.url"
        :alt="image.label"
        :style="{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})` }"
        draggable="false"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @dblclick="zoom > 1 ? resetZoom() : setZoom(2)"
      />
      <div class="assistant-image-lightbox-zoom" role="group" :aria-label="t('缩放')">
        <button type="button" class="assistant-image-lightbox-zoom-btn" :disabled="zoom <= MIN_ZOOM" :aria-label="t('缩小')" @click="zoomOut">
          <Minus :size="15" />
        </button>
        <button type="button" class="assistant-image-lightbox-zoom-value" :aria-label="t('重置缩放')" @click="resetZoom">
          {{ Math.round(zoom * 100) }}%
        </button>
        <button type="button" class="assistant-image-lightbox-zoom-btn" :disabled="zoom >= MAX_ZOOM" :aria-label="t('放大')" @click="zoomIn">
          <Plus :size="15" />
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.assistant-image-lightbox {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: grid;
  place-items: center;
  padding: 56px 32px 76px;
  background: rgb(0 0 0 / 48%);
  backdrop-filter: blur(2px);
  animation: lightbox-fade-in var(--motion-quick, 140ms) var(--ease-standard, ease) both;
}
@keyframes lightbox-fade-in { from { opacity: 0; } }
.assistant-image-lightbox-close {
  position: fixed;
  top: 52px;
  right: 20px;
  z-index: 202;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
  border-radius: 50%;
  background: var(--paper);
  color: var(--text-secondary);
  box-shadow: 0 4px 14px -4px rgb(0 0 0 / 24%);
  cursor: pointer;
  transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard), transform var(--motion-quick) var(--ease-standard);
}
.assistant-image-lightbox-close:hover { background: var(--surface); color: var(--text); }
.assistant-image-lightbox-close:active { transform: scale(0.94); }
.assistant-image-lightbox-img {
  display: block;
  max-width: min(86vw, 1280px);
  max-height: calc(100dvh - 132px);
  border-radius: 4px;
  object-fit: contain;
  background: var(--paper);
  box-shadow: 0 24px 64px -16px rgb(0 0 0 / 38%);
  user-select: none;
  transform-origin: center center;
  transition: transform 140ms var(--ease-standard, ease);
}
.assistant-image-lightbox-img.is-zoomed { cursor: grab; }
.assistant-image-lightbox-img.is-dragging { cursor: grabbing; transition: none; }
.assistant-image-lightbox-zoom {
  position: fixed;
  bottom: 22px;
  left: 50%;
  z-index: 202;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
  border-radius: 999px;
  background: var(--paper);
  box-shadow: 0 6px 22px -4px rgb(0 0 0 / 24%);
}
.assistant-image-lightbox-zoom-btn {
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
  transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard);
}
.assistant-image-lightbox-zoom-btn:hover:not(:disabled) { background: var(--surface); color: var(--text); }
.assistant-image-lightbox-zoom-btn:disabled { opacity: 0.35; cursor: default; }
.assistant-image-lightbox-zoom-value {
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
  transition: background-color var(--motion-quick) var(--ease-standard);
}
.assistant-image-lightbox-zoom-value:hover { background: var(--surface); }
@media (prefers-reduced-motion: reduce) {
  .assistant-image-lightbox, .assistant-image-lightbox-img { animation: none; transition: none; }
}
</style>
