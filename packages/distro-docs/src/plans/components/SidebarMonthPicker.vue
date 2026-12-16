<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-vue-next';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { useWindowContext } from '@tano.page/workbench/windows/context';

const props = defineProps<{
  month: Date;
  monthTitle: string;
}>();

const emit = defineEmits<{
  select: [year: number, monthIndex: number];
}>();

const { document } = useWindowContext();
const anchor = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const open = ref(false);
const mode = ref<'month' | 'year'>('month');
const draftYear = ref(props.month.getFullYear());
const yearPageStart = ref(Math.floor(props.month.getFullYear() / 12) * 12);

const months = computed(() =>
  Array.from({ length: 12 }, (_, index) => ({
    index,
    label:
      uiLocale.value === 'zh-CN'
        ? t('{0}月', [index + 1])
        : new Date(draftYear.value, index, 1).toLocaleDateString(uiLocale.value, { month: 'short' }),
  })),
);

const years = computed(() => Array.from({ length: 12 }, (_, offset) => yearPageStart.value + offset));

function openPicker() {
  draftYear.value = props.month.getFullYear();
  yearPageStart.value = Math.floor(draftYear.value / 12) * 12;
  mode.value = 'month';
  open.value = true;
}

function toggle() {
  if (open.value) open.value = false;
  else openPicker();
}

function close(restoreFocus = false) {
  open.value = false;
  if (restoreFocus) trigger.value?.focus();
}

function stepPrev() {
  if (mode.value === 'year') {
    yearPageStart.value -= 12;
  } else {
    draftYear.value -= 1;
  }
}

function stepNext() {
  if (mode.value === 'year') {
    yearPageStart.value += 12;
  } else {
    draftYear.value += 1;
  }
}

function toggleMode() {
  if (mode.value === 'month') {
    yearPageStart.value = Math.floor(draftYear.value / 12) * 12;
    mode.value = 'year';
  } else {
    mode.value = 'month';
  }
}

function pickYear(year: number) {
  draftYear.value = year;
  mode.value = 'month';
}

function pickMonth(monthIndex: number) {
  emit('select', draftYear.value, monthIndex);
  close(true);
}

function onOutsidePointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (!target || anchor.value?.contains(target)) return;
  close();
}

watch(open, (isOpen) => {
  if (isOpen) document.addEventListener('pointerdown', onOutsidePointerDown, true);
  else document.removeEventListener('pointerdown', onOutsidePointerDown, true);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onOutsidePointerDown, true);
});
</script>

