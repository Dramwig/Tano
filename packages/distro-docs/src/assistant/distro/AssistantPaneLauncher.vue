<script setup lang="ts">
import { computed, inject } from 'vue';
import { isTableTab } from '../../data-tables/data-tables';
import { t } from '@tano.page/workbench/i18n/i18n';
import { workbenchDocumentsKey, workbenchPrefsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import AssistantLauncher from '../components/AssistantLauncher.vue';
import { ASSISTANT_TAB_ID } from '../context/navigation';

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
if (!shell || !prefs || !documents) throw new Error('Workbench context is required');

const activePaneId = computed(() => shell.store.activePaneId);
const activeId = computed(() => shell.store.activeId);
const label = computed(() => {
  if (shell.store.active) return t('聊聊这篇文档');
  if (isTableTab(activeId.value)) return t('聊聊这张数据表');
  return t('聊聊当前工作区');
});
</script>

<template>
  <AssistantLauncher
    v-if="
      shell.workspace &&
      !shell.switchingWorkspace &&
      shell.assistant.available &&
      !shell.assistant.opened &&
      activeId !== ASSISTANT_TAB_ID
    "
    :scope="shell.paneButterflyScope(activePaneId, activeId)"
    :shortcut="prefs.shortcuts.toggleAssistant"
    :context-label="label"
    :busy="shell.assistant.anyBusy || shell.assistant.anyApplying"
    @open="documents.openAssistant(activePaneId, activeId, { forcePanel: true })"
  />
</template>
