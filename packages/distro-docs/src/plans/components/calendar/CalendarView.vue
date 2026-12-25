<script setup lang="ts">
import './calendar-shared.css';
import { computed, onMounted, onUnmounted, ref, shallowRef, useId, watch } from 'vue';
import { X } from 'lucide-vue-next';
import LoadingSkeleton from '@tano.page/workbench/components/LoadingSkeleton.vue';
import { t, uiLocale } from '@tano.page/workbench/i18n';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import type { ObjectRecord } from '@tano.page/protocol';
import { usePlanStore, type PlanScope } from '../../state/store';
import {
  calendarDayEntries,
  localDayKey,
  type CalendarDateRange,
  type CalendarFilter,
  type CalendarViewMode,
  type PlanViewKind,
  type TaskGroupBy,
} from '../../calendar';
import { buildCalendarDayIndex, EMPTY_ENTRIES } from '../../plan-index';
import { writePlanDate, type PlanDateValue } from '../../plan-date';
import { planDateFromSlot } from '../../calendar-interaction';
import { useCalendarScroll } from '../../composables/use-calendar-scroll';
import { useCalendarViewport } from '../../composables/use-calendar-viewport';
import { useCalendarInteractions } from '../../composables/use-calendar-interactions';
import {
  captureCalendarZoom,
  discardCalendarZoom,
  playCalendarZoom,
  type CalendarZoomSnapshot,
} from '../../calendar-zoom-motion';
import CalendarDayPopover from './CalendarDayPopover.vue';
import CalendarFilterBar from './CalendarFilterBar.vue';
import CalendarQuickCreateDialog, { type QuickCreateDraft } from './CalendarQuickCreateDialog.vue';
import CalendarElasticScrollbar from './CalendarElasticScrollbar.vue';
import CalendarTimelineView from './CalendarTimelineView.vue';
import CalendarMonthView from './CalendarMonthView.vue';
import CalendarYearView from './CalendarYearView.vue';
import CalendarAgendaView from './CalendarAgendaView.vue';
import CalendarTasksView from './CalendarTasksView.vue';
import PlanEventContextMenu from '../PlanEventContextMenu.vue';
import PlanDateContextMenu from './PlanDateContextMenu.vue';
import { planKey, sourcePlanKey } from '../../personal-plans';

const props = withDefaults(
  defineProps<{
    date: Date;
    mode: CalendarViewMode;
    planView?: PlanViewKind;
    records?: ObjectRecord[];
    loading?: boolean;
    /** Pane topbar host; when set, the filter bar joins the navigation controls on one row. */
    filtersTarget?: string;
    /** Optional entry shown only when the `periodic-notes` module provides `periodic.resolve`. */
    canOpenDailyNote?: boolean;
  }>(),
  { planView: 'calendar', canOpenDailyNote: false },
);
const emit = defineEmits<{
  'select-mode': [mode: CalendarViewMode];
  'select-date': [date: Date];
  'select-month': [date: Date];
  'select-event': [id: string];
  'open-daily-note': [date: Date];
  'go-today': [date: Date];
  'visible-month': [date: Date];
  'visible-year': [date: Date];
  'visible-timeline': [date: Date];
  'visible-range': [range: CalendarDateRange | undefined];
}>();

const { window } = useWindowContext();
const plans = usePlanStore();
const scroll = ref<HTMLElement>();
const stage = ref<HTMLElement>();
const shell = ref<HTMLElement>();
// The topbar only has room for filters beside the period controls on wide panes;
// narrower panes keep them as their own row so neither group gets squeezed.
const TOPBAR_FILTERS_MIN_WIDTH = 640;
const shellWidth = ref(Number.POSITIVE_INFINITY);
const filtersInTopbar = computed(() => Boolean(props.filtersTarget) && shellWidth.value >= TOPBAR_FILTERS_MIN_WIDTH);
let shellResize: ResizeObserver | undefined;
// Scale changes morph each visible day with Motion (calendar-zoom-motion.ts). `zooming`
// suppresses the views' generic CSS fade-in once one has run.
const zooming = ref(false);
let zoomSnapshot: CalendarZoomSnapshot | undefined;
const filter = ref<CalendarFilter>({ kind: 'all', showCompleted: true, query: '' });
const taskGroupBy = ref<TaskGroupBy>('schedule');
const isTasksView = computed(() => props.planView === 'tasks');
watch(isTasksView, (tasks) => {
  dayPopover.value = undefined;
  if (tasks && scroll.value) {
    scroll.value.scrollTop = 0;
    scroll.value.scrollLeft = 0;
  }
});
const nowMinutes = ref(currentMinutes());
let nowTimer: ReturnType<typeof setInterval> | undefined;

