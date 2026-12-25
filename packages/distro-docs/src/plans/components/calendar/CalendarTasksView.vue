<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronRight, Circle, CircleCheck, Flag, Plus } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import type { ObjectRecord } from '@tano.page/protocol';
import {
  eventDueDate,
  groupTaskRecords,
  isEventCompleted,
  isEventOverdue,
  taskStatusBucket,
  type TaskGroupBy,
  type TaskGroupId,
} from '../../calendar';
import { planKey, planSourceLabel, sourcePlanKey } from '../../personal-plans';
import { usePlanSyncStore } from '../../sync/store';
import { readPlanDate, type PlanDateValue } from '../../plan-date';
import type { CalendarInteractions } from '../../composables/use-calendar-interactions';

const props = defineProps<{
  records: readonly ObjectRecord[];
  groupBy: TaskGroupBy;
  showCompleted: boolean;
  query: string;
  today: string;
  canCreate: boolean;
  interactions: CalendarInteractions;
}>();

const emit = defineEmits<{
  'select-event': [id: string];
  'open-quick-create': [planDate: PlanDateValue, checkable: boolean];
  'context-event': [record: ObjectRecord, event: MouseEvent | KeyboardEvent];
}>();

const completedExpanded = ref(false);

const grouped = computed(() =>
  groupTaskRecords(props.records, {
    groupBy: props.groupBy,
    today: props.today,
    query: props.query,
    showCompleted: props.showCompleted,
  }),
);

const showCompletedList = computed(
  () => completedExpanded.value || !grouped.value.groups.length,
);

function groupLabel(id: TaskGroupId): string {
  switch (id) {
    case 'overdue':
      return t('已逾期');
    case 'today':
      return t('今天');
    case 'upcoming':
      return t('即将到来');
    case 'unscheduled':
      return t('未安排');
    case 'in-progress':
      return t('进行中');
    case 'todo':
      return t('待处理');
    case 'blocked':
      return t('已阻塞');
  }
}

function statusPillLabel(record: ObjectRecord): string | null {
  if (props.groupBy !== 'schedule' || isEventCompleted(record)) return null;
  const bucket = taskStatusBucket(record);
  if (bucket === 'in-progress') return t('进行中');
  if (bucket === 'blocked') return t('已阻塞');
  return null;
}

function scheduleLabel(record: ObjectRecord): string | null {
  const { date, time, end } = readPlanDate(record.object.properties);
  if (!date) return null;
  const start = `${date}${time ? ` ${time}` : ''}`;
  return end ? `${start} – ${end.replace('T', ' ')}` : start;
}

let planSync: ReturnType<typeof usePlanSyncStore> | undefined;
try {
  planSync = usePlanSyncStore();
} catch {
  planSync = undefined;
}
function taskSourceLabel(record: ObjectRecord) {
  return planSync?.connectionOfRecord(record)
    ? planSync.sourceLabelOfRecord(record)
    : planSourceLabel(record);
}
function rowClasses(record: ObjectRecord) {
  return props.interactions.itemClasses(record, 'all-day');
}

function quickCreateForGroup(id: TaskGroupId) {
  const planDate: PlanDateValue =
    id === 'today'
      ? { date: props.today, time: '', end: '' }
      : { date: '', time: '', end: '' };
  emit('open-quick-create', planDate, true);
}
</script>

