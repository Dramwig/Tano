<script setup lang="ts">
import { inject } from 'vue';
import { workbenchDocumentsKey, workbenchPrefsKey, workbenchShellKey } from '../../shell/workbench-context';
import { AssistantPanel } from '../../shell/workbench-async-components';
import { mobile } from '../../platform/platform';
import { useWindowContext } from '../../windows/context';
import { ASSISTANT_TAB_ID } from '../context/navigation';

defineProps<{ compactPanes: boolean }>();
const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
if (!shell || !prefs || !documents) throw new Error('Workbench context is required');

const windowContext = useWindowContext();
</script>

<template>
  <AssistantPanel
    v-if="
      windowContext.id === 'main' &&
      shell.assistant.available &&
      shell.assistantPanelMounted &&
      shell.assistant.displayMode !== 'window'
    "
    :compact="compactPanes"
    :can-open-window="shell.native && !mobile"
    :toggle-shortcut="prefs.shortcuts.toggleAssistant"
    :voice-shortcut="prefs.shortcuts.voiceInput"
    :fullscreen-target="shell.assistantHost"
    :navigation-visible="shell.store.activeId === ASSISTANT_TAB_ID"
    @show-navigation="shell.sidebar = true"
    @open-reference="shell.openReference"
    @reveal-selection="documents.revealAssistantSelection"
    @open-settings="shell.openSettings('assistant')"
    @closed="shell.assistantPanelMounted = shell.assistant.opened"
  >
    <template #quota>
      <component
        :is="shell.extensions.regions['assistant-quota']"
        v-if="shell.extensions.regions['assistant-quota']"
        :actions="shell.extensionActions"
      />
    </template>
  </AssistantPanel>
</template>
