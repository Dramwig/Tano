<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { Archive, Check, ChevronDown, Cloud, MoreHorizontal, RefreshCw } from 'lucide-vue-next';
import { animate } from 'motion/mini';
import { MOTION_DURATION, canAnimate, springEasing } from '@tano/editor/motion';
import { vSurfaceMotion } from '@tano/editor/surface-motion';
import { t } from '../../../i18n/i18n';
import { useWindowContext } from '../../../windows/context';
import { usePlanSyncStore } from '../../../stores/plan-sync';
import type { CalendarViewMode, PlanViewKind } from '../../calendar';

const { window, document } = useWindowContext();
const getComputedStyle = (element: Element, pseudo?: string | null) => window.getComputedStyle(element, pseudo);
let planSync: ReturnType<typeof usePlanSyncStore> | undefined;
try {
  planSync = usePlanSyncStore();
} catch {
  planSync = undefined;
}
const syncSummary = computed(
  () => planSync?.syncSummary ?? { syncing: false, errorCount: 0, conflictCount: 0, totalCount: 0 },
);
const hasSyncIssue = computed(
  () => syncSummary.value.errorCount > 0 || syncSummary.value.conflictCount > 0,
);
const syncTooltip = computed(() => {
  if (syncSummary.value.syncing) return t('正在同步日历与 Todo…');
  if (syncSummary.value.conflictCount > 0)
    return t('日历与 Todo 同步（{0} 条冲突待处理）', [syncSummary.value.conflictCount]);
  if (syncSummary.value.errorCount > 0)
    return t('日历与 Todo 同步（{0} 个连接出错）', [syncSummary.value.errorCount]);
  if (syncSummary.value.totalCount > 0)
    return t('日历与 Todo 同步（{0} 个连接）', [syncSummary.value.totalCount]);
  return t('日历与 Todo 同步与导入');
});

const props = withDefaults(
  defineProps<{
    isVisible: (id: string) => boolean;
    section?: 'leading' | 'trailing' | 'all';
    planView?: PlanViewKind;
    calendarPeriod: string;
    calendarMode: CalendarViewMode;
    calendarModeLabel: string;
    calendarModeOptions: readonly { mode: CalendarViewMode; label: string }[];
    calendarModeOpen: boolean;
  }>(),
  { section: 'all', planView: 'calendar' },
);

const emit = defineEmits<{
  'update:calendarModeOpen': [open: boolean];
  'select-plan-view': [view: PlanViewKind];
  'select-mode': [mode: CalendarViewMode];
  'open-archive': [];
}>();

const showLeading = computed(() => props.section === 'leading' || props.section === 'all');
const showTrailing = computed(() => props.section === 'trailing' || props.section === 'all');

const modeAnchor = ref<HTMLElement>();
const indicator = ref<HTMLElement>();
const calendarTrigger = ref<HTMLElement>();
const tasksTrigger = ref<HTMLElement>();
const modeSuffix = ref<HTMLElement>();
const moreAnchor = ref<HTMLElement>();
const moreOpen = ref(false);
const indicatorReady = ref(false);

type IndicatorRect = { x: number; width: number };
let suffixMotion: ReturnType<typeof animate> | undefined;
let indicatorMotion: ReturnType<typeof animate> | undefined;
let pendingTransition:
  | {
      suffixWidth: number;
      suffixOpacity: number;
      indicator?: IndicatorRect;
    }
  | undefined;
let switcherResize: ResizeObserver | undefined;

function activeSegmentElement(view: PlanViewKind = props.planView): HTMLElement | undefined {
  return view === 'tasks' ? tasksTrigger.value : calendarTrigger.value;
}

function measureRelative(element: HTMLElement | undefined, host: HTMLElement | undefined): IndicatorRect | undefined {
  if (!element || !host) return undefined;
  const hostRect = host.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0) return undefined;
  return {
    x: rect.left - hostRect.left - host.clientLeft,
    width: rect.width,
  };
}

function applyIndicatorRect(rect: IndicatorRect) {
  const el = indicator.value;
  if (!el) return;
  el.style.transform = `translateX(${rect.x}px)`;
  el.style.width = `${rect.width}px`;
  indicatorReady.value = true;
}

function syncIndicator() {
  const rect = measureRelative(activeSegmentElement(), modeAnchor.value);
  if (!rect) return;
  applyIndicatorRect(rect);
}

function cancelSwitcherMotions() {
  suffixMotion?.cancel();
  suffixMotion = undefined;
  indicatorMotion?.cancel();
  indicatorMotion = undefined;
  if (modeSuffix.value) {
    modeSuffix.value.style.removeProperty('width');
    modeSuffix.value.style.removeProperty('opacity');
  }
}