<template>
  <div class="calendar-tasks-view">
    <div class="calendar-tasks-header">
      <div class="calendar-tasks-heading">
        <h2>{{ t('任务') }}</h2>
        <span class="calendar-tasks-count">{{ grouped.unfinishedCount }}</span>
      </div>
      <button
        v-if="canCreate"
        type="button"
        class="calendar-tasks-create"
        @click="emit('open-quick-create', { date: '', time: '', end: '' }, true)"
      >
        <Plus :size="14" aria-hidden="true" />
        <span>{{ t('新建任务') }}</span>
      </button>
    </div>

    <div v-if="!grouped.groups.length && !grouped.completed.length" class="calendar-tasks-empty">
      <p>{{ query.trim() ? t('没有匹配的任务') : t('暂无任务') }}</p>
      <button
        v-if="canCreate && !query.trim()"
        type="button"
        class="calendar-tasks-create"
        @click="emit('open-quick-create', { date: '', time: '', end: '' }, true)"
      >
        <Plus :size="14" aria-hidden="true" />
        <span>{{ t('新建任务') }}</span>
      </button>
    </div>

    <template v-else>
      <section
        v-for="group in grouped.groups"
        :key="group.id"
        class="calendar-tasks-section"
        :class="{ 'is-overdue-section': group.id === 'overdue' }"
        :data-task-group="group.id"
      >
        <header class="calendar-tasks-section-header">
          <div class="calendar-tasks-section-title">
            <h3>{{ groupLabel(group.id) }}</h3>
            <span>{{ group.records.length }}</span>
          </div>
          <button
            v-if="canCreate && (group.id === 'today' || group.id === 'unscheduled')"
            type="button"
            class="icon-button calendar-tasks-section-add"
            :aria-label="t('新建任务')"
            :data-tooltip="t('新建任务')"
            @click="quickCreateForGroup(group.id)"
          >
            <Plus :size="14" />
          </button>
        </header>
        <ul class="calendar-tasks-list">
          <li
            v-for="record in group.records"
            :key="planKey(record)"
            class="calendar-tasks-row"
            :class="rowClasses(record)"
            :style="interactions.itemToneStyle(record)"
            @contextmenu.stop.prevent="emit('context-event', record, $event)"
          >
            <button
              type="button"
              class="calendar-inline-check"
              :aria-label="`${isEventCompleted(record) ? t('标记未完成') : t('完成')}：${record.object.name}`"
              :disabled="!interactions.canToggleComplete(record)"
              @click.stop="interactions.toggleComplete(record)"
            >
              <CircleCheck v-if="isEventCompleted(record)" :size="15" aria-hidden="true" />
              <Circle v-else :size="15" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="calendar-tasks-item"
              @click="emit('select-event', sourcePlanKey(record))"
            >
              <span class="calendar-tasks-main">
                <span class="calendar-tasks-title">{{ record.object.name }}</span>
                <span v-if="statusPillLabel(record)" class="calendar-tasks-status">{{ statusPillLabel(record) }}</span>
              </span>
              <span class="calendar-tasks-meta">
                <span v-if="scheduleLabel(record)" class="calendar-tasks-date">{{ scheduleLabel(record) }}</span>
                <span
                  v-if="eventDueDate(record)"
                  class="calendar-tasks-due"
                  :class="{ 'is-overdue': isEventOverdue(record, today) }"
                >
                  <Flag :size="11" class="calendar-due-flag" aria-hidden="true" />
                  {{ eventDueDate(record) }}
                  <template v-if="isEventOverdue(record, today)"> · {{ t('逾期') }}</template>
                </span>
                <small>{{ taskSourceLabel(record) }}</small>
              </span>
            </button>
          </li>
        </ul>
      </section>

      <section
        v-if="grouped.completed.length"
        class="calendar-tasks-section calendar-tasks-completed"
        data-task-group="completed"
      >
        <button
          type="button"
          class="calendar-tasks-completed-toggle"
          :aria-expanded="showCompletedList"
          @click="completedExpanded = !completedExpanded"
        >
          <ChevronRight :size="14" :class="{ open: showCompletedList }" aria-hidden="true" />
          <span>{{ t('已完成') }}</span>
          <small>{{ grouped.completed.length }}</small>
        </button>
        <ul v-if="showCompletedList" class="calendar-tasks-list">
          <li
            v-for="record in grouped.completed"
            :key="planKey(record)"
            class="calendar-tasks-row"
            :class="rowClasses(record)"
            :style="interactions.itemToneStyle(record)"
            @contextmenu.stop.prevent="emit('context-event', record, $event)"
          >
            <button
              type="button"
              class="calendar-inline-check"
              :aria-label="`${t('标记未完成')}：${record.object.name}`"
              :disabled="!interactions.canToggleComplete(record)"
              @click.stop="interactions.toggleComplete(record)"
            >
              <CircleCheck :size="15" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="calendar-tasks-item"
              @click="emit('select-event', sourcePlanKey(record))"
            >
              <span class="calendar-tasks-main">
                <span class="calendar-tasks-title">{{ record.object.name }}</span>
              </span>
              <span class="calendar-tasks-meta">
                <span v-if="scheduleLabel(record)" class="calendar-tasks-date">{{ scheduleLabel(record) }}</span>
                <small>{{ taskSourceLabel(record) }}</small>
              </span>
            </button>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.calendar-tasks-view {
  max-width: 900px;
  margin: 0 auto;
  padding: 20px 32px 48px;
}
.calendar-tasks-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
.calendar-tasks-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.calendar-tasks-heading h2 {
  margin: 0;
  color: var(--text);
  font-size: 16px;
  font-weight: 600;
}
.calendar-tasks-count {
  color: var(--muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.calendar-tasks-create {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: var(--text-secondary);
  font-size: 12px;
  white-space: nowrap;
  transition: background-color var(--motion-quick) var(--ease-standard), border-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard);
}
.calendar-tasks-create:hover {
  border-color: var(--control-border);
  background: var(--hover);
  color: var(--text);
}
.calendar-tasks-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 60px 0;
  color: var(--muted);
  text-align: center;
}
.calendar-tasks-empty p {
  margin: 0;
  font-size: 13px;
}
.calendar-tasks-section {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}
.calendar-tasks-section:first-of-type {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}
.calendar-tasks-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 28px;
  margin-bottom: 4px;
}
.calendar-tasks-section-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.calendar-tasks-section-title h3 {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
}
.calendar-tasks-section.is-overdue-section .calendar-tasks-section-title h3 {
  color: var(--cal-overdue);
}
.calendar-tasks-section-title span {
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.calendar-tasks-section-add {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  opacity: 0.7;
}
.calendar-tasks-section-add:hover {
  opacity: 1;
}
.calendar-tasks-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.calendar-tasks-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px;
  border-radius: 7px;
  transition: background-color var(--motion-quick) var(--ease-standard);
}
.calendar-tasks-row:hover,
.calendar-tasks-row:focus-within {
  background: var(--hover);
}
.calendar-tasks-row .calendar-inline-check {
  width: 18px;
  height: 18px;
}
.calendar-tasks-item {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 0;
  color: var(--text);
  text-align: left;
}
.calendar-tasks-item:hover {
  color: var(--text);
}
.calendar-tasks-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.calendar-tasks-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.calendar-tasks-status {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--tone) 10%, var(--paper));
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 16px;
}
.calendar-tasks-meta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.calendar-tasks-date {
  white-space: nowrap;
}
.calendar-tasks-due {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--cal-due);
  white-space: nowrap;
}
.calendar-tasks-due.is-overdue {
  color: var(--cal-overdue);
}
.calendar-tasks-meta small {
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}
.calendar-tasks-completed-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  margin-left: -6px;
  border-radius: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
}
.calendar-tasks-completed-toggle:hover {
  background: var(--hover);
  color: var(--text);
}
.calendar-tasks-completed-toggle svg {
  transition: rotate var(--motion-quick) var(--ease-standard);
}
.calendar-tasks-completed-toggle svg.open {
  rotate: 90deg;
}
.calendar-tasks-completed-toggle small {
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
@media (max-width: 700px) {
  .calendar-tasks-view {
    padding: 18px;
  }
  .calendar-tasks-item {
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
  }
}
</style>