function currentMinutes() {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

const dayPopover = shallowRef<{ date: Date; anchor: HTMLElement; scrollTop: number; scrollLeft: number }>();
const dayPopoverId = useId();
const dayPopoverKey = computed(() => dayPopover.value && localDayKey(dayPopover.value.date));

const eventContextMenuId = `calendar-event-menu-${useId()}`;
const dateContextMenuId = `calendar-date-menu-${useId()}`;
const eventContext = ref<{ key: string; record: ObjectRecord; x: number; y: number }>();
const dateContext = ref<{ date: Date; startMinutes?: number; x: number; y: number }>();
let eventContextTrigger: HTMLElement | null = null;
let dateContextTrigger: HTMLElement | null = null;

const {
  timeline,
  timelineDays,
  timelineDayWidth,
  scrollingWeeks,
  scrollingYears,
  onCalendarScroll,
  onCalendarWheel,
  slideTimelineWindow,
  slideMonthWindow,
  slideYearWindow,
  setCustomScrollbarDragging,
} = useCalendarScroll({
  date: () => props.date,
  mode: () => props.mode,
  loading: () => Boolean(props.loading) || isTasksView.value,
  scroll,
  window,
  onVisibleMonth: (value) => emit('visible-month', value),
  onVisibleYear: (value) => emit('visible-year', value),
  onVisibleTimeline: (value) => emit('visible-timeline', value),
  onVisibleRange: (value) => emit('visible-range', value),
  onSelectMode: (value) => emit('select-mode', value),
  // Hosts treat every visible-* date as the calendar's current date.
  onFocusDate: (value) => emit('visible-timeline', value),
  onBeforeViewChange: () => { dayPopover.value = undefined; },
  onBeforeModeChange: () => {
    // A change that never reached its new scale leaves nothing to fade.
    discardCalendarZoom(zoomSnapshot);
    zoomSnapshot = props.loading ? undefined : captureCalendarZoom(scroll.value, stage.value);
    if (zoomSnapshot) zooming.value = true;
  },
  onModePositioned: () => {
    viewport.syncNow();
    const snapshot = zoomSnapshot;
    if (!snapshot) return;
    zoomSnapshot = undefined;
    void playCalendarZoom(snapshot, scroll.value);
  },
  onScrolled: () => {
    viewport.scheduleSync();
    if (
      dayPopover.value &&
      scroll.value &&
      (dayPopover.value.scrollTop !== scroll.value.scrollTop ||
        dayPopover.value.scrollLeft !== scroll.value.scrollLeft)
    ) {
      dayPopover.value = undefined;
    }
  },
});

const sourceRecords = computed(() => props.records ?? plans.records);

const canCreateWorkspace = computed(() => Boolean(plans.workspaceWritable));
const canCreatePersonal = computed(() => Boolean(plans.personalWritable));
const canCreate = computed(
  () => typeof plans.create === 'function' && (canCreateWorkspace.value || canCreatePersonal.value),
);

const today = computed(() => localDayKey(new Date()));
const weekdays = computed(() =>
  uiLocale.value === 'zh-CN'
    ? ['一', '二', '三', '四', '五', '六', '日']
    : Array.from({ length: 7 }, (_, index) =>
        new Intl.DateTimeFormat(uiLocale.value, { weekday: 'short' }).format(new Date(2024, 0, 1 + index)),
      ),
);
const viewLabel = computed(
  () =>
    ({
      day: t('日视图'),
      'four-days': t('4 天视图'),
      week: t('周视图'),
      month: t('月视图'),
      year: t('年视图'),
      agenda: t('日程视图'),
    })[props.mode],
);

// --- Quick-Create State ---
const createDraft = ref<QuickCreateDraft>();
/** Set when the draft came from a timeline range: the form then opens beside that range. */
const createAnchored = ref(false);
function createAnchorRect() {
  const range = shell.value?.querySelector<HTMLElement>('.calendar-slot-preview.is-pending, .calendar-pending-event');
  if (!range) return undefined;
  // Where the range is going, not where its glide currently is: its inline box is the target,
  // laid out against the timeline grid.
  const grid = range.offsetParent as HTMLElement | null;
  const left = Number.parseFloat(range.style.left);
  const top = Number.parseFloat(range.style.top);
  const width = Number.parseFloat(range.style.width);
  const height = Number.parseFloat(range.style.height);
  if (!grid || ![left, top, width, height].every(Number.isFinite)) return range.getBoundingClientRect();
  const origin = grid.getBoundingClientRect();
  return new DOMRect(origin.left + grid.clientLeft + left, origin.top + grid.clientTop + top, width, height);
}
const createSaving = ref(false);
const createError = ref('');

function openQuickCreate(planDate: PlanDateValue, checkable = false, anchored = false) {
  if (!canCreate.value || createSaving.value) return;
  createAnchored.value = anchored;
  const preferred: PlanScope = plans.defaultScope === 'personal' ? 'personal' : 'workspace';
  const scope: PlanScope =
    preferred === 'personal'
      ? (canCreatePersonal.value ? 'personal' : 'workspace')
      : (canCreateWorkspace.value ? 'workspace' : 'personal');
  createError.value = '';
  createDraft.value = { name: '', checkable, planDate, scope };
}

function closeQuickCreate() {
  if (createSaving.value) return;
  createDraft.value = undefined;
  createError.value = '';
  createAnchored.value = false;
  interactions.dismissPendingSlot();
}

async function submitQuickCreate() {
  const draft = createDraft.value;
  if (!draft || createSaving.value || !draft.name.trim() || typeof plans.create !== 'function') return;
  createSaving.value = true;
  createError.value = '';
  try {
    const properties = writePlanDate(
      {
        checkable: draft.checkable,
        completed: false,
        ...(draft.targetConnectionId ? { syncTargetConnection: draft.targetConnectionId } : {}),
      },
      draft.planDate,
    );
    await plans.create(
      {
        type: 'event',
        name: draft.name.trim(),
        description: '',
        archived: false,
        properties,
      },
      draft.scope,
      plans.workspaceId,
    );
    createDraft.value = undefined;
    createAnchored.value = false;
    interactions.dismissPendingSlot();
  } catch (reason) {
    createError.value = String(reason);
  } finally {
    createSaving.value = false;
  }
}

const interactions = useCalendarInteractions({
  plans,
  records: () => props.records,
  today,
  canCreate,
  window,
  openQuickCreate,
});

// Esc on the calendar drops the range, and with it the popover that belongs to it;
// stretching the range's handle while the popover is open updates the draft's time.
watch(
  () => interactions.pendingSlot.value,
  (slot) => {
    if (!createAnchored.value || !createDraft.value) return;
    if (!slot) closeQuickCreate();
    else if (slot.confirmed) createDraft.value.planDate = planDateFromSlot(slot.day, slot.startMinutes, slot.endMinutes);
  },
);

const viewport = useCalendarViewport({
  date: () => props.date,
  mode: () => props.mode,
  timeline,
  timelineDays,
  timelineDayWidth,
  scrollingWeeks,
  scrollingYears,
  scroll,
  window,
  isInteracting: () => Boolean(interactions.draggingKey.value || interactions.resizing.value),
});

const effectiveRecords = computed(() => interactions.applyOptimistic(sourceRecords.value));

const eventContextRecord = computed(() => {
  const current = eventContext.value;
  if (!current) return undefined;
  return (
    effectiveRecords.value.find((record) => planKey(record) === current.key) ??
    current.record
  );
});

function closeEventContextMenu(restoreFocus = false) {
  eventContext.value = undefined;
  if (restoreFocus && eventContextTrigger?.isConnected) {
    eventContextTrigger.focus({ preventScroll: true });
  }
}

function closeDateContextMenu(restoreFocus = false) {
  dateContext.value = undefined;
  if (restoreFocus && dateContextTrigger?.isConnected) {
    dateContextTrigger.focus({ preventScroll: true });
  }
}

function openEventContextMenu(record: ObjectRecord, event: MouseEvent | KeyboardEvent) {
  dateContext.value = undefined;
  dayPopover.value = undefined;
  const target = event.currentTarget as HTMLElement | null;
  eventContextTrigger = target?.querySelector<HTMLElement>('button') ?? target ?? null;
  const rect = target?.getBoundingClientRect();
  eventContext.value = {
    key: planKey(record),
    record,
    x: event instanceof MouseEvent ? event.clientX : (rect?.left ?? 8) + 16,
    y: event instanceof MouseEvent ? event.clientY : (rect?.bottom ?? 8),
  };
}

function openDateContextMenu(day: Date, event: MouseEvent | KeyboardEvent, startMinutes?: number) {
  eventContext.value = undefined;
  dayPopover.value = undefined;
  const target = event.currentTarget as HTMLElement | null;
  dateContextTrigger = target ?? null;
  const rect = target?.getBoundingClientRect();
  dateContext.value = {
    date: day,
    startMinutes,
    x: event instanceof MouseEvent ? event.clientX : (rect?.left ?? 8) + 16,
    y: event instanceof MouseEvent ? event.clientY : (rect?.bottom ?? 8),
  };
}

async function eventContextAction(action: 'details' | 'complete' | 'archive') {
  const record = eventContextRecord.value;
  closeEventContextMenu();
  if (!record) return;
  if (action === 'details') {
    emit('select-event', sourcePlanKey(record));
    return;
  }
  if (action === 'complete') {
    await interactions.toggleComplete(record);
    return;
  }
  await interactions.archiveRecord(record);
}

function dateContextAction(action: 'new-event' | 'new-task' | 'open-daily-note' | 'today') {
  const current = dateContext.value;
  closeDateContextMenu();
  if (!current) return;
  if (action === 'today') {
    emit('go-today', new Date());
    return;
  }
  if (action === 'open-daily-note') {
    emit('open-daily-note', current.date);
    return;
  }
  if (action === 'new-task') {
    openQuickCreate({ date: localDayKey(current.date), time: '', end: '' }, true, false);
    return;
  }
  const planDate =
    current.startMinutes !== undefined
      ? planDateFromSlot(current.date, current.startMinutes, Math.min(24 * 60, current.startMinutes + 60))
      : { date: localDayKey(current.date), time: '', end: '' };
  openQuickCreate(planDate, false, false);
}

watch(
  () => [props.mode, props.planView],
  () => {
    closeEventContextMenu();
    closeDateContextMenu();
  },
);

const dayIndex = computed(() =>
  buildCalendarDayIndex(
    effectiveRecords.value,
    viewport.dataWindow.value[0],
    viewport.dataWindow.value[1],
    filter.value,
  ),
);

const dayPopoverEntries = (day: Date) => {
  const key = localDayKey(day);
  const idx = dayIndex.value;
  if (key >= idx.windowStartKey && key <= idx.windowEndKey) {
    return [...(idx.entriesByDay.get(key) ?? EMPTY_ENTRIES)];
  }
  return calendarDayEntries(
    buildCalendarDayIndex(effectiveRecords.value, day, day, filter.value).inWindowRecords,
    day,
  );
};
function openDayPopover(day: Date, event: MouseEvent) {
  dayPopover.value =
    dayPopoverKey.value === localDayKey(day)
      ? undefined
      : {
          date: day,
          anchor: event.currentTarget as HTMLElement,
          scrollTop: scroll.value?.scrollTop ?? 0,
          scrollLeft: scroll.value?.scrollLeft ?? 0,
        };
}

onMounted(() => {
  if (shell.value && typeof ResizeObserver !== 'undefined') {
    shellWidth.value = shell.value.clientWidth;
    shellResize = new ResizeObserver(([entry]) => { shellWidth.value = entry.contentRect.width; });
    shellResize.observe(shell.value);
  }
  nowTimer = setInterval(() => { nowMinutes.value = currentMinutes(); }, 60_000);
});
onUnmounted(() => {
  emit('visible-range', undefined);
  shellResize?.disconnect();
  if (nowTimer) clearInterval(nowTimer);
});
</script>

<template>
  <div ref="shell" class="calendar-shell" :class="{ 'is-zooming': zooming }">
    <Teleport :to="filtersTarget ?? 'body'" :disabled="!filtersInTopbar" defer>
      <CalendarFilterBar
        v-model="filter"
        v-model:group-by="taskGroupBy"
        :inline="filtersInTopbar"
        :plan-view="planView"
      />
    </Teleport>
    <p v-if="interactions.interactionError.value" class="calendar-error-banner" role="alert">
      <span>{{ interactions.interactionError.value }}</span>
      <button type="button" :aria-label="t('关闭')" @click="interactions.interactionError.value = ''"><X :size="14" /></button>
    </p>
    <div ref="stage" class="calendar-stage">
    <main
      ref="scroll"
      class="calendar-view"
      :data-scrollbar="isTasksView ? undefined : timeline ? 'y' : mode === 'month' || mode === 'year' ? 'x' : undefined"
      :class="{
        'calendar-view-timeline': !isTasksView && timeline,
        'calendar-view-month': !isTasksView && mode === 'month',
        'calendar-view-year': !isTasksView && mode === 'year',
        'pans-on-drag': !isTasksView && (mode === 'month' || mode === 'year') && interactions.panReady.value,
        'is-panning': !isTasksView && (mode === 'month' || mode === 'year') && interactions.panning.value,
      }"
      :aria-label="isTasksView ? t('任务视图') : t('日历{0}', [viewLabel])"
      @pointerdown="!isTasksView && (mode === 'month' || mode === 'year') && interactions.startViewPan($event)"
      @scroll.passive="!isTasksView && onCalendarScroll()"
      @wheel="!isTasksView && onCalendarWheel($event)"
    >
      <LoadingSkeleton v-if="loading" variant="document" :rows="6" />
      <div v-show="!loading" class="component-loading-content">
        <CalendarTasksView
          v-if="isTasksView"
          :records="effectiveRecords"
          :group-by="taskGroupBy"
          :show-completed="filter.showCompleted"
          :query="filter.query"
          :today="today"
          :can-create="canCreate"
          :interactions="interactions"
          @select-event="emit('select-event', $event)"
          @open-quick-create="(planDate, checkable) => openQuickCreate(planDate, checkable)"
          @context-event="openEventContextMenu"
        />
        <CalendarTimelineView
          v-else-if="timeline"
          :date="date"
          :mode="mode"
          :timeline-days="timelineDays"
          :timeline-day-width="timelineDayWidth"
          :day-index="dayIndex"
          :render-range="viewport.timelineRenderRange.value"
          :hour-range="viewport.timelineHourRange.value"
          :today="today"
          :now-minutes="nowMinutes"
          :weekdays="weekdays"
          :can-create="canCreate"
          :can-open-daily-note="canOpenDailyNote"
          :interactions="interactions"
          :pending-title="createDraft?.name"
          @select-event="emit('select-event', $event)"
          @open-daily-note="emit('open-daily-note', $event)"
          @context-event="openEventContextMenu"
          @context-day="openDateContextMenu"
        />
        <CalendarMonthView
          v-else-if="mode === 'month'"
          :scrolling-weeks="scrollingWeeks"
          :day-index="dayIndex"
          :render-range="viewport.monthRenderRange.value"
          :today="today"
          :weekdays="weekdays"
          :can-create="canCreate"
          :can-open-daily-note="canOpenDailyNote"
          :day-popover-key="dayPopoverKey"
          :day-popover-id="dayPopoverId"
          :interactions="interactions"
          @select-date="emit('select-date', $event)"
          @select-event="emit('select-event', $event)"
          @open-day-popover="openDayPopover"
          @open-quick-create="openQuickCreate"
          @open-daily-note="emit('open-daily-note', $event)"
          @context-event="openEventContextMenu"
          @context-day="openDateContextMenu"
        />
        <CalendarYearView
          v-else-if="mode === 'year'"
          :scrolling-years="scrollingYears"
          :day-index="dayIndex"
          :render-range="viewport.yearRenderRange.value"
          :today="today"
          :weekdays="weekdays"
          :day-popover-key="dayPopoverKey"
          :day-popover-id="dayPopoverId"
          @select-month="emit('select-month', $event)"
          @open-day-popover="openDayPopover"
          @context-day="openDateContextMenu"
        />
        <CalendarAgendaView
          v-else
          :date="date"
          :day-index="dayIndex"
          :scroll-top="viewport.agendaScrollTop.value"
          :viewport-height="viewport.agendaViewportHeight.value"
          :today="today"
          :weekdays="weekdays"
          :can-open-daily-note="canOpenDailyNote"
          :interactions="interactions"
          @select-event="emit('select-event', $event)"
          @open-daily-note="emit('open-daily-note', $event)"
          @context-event="openEventContextMenu"
          @context-day="openDateContextMenu"
        />
      </div>
    </main>
    <CalendarElasticScrollbar
      v-if="!isTasksView && timeline && !loading"
      :container="scroll"
      orientation="horizontal"
      :sync-key="`${timelineDays.length}:${timelineDayWidth}`"
      :min-px-per-sec="timelineDayWidth * 1.5"
      :max-px-per-sec="timelineDayWidth * 28"
      :slide-window="slideTimelineWindow"
      :set-dragging="setCustomScrollbarDragging"
    />
    <CalendarElasticScrollbar
      v-else-if="!isTasksView && (mode === 'month' || mode === 'year') && !loading"
      :container="scroll"
      orientation="vertical"
      :sync-key="mode === 'month' ? scrollingWeeks.length : scrollingYears.length"
      :min-px-per-sec="mode === 'month' ? 150 : 220"
      :max-px-per-sec="mode === 'month' ? 2600 : 2800"
      :slide-window="mode === 'month' ? slideMonthWindow : slideYearWindow"
      :set-dragging="setCustomScrollbarDragging"
    />
    </div>
  </div>
  <CalendarQuickCreateDialog
    :draft="createDraft"
    :saving="createSaving"
    :error="createError"
    :default-date="localDayKey(date)"
    :can-create-workspace="canCreateWorkspace"
    :can-create-personal="canCreatePersonal"
    :anchor="createAnchored ? createAnchorRect : undefined"
    @close="closeQuickCreate"
    @submit="submitQuickCreate"
  />
  <CalendarDayPopover
    v-if="!isTasksView && (mode === 'year' || mode === 'month') && dayPopover"
    :id="dayPopoverId"
    :date="dayPopover.date"
    :anchor="dayPopover.anchor"
    :records="dayPopoverEntries(dayPopover.date).map(entry => entry.record)"
    :entries="dayPopoverEntries(dayPopover.date)"
    :can-edit="interactions.canEditRecord"
    :can-open-daily-note="canOpenDailyNote"
    :pending="interactions.pending.value"
    @close="dayPopover = undefined"
    @select-event="emit('select-event', $event)"
    @toggle-complete="interactions.toggleComplete"
    @open-daily-note="emit('open-daily-note', $event)"
    @context-event="openEventContextMenu"
  />
  <PlanEventContextMenu
    v-if="eventContext && eventContextRecord"
    :id="eventContextMenuId"
    :record="eventContextRecord"
    :position="eventContext"
    :disabled="!interactions.canEditRecord(eventContextRecord) || interactions.pending.value.includes(eventContext.key)"
    @action="eventContextAction"
    @close="closeEventContextMenu"
  />
  <PlanDateContextMenu
    v-if="dateContext"
    :id="dateContextMenuId"
    :date="dateContext.date"
    :position="dateContext"
    :can-create="canCreate && !createSaving"
    :can-open-daily-note="canOpenDailyNote"
    @action="dateContextAction"
    @close="closeDateContextMenu"
  />
</template>

<style scoped>
.calendar-error-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0;
  padding: 6px 14px;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--danger, #c24141) 10%, var(--paper));
  color: var(--danger, #c24141);
  font-size: 12px;
  animation: tano-rise-in var(--motion-spring) var(--ease-spring-smooth);
}
.calendar-error-banner button {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  color: inherit;
}
.calendar-error-banner button:hover { background: color-mix(in srgb, var(--danger, #c24141) 14%, transparent); color: inherit; }
</style>
