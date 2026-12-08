<script setup lang="ts">
import { inject } from 'vue';
import { workbenchShellKey } from '../../shell/workbench-context';
import { SidebarPlan } from '../../shell/workbench-async-components';

const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <SidebarPlan
    :active="shell.sidebar && (shell.sidebarView === 'plan' || shell.sidebarView === 'events')"
    :workspace-only="shell.navigationContext === 'workspace'"
    id="sidebar-plan-panel"
    :date="shell.sidebarCalendarDate"
    :viewport-range="shell.calendarViewportRange"
    @select-date="shell.openCalendar"
    @select-event="shell.showPlanEvent"
  />
</template>
