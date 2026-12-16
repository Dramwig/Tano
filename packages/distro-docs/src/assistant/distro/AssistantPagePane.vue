<script setup lang="ts">
import { inject } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { openAssistantPage } from '../context/navigation';
import { useAssistantStore } from '../store';

defineOptions({ inheritAttrs: false });
const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
const assistant = useAssistantStore();
</script>

<template>
  <main class="assistant-page-placeholder">
    <button @click="openAssistantPage(shell.store, assistant)">{{ t('打开助手') }}</button>
  </main>
</template>