watch(
  [() => props.planView, () => props.calendarModeLabel],
  (_next, prev) => {
    const host = modeAnchor.value;
    const suffix = modeSuffix.value;
    if (!host || !suffix) {
      pendingTransition = undefined;
      return;
    }
    const prevPlanView = prev[0];
    const suffixWidth = suffix.getBoundingClientRect().width;
    const rawOpacity = suffixMotion ? parseFloat(getComputedStyle(suffix).opacity) : Number.NaN;
    const suffixOpacity = Number.isFinite(rawOpacity) ? rawOpacity : prevPlanView === 'calendar' ? 1 : 0;
    const fromIndicator =
      (indicatorReady.value ? measureRelative(indicator.value, host) : undefined) ??
      measureRelative(activeSegmentElement(prevPlanView), host);
    cancelSwitcherMotions();
    pendingTransition = {
      suffixWidth,
      suffixOpacity,
      indicator: fromIndicator,
    };
  },
  { flush: 'pre' },
);

watch(
  [() => props.planView, () => props.calendarModeLabel],
  () => {
    const snapshot = pendingTransition;
    pendingTransition = undefined;
    const host = modeAnchor.value;
    const suffix = modeSuffix.value;
    const indicatorEl = indicator.value;
    if (!host || !suffix) return;

    const toSuffixWidth = props.planView === 'calendar' ? suffix.getBoundingClientRect().width : 0;
    const toSuffixOpacity = props.planView === 'calendar' ? 1 : 0;
    const toIndicator = measureRelative(activeSegmentElement(), host);

    if (!snapshot || !canAnimate(host)) {
      if (toIndicator) applyIndicatorRect(toIndicator);
      return;
    }

    const duration = MOTION_DURATION.smooth / 1000;
    const ease = springEasing('smooth');

    if (
      Math.abs(toSuffixWidth - snapshot.suffixWidth) >= 0.5 ||
      Math.abs(toSuffixOpacity - snapshot.suffixOpacity) >= 0.01
    ) {
      const animation = animate(
        suffix,
        {
          width: [`${snapshot.suffixWidth}px`, `${toSuffixWidth}px`],
          opacity: [snapshot.suffixOpacity, toSuffixOpacity],
        },
        { duration, ease },
      );
      suffixMotion = animation;
      void animation.finished.then(
        () => {
          if (suffixMotion !== animation) return;
          suffixMotion = undefined;
          animation.cancel();
          suffix.style.removeProperty('width');
          suffix.style.removeProperty('opacity');
        },
        () => {
          if (suffixMotion === animation) suffixMotion = undefined;
        },
      );
    }

    if (indicatorEl && toIndicator) {
      applyIndicatorRect(toIndicator);
      const from = snapshot.indicator;
      if (
        from &&
        (Math.abs(toIndicator.x - from.x) >= 0.5 || Math.abs(toIndicator.width - from.width) >= 0.5)
      ) {
        const animation = animate(
          indicatorEl,
          {
            transform: [`translateX(${from.x}px)`, `translateX(${toIndicator.x}px)`],
            width: [`${from.width}px`, `${toIndicator.width}px`],
          },
          { duration, ease },
        );
        indicatorMotion = animation;
        void animation.finished.then(
          () => {
            if (indicatorMotion !== animation) return;
            indicatorMotion = undefined;
            animation.cancel();
            syncIndicator();
          },
          () => {
            if (indicatorMotion === animation) indicatorMotion = undefined;
          },
        );
      }
    }
  },
  { flush: 'post' },
);

watch(
  modeAnchor,
  (el) => {
    switcherResize?.disconnect();
    switcherResize = undefined;
    if (!el) return;
    syncIndicator();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        if (!suffixMotion && !indicatorMotion) syncIndicator();
      });
      observer.observe(el);
      switcherResize = observer;
    }
  },
  { flush: 'post' },
);

onMounted(() => {
  syncIndicator();
});

function closeMenusOnOutside(event: PointerEvent) {
  const target = event.target as Node | null;
  if (!target) return;
  if (props.calendarModeOpen && !modeAnchor.value?.contains(target)) {
    emit('update:calendarModeOpen', false);
  }
  if (moreOpen.value && !moreAnchor.value?.contains(target)) {
    moreOpen.value = false;
  }
}

const anyMenuOpen = computed(() => props.calendarModeOpen || moreOpen.value);
watch(anyMenuOpen, (open) => {
  if (open) document.addEventListener('pointerdown', closeMenusOnOutside, true);
  else document.removeEventListener('pointerdown', closeMenusOnOutside, true);
});
onUnmounted(() => {
  cancelSwitcherMotions();
  switcherResize?.disconnect();
  document.removeEventListener('pointerdown', closeMenusOnOutside, true);
});

function onCalendarSegmentClick() {
  if (props.planView === 'calendar') {
    emit('update:calendarModeOpen', !props.calendarModeOpen);
  } else {
    emit('select-plan-view', 'calendar');
  }
}

function openArchiveFromMenu() {
  moreOpen.value = false;
  emit('open-archive');
}

function openConnectionsDialog() {
  moreOpen.value = false;
  planSync?.openDialog(props.planView === 'tasks' ? 'todo' : 'calendar');
}
</script>

