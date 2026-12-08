<script setup lang="ts">
import { inject } from 'vue';
import { t } from '../../i18n/i18n';
import { workbenchShellKey } from '../../shell/workbench-context';
import { openAssistantPage } from '../context/navigation';

defineOptions({ inheritAttrs: false });
const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <main class="assistant-page-placeholder">
    <button @click="openAssistantPage(shell.store, shell.assistant)">{{ t('打开助手') }}</button>
  </main>
</template>
