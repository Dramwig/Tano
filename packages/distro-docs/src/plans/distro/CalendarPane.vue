<script setup lang="ts">
import { computed, inject } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import { loadingComponent } from '@tano.page/workbench/loading-component';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { usePlanSyncStore } from '../sync/store';
import { usePlanStore } from '../state/store';
import { getPlansPeriodicBridge } from './periodic-bridge';

const CalendarView = loadingComponent(
  () => import('../components/calendar/CalendarView.vue'),
  'document',
);

defineOptions({ inheritAttrs: false });
defineProps<{ pane?: WorkspacePane; isAuxiliaryWindow?: boolean }>();
const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
const planSync = usePlanSyncStore();
const plans = usePlanStore();
const canOpenDailyNote = computed(() => {
  void shell.store.pluginRuntime;
  return Boolean(getPlansPeriodicBridge(plans)?.isAvailable());
});
function openDailyNote(day: Date) {
  void getPlansPeriodicBridge(plans)?.openDailyNote(day);
}
</script>

<template>
  <CalendarView
    :loading="!!pane && shell.calendarScope === 'workspace' && shell.store.workspaceLoading.objects"
    :date="shell.calendarDate"
    :plan-view="shell.planView"
    :mode="shell.calendarMode"
    :records="planSync.visibleRecords(!!pane && shell.navigationContext === 'workspace', shell.calendarScope)"
    :filters-target="pane && !isAuxiliaryWindow ? '#calendar-filters-' + pane.id : undefined"
    :can-open-daily-note="canOpenDailyNote"
    @select-mode="shell.selectCalendarMode"
    @visible-month="shell.calendarDate = $event"
    @visible-year="shell.calendarDate = $event"
    @visible-timeline="shell.calendarDate = $event"
    @visible-range="shell.calendarViewportRange = $event"
    @select-date="shell.showCalendarDay"
    @select-month="shell.showCalendarMonth"
    @select-event="shell.showPlanEvent"
    @open-daily-note="openDailyNote"
    @go-today="
      shell.calendarDate = $event;
      shell.sidebarCalendarDate = $event;
    "
  />
</template>
