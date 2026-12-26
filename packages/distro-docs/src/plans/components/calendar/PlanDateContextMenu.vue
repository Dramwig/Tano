<script setup lang="ts">
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window, document } = useWindowContext();

import { isNode } from '@tano.page/editor/dom-realm';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t } from '@tano.page/workbench/i18n';
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CalendarDays, CalendarPlus, FileText, ListPlus } from 'lucide-vue-next';
import { localDayKey } from '../../calendar';

const props = withDefaults(
  defineProps<{
    id: string;
    date: Date;
    position: { x: number; y: number };
    canCreate: boolean;
    canOpenDailyNote?: boolean;
    showGoToToday?: boolean;
  }>(),
  {
    canOpenDailyNote: false,
    showGoToToday: true,
  },
);

const emit = defineEmits<{
  action: [action: 'new-event' | 'new-task' | 'open-daily-note' | 'today'];
  close: [restoreFocus: boolean];
}>();

const menu = ref<HTMLElement>();
const position = ref(props.position);

async function place() {
  await nextTick();
  if (!menu.value) return;
  position.value = {
    x: Math.max(8, Math.min(props.position.x, window.innerWidth - menu.value.offsetWidth - 8)),
    y: Math.max(8, Math.min(props.position.y, window.innerHeight - menu.value.offsetHeight - 8)),
  };
  (menu.value.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu.value).focus({
    preventScroll: true,
  });
}

function outside(event: Event) {
  if (!isNode(event.target) || !menu.value?.contains(event.target)) emit('close', false);
}

function dismiss() {
  emit('close', false);
}

function keydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault();
    emit('close', true);
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const buttons = [
      ...(menu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []),
    ];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
}

watch(() => props.position, place);

onMounted(() => {
  void place();
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('contextmenu', outside, true);
  window.addEventListener('focusin', outside);
  window.addEventListener('scroll', outside, true);
  window.addEventListener('resize', dismiss);
});

onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('contextmenu', outside, true);
  window.removeEventListener('focusin', outside);
  window.removeEventListener('scroll', outside, true);
  window.removeEventListener('resize', dismiss);
});
</script>

<template>
  <Teleport :to="document.body">
    <div
      v-surface-motion="'PlanDateContextMenu:0'"
      :id="id"
      ref="menu"
      class="dropdown compact-action-menu plan-date-context-menu"
      data-surface-role="popover"
      role="menu"
      tabindex="-1"
      :aria-label="t('{0} 日期操作', [localDayKey(date)])"
      :style="{ left: `${position.x}px`, top: `${position.y}px` }"
      @contextmenu.stop.prevent
      @keydown.stop="keydown"
    >
      <button
        type="button"
        role="menuitem"
        :disabled="!canCreate"
        @click="emit('action', 'new-event')"
      >
        <CalendarPlus :size="14" aria-hidden="true" />{{ t('在此日新建事件') }}
      </button>
      <button
        type="button"
        role="menuitem"
        :disabled="!canCreate"
        @click="emit('action', 'new-task')"
      >
        <ListPlus :size="14" aria-hidden="true" />{{ t('在此日新建任务') }}
      </button>
      <template v-if="canOpenDailyNote || showGoToToday">
        <div class="menu-divider" role="separator" />
        <button
          v-if="canOpenDailyNote"
          type="button"
          role="menuitem"
          @click="emit('action', 'open-daily-note')"
        >
          <FileText :size="14" aria-hidden="true" />{{ t('打开当天笔记') }}
        </button>
        <button
          v-if="showGoToToday"
          type="button"
          role="menuitem"
          @click="emit('action', 'today')"
        >
          <CalendarDays :size="14" aria-hidden="true" />{{ t('回到今天') }}
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.plan-date-context-menu {
  position: fixed;
  z-index: 100;
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
}
</style>