<template>
  <div ref="anchor" class="sidebar-month-picker" @keydown.esc.stop.prevent="close(true)">
    <button
      ref="trigger"
      type="button"
      class="sidebar-calendar-month-trigger"
      :class="{ open }"
      :title="monthTitle"
      :aria-label="t('切换年份和月份：{0}', [monthTitle])"
      aria-haspopup="dialog"
      :aria-expanded="open"
      @click="toggle"
    >
      <span class="sidebar-calendar-month-label">
        <template v-if="uiLocale !== 'zh-CN'">{{
          month.toLocaleDateString(uiLocale, { month: 'short', year: 'numeric' })
        }}</template>
        <template v-else
          ><span class="sidebar-calendar-year">{{ month.getFullYear() }} {{ t('年') }} </span
          >{{ month.getMonth() + 1 }} {{ t('月') }}</template
        >
      </span>
      <ChevronDown :size="13" class="sidebar-calendar-month-chevron" aria-hidden="true" />
    </button>
    <div
      v-if="open"
      v-surface-motion="'SidebarMonthPicker:1'"
      class="sidebar-month-popover"
      data-surface-role="popover"
      role="dialog"
      :aria-label="t('选择年份和月份')"
    >
      <div class="sidebar-month-popover-header">
        <button
          type="button"
          class="sidebar-month-nav"
          :aria-label="mode === 'year' ? t('上一组年份') : t('上一年')"
          @click="stepPrev"
        >
          <ChevronLeft :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="sidebar-month-mode-toggle"
          :aria-label="mode === 'year' ? t('返回月份选择') : t('切换年份')"
          @click="toggleMode"
        >
          <template v-if="mode === 'year'">{{ yearPageStart }}–{{ yearPageStart + 11 }}</template>
          <template v-else>{{ uiLocale === 'zh-CN' ? `${draftYear} ${t('年')}` : draftYear }}</template>
        </button>
        <button
          type="button"
          class="sidebar-month-nav"
          :aria-label="mode === 'year' ? t('下一组年份') : t('下一年')"
          @click="stepNext"
        >
          <ChevronRight :size="14" aria-hidden="true" />
        </button>
      </div>
      <div v-if="mode === 'year'" class="sidebar-month-grid" role="grid" :aria-label="t('年份列表')">
        <button
          v-for="year in years"
          :key="year"
          type="button"
          class="sidebar-month-cell"
          :class="{ active: year === draftYear }"
          :aria-pressed="year === draftYear"
          @click="pickYear(year)"
        >
          {{ year }}
        </button>
      </div>
      <div v-else class="sidebar-month-grid" role="grid" :aria-label="t('月份列表')">
        <button
          v-for="item in months"
          :key="item.index"
          type="button"
          class="sidebar-month-cell"
          :class="{ active: draftYear === month.getFullYear() && item.index === month.getMonth() }"
          :aria-pressed="draftYear === month.getFullYear() && item.index === month.getMonth()"
          @click="pickMonth(item.index)"
        >
          {{ item.label }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
@layer components {
.sidebar-month-picker {
  display: flex;
  align-items: center;
  min-width: 0;
}
.sidebar-calendar-month-trigger {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  height: 26px;
  margin-left: -6px;
  padding: 0 6px;
  border-radius: 6px;
  color: inherit;
  font: inherit;
  transition: background-color 120ms ease, color 120ms ease;
}
.sidebar-calendar-month-trigger:hover,
.sidebar-calendar-month-trigger.open {
  background: var(--hover);
  color: var(--text);
}
.sidebar-calendar-month-trigger:focus-visible {
  outline: 2px solid var(--green);
  outline-offset: 2px;
}
.sidebar-calendar-month-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar-calendar-month-chevron {
  flex-shrink: 0;
  color: var(--muted);
  opacity: 0;
  transition: transform 160ms var(--ease-standard, ease), opacity 140ms ease, color 120ms ease;
}
.sidebar-calendar-month-trigger:is(:hover, :focus-visible, .open) .sidebar-calendar-month-chevron {
  opacity: 1;
  color: var(--text);
}
.sidebar-calendar-month-trigger.open .sidebar-calendar-month-chevron {
  transform: rotate(180deg);
}
@media (hover: none) {
  .sidebar-calendar-month-chevron {
    opacity: 1;
  }
}
.sidebar-month-popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 30;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper);
  box-shadow: var(--surface-popover-shadow, 0 4px 12px rgb(0 0 0 / 8%), 0 12px 28px rgb(0 0 0 / 10%));
}
.sidebar-month-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin-bottom: 6px;
}
.sidebar-month-nav {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--text-secondary);
}
.sidebar-month-nav:hover {
  background: var(--hover);
  color: var(--text);
}
.sidebar-month-nav:focus-visible,
.sidebar-month-mode-toggle:focus-visible,
.sidebar-month-cell:focus-visible {
  outline: 2px solid var(--green);
  outline-offset: 1px;
}
.sidebar-month-mode-toggle {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  border-radius: 6px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.sidebar-month-mode-toggle:hover {
  background: var(--hover);
}
.sidebar-month-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
}
.sidebar-month-cell {
  display: grid;
  place-items: center;
  height: 28px;
  border-radius: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  transition: background-color 120ms ease, color 120ms ease;
}
.sidebar-month-cell:hover:not(.active) {
  background: var(--hover);
  color: var(--text);
}
.sidebar-month-cell.active {
  background: var(--green-fill);
  color: var(--on-accent, white);
  font-weight: 600;
}
.sidebar-month-cell.active:hover {
  background: var(--green-fill-hover);
}
@container plan-month-header (max-width: 190px) {
  .sidebar-calendar-year { display: none; }
}
}
</style>
