<script setup lang="ts">
import { inject } from 'vue';
import { CalendarDays } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';

const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <button
    type="button"
    class="sidebar-navigation-button"
    :aria-label="t('计划')"
    :data-tooltip="t('计划')"
    aria-controls="sidebar-plan-panel"
    :aria-pressed="shell.navigationModule === 'plan'"
    @click="shell.selectModule('plan')"
  >
    <CalendarDays :size="18" :stroke-width="1.6" aria-hidden="true" />
    <span :aria-hidden="shell.navigationModule !== 'plan'"><span>{{ t('计划') }}</span></span>
  </button>
</template>
