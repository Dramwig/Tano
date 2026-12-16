<script setup lang="ts">
import { inject } from 'vue';
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';

const SidebarPlan = loadingComponent(() => import('../components/SidebarPlan.vue'), 'tree');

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
