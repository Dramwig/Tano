<script setup lang="ts">
import { computed, inject } from 'vue';
import type { WorkspacePane } from '@tano/protocol';
import { isTableTab } from '../../data-tables/data-tables';
import { t } from '../../i18n/i18n';
import { workbenchDocumentsKey, workbenchPrefsKey, workbenchShellKey } from '../../shell/workbench-context';
import type { OpenDocument } from '../../stores/workspace-types';
import AssistantLauncher from '../components/AssistantLauncher.vue';
import { ASSISTANT_TAB_ID } from '../context/navigation';

const props = defineProps<{ pane: WorkspacePane; active?: OpenDocument }>();
const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
if (!shell || !prefs || !documents) throw new Error('Workbench context is required');

const label = computed(() => {
  if (props.active) return t('聊聊这篇文档');
  if (isTableTab(props.pane.activeId)) return t('聊聊这张数据表');
  return t('聊聊当前工作区');
});
</script>

<template>
  <AssistantLauncher
    v-if="
      shell.workspace &&
      shell.assistant.available &&
      !shell.assistant.opened &&
      pane.activeId !== ASSISTANT_TAB_ID &&
      !shell.assistant.isFullscreenTab(pane.activeId)
    "
    :scope="shell.paneButterflyScope(pane.id, pane.activeId)"
    :shortcut="prefs.shortcuts.toggleAssistant"
    :context-label="label"
    :busy="shell.assistant.busy || shell.assistant.applying"
    @open="documents.openAssistant(pane.id, pane.activeId, { forcePanel: true })"
  />
</template>
