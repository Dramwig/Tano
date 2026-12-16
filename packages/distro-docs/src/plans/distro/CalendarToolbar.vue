<script setup lang="ts">
import { inject } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import CalendarTopbarControls from '../components/calendar/CalendarTopbarControls.vue';

defineOptions({ inheritAttrs: false });
defineProps<{
  pane: WorkspacePane;
  section: 'leading' | 'trailing';
  isVisible: (id: string) => boolean;
}>();
const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <CalendarTopbarControls
    :section="section"
    :is-visible="isVisible"
    :plan-view="shell.planView"
    :calendar-period="shell.calendarPeriod"
    :calendar-mode="shell.calendarMode"
    :calendar-mode-label="shell.calendarModeLabel"
    :calendar-mode-options="shell.calendarModeOptions"
    :calendar-mode-open="shell.calendarModeOpen"
    @update:calendar-mode-open="shell.calendarModeOpen = $event"
    @select-plan-view="shell.selectPlanView"
    @select-mode="shell.selectCalendarMode"
    @open-archive="shell.openPlanArchive"
  >
    <template v-if="section === 'trailing'" #filters>
      <div :id="'calendar-filters-' + pane.id" class="calendar-filters-host" />
    </template>
  </CalendarTopbarControls>
</template>
