<script setup lang="ts">
import { inject } from 'vue';
import type { WorkspacePane } from '@tano/protocol';
import { loadingComponent } from '../../shell/loading-component';
import { workbenchShellKey } from '../../shell/workbench-context';
import { usePlanSyncStore } from '../../plan-sync/store';

const CalendarView = loadingComponent(
  () => import('../components/calendar/CalendarView.vue'),
  'document',
);

defineOptions({ inheritAttrs: false });
defineProps<{ pane?: WorkspacePane; isAuxiliaryWindow?: boolean }>();
const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
const planSync = usePlanSyncStore();
</script>

<template>
  <CalendarView
    :loading="!!pane && shell.calendarScope === 'workspace' && shell.store.workspaceLoading.objects"
    :date="shell.calendarDate"
    :plan-view="shell.planView"
    :mode="shell.calendarMode"
    :records="planSync.visibleRecords(!!pane && shell.navigationContext === 'workspace', shell.calendarScope)"
    :filters-target="pane && !isAuxiliaryWindow ? '#calendar-filters-' + pane.id : undefined"
    @select-mode="shell.selectCalendarMode"
    @visible-month="shell.calendarDate = $event"
    @visible-year="shell.calendarDate = $event"
    @visible-timeline="shell.calendarDate = $event"
    @visible-range="shell.calendarViewportRange = $event"
    @select-date="shell.showCalendarDay"
    @select-month="shell.showCalendarMonth"
    @select-event="shell.showPlanEvent"
  />
</template>
