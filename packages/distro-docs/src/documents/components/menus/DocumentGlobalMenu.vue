<script setup lang="ts">
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window, document } = useWindowContext();

import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t } from '@tano.page/workbench/i18n';
import { nextTick, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { Settings2, ChevronRight } from 'lucide-vue-next';
import { useDocumentSubmenu } from './use-document-submenu';

const panelId = useId();
const trigger = ref<HTMLButtonElement>();
const panel = ref<HTMLElement>();
const { open, activate, close, cancelClose, scheduleClose } = useDocumentSubmenu(trigger);
const position = ref({ left: '0px', top: '0px' });
async function show(focus = false) {
  activate();
  await nextTick();
  const anchor = trigger.value?.closest('.document-dropdown')?.getBoundingClientRect();
  const row = trigger.value?.getBoundingClientRect();
  if (!anchor || !row || !panel.value) return;
  const { width, height } = panel.value.getBoundingClientRect();
  const gap = 4, overlap = 4, edge = 8;
  let left = anchor.right + gap, top = row.top - 5;
  let side = 'right';
  if (left + width > window.innerWidth - edge) {
    side = 'left';
    left = anchor.left - width + overlap;
    if (left < edge) {
      side = 'down';
      left = anchor.right - width;
      top = row.bottom + gap;
    }
  }
  position.value = {
    left: `${Math.max(edge, Math.min(left, window.innerWidth - width - edge))}px`,
    top: `${Math.max(edge, Math.min(top, window.innerHeight - height - edge))}px`,
  };
  panel.value.dataset.surfaceSide = side === 'down' && parseFloat(position.value.top) < row.top ? 'up' : side;
  if (focus) panel.value.focus({ preventScroll: true });
}
function triggerKeydown(event: KeyboardEvent) {
  if (!['ArrowRight', 'Enter', ' '].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  void show(true);
}
function panelKeydown(event: KeyboardEvent) {
  event.stopPropagation();
  if (['Escape', 'ArrowLeft'].includes(event.key)) {
    event.preventDefault();
    close();
    trigger.value?.focus();
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const items = [...panel.value!.querySelectorAll<HTMLButtonElement>('button')];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : current < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[index]?.focus();
  } else if (event.key === 'Tab') close();
}
function outside(event: PointerEvent) {
  if (!panel.value?.contains(event.target as Node) && !trigger.value?.contains(event.target as Node)) close();
}
onMounted(() => {
  window.addEventListener('pointerdown', outside);
  window.addEventListener('resize', close);
});
onBeforeUnmount(() => {
  cancelClose();
  window.removeEventListener('pointerdown', outside);
  window.removeEventListener('resize', close);
});

</script>

<template>
  <button ref="trigger" type="button" class="document-global-trigger"
    aria-haspopup="menu" :aria-expanded="open" :aria-controls="open ? panelId : undefined"
    @pointerenter="show()" @pointerleave="scheduleClose"
    @click="show(true)" @keydown="triggerKeydown">
    <Settings2 :size="15" />{{ t('工作区选项') }}<ChevronRight class="document-global-chevron" :size="14" />
  </button>
  <Teleport :to="document.body">
    <div v-surface-motion="'DocumentGlobalMenu:0'" v-if="open" :id="panelId" ref="panel" class="dropdown compact-action-menu document-global-menu page-context-menu workspace-options-menu" data-surface-role="popover"
      :style="position" role="menu" :aria-label="t('工作区选项')" tabindex="-1"
      @contextmenu.stop.prevent @pointerenter="cancelClose" @pointerleave="scheduleClose" @keydown="panelKeydown">
      <slot />
    </div>
  </Teleport>
</template>