<template>
  <div
    class="calendar-topbar-controls"
    :class="{
      'calendar-topbar-leading': section === 'leading',
      'calendar-topbar-trailing': section === 'trailing',
    }"
    role="group"
    :aria-label="t('日历导航')"
  >
    <template v-if="showLeading">
      <span
        v-if="planView === 'calendar' && isVisible('calendar-period')"
        class="calendar-topbar-period"
      >
        {{ calendarPeriod }}
      </span>
    </template>

    <template v-if="showTrailing">
      <slot name="filters" />
      <div
        v-if="isVisible('calendar-mode')"
        ref="modeAnchor"
        class="plan-view-switcher"
        :class="{ 'has-indicator': indicatorReady }"
        role="group"
        :aria-label="t('切换计划视图')"
        @keydown.esc.stop.prevent="emit('update:calendarModeOpen', false)"
      >
        <span ref="indicator" class="plan-view-indicator" aria-hidden="true" />
        <div class="calendar-view-picker">
          <button
            ref="calendarTrigger"
            type="button"
            class="plan-view-calendar-trigger"
            :class="{ active: planView === 'calendar' }"
            data-no-selection-pop
            :aria-pressed="planView === 'calendar'"
            :aria-label="planView === 'calendar' ? t('切换日历视图') : t('日历')"
            :data-tooltip="planView === 'calendar' ? t('Ctrl + 滚轮：切换日历视图') : undefined"
            :aria-haspopup="planView === 'calendar' ? 'menu' : undefined"
            :aria-expanded="planView === 'calendar' ? calendarModeOpen : undefined"
            @click="onCalendarSegmentClick"
          >
            <span>{{ t('日历') }}</span>
            <span
              ref="modeSuffix"
              class="plan-view-mode-suffix"
              :class="{ 'is-collapsed': planView !== 'calendar' }"
              :aria-hidden="planView !== 'calendar' ? 'true' : undefined"
            >
              <span class="plan-view-mode-sep" aria-hidden="true">·</span>
              <span class="plan-view-mode-label">{{ calendarModeLabel }}</span>
              <ChevronDown :size="13" class="plan-view-chevron" aria-hidden="true" />
            </span>
          </button>
          <div
            v-surface-motion="'App:4'"
            v-if="planView === 'calendar' && calendarModeOpen"
            class="calendar-view-menu"
            role="menu"
            :aria-label="t('日历视图')"
          >
            <button
              v-for="option in calendarModeOptions"
              :key="option.mode"
              type="button"
              role="menuitemradio"
              :aria-checked="calendarMode === option.mode"
              @click="emit('select-mode', option.mode)"
            >
              {{ option.label }}<Check v-if="calendarMode === option.mode" :size="15" />
            </button>
          </div>
        </div>
        <button
          ref="tasksTrigger"
          type="button"
          class="plan-view-tasks-trigger"
          :class="{ active: planView === 'tasks' }"
          data-no-selection-pop
          :aria-pressed="planView === 'tasks'"
          @click="emit('select-plan-view', 'tasks')"
        >
          {{ t('任务') }}
        </button>
      </div>
      <button
        v-if="planSync && isVisible('calendar-events')"
        type="button"
        class="icon-button calendar-topbar-sync"
        :class="{ 'is-syncing': syncSummary.syncing, 'has-issue': hasSyncIssue }"
        :aria-label="syncTooltip"
        :data-tooltip="syncTooltip"
        @click="openConnectionsDialog"
      >
        <RefreshCw v-if="syncSummary.syncing" :size="15" class="calendar-sync-spin" aria-hidden="true" />
        <Cloud v-else :size="15" aria-hidden="true" />
        <span v-if="hasSyncIssue" class="calendar-sync-dot" aria-hidden="true" />
      </button>
      <div
        v-if="isVisible('calendar-events')"
        ref="moreAnchor"
        class="calendar-view-picker"
        @keydown.esc.stop.prevent="moreOpen = false"
      >
        <button
          type="button"
          class="icon-button calendar-topbar-more"
          :aria-label="t('更多操作')"
          :data-tooltip="t('更多操作')"
          aria-haspopup="menu"
          :aria-expanded="moreOpen"
          @click="moreOpen = !moreOpen"
        >
          <MoreHorizontal :size="16" />
        </button>
        <div
          v-surface-motion="'App:4'"
          v-if="moreOpen"
          class="calendar-view-menu calendar-more-menu"
          role="menu"
          :aria-label="t('更多操作')"
        >
          <button v-if="planSync" type="button" role="menuitem" @click="openConnectionsDialog">
            <span class="calendar-more-item-label"><Cloud :size="14" aria-hidden="true" />{{ t('日历与 Todo 同步') }}</span>
          </button>
          <button type="button" role="menuitem" @click="openArchiveFromMenu">
            <span class="calendar-more-item-label"><Archive :size="14" aria-hidden="true" />{{ t('已归档事项') }}</span>
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
@layer components {
.calendar-topbar-sync { position: relative; }
.calendar-sync-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--warning, #d97706);
}
.calendar-sync-spin {
  animation: calendar-sync-spin 1.1s linear infinite;
}
@keyframes calendar-sync-spin {
  to { transform: rotate(360deg); }
}
}
</style>
