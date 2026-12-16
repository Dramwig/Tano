<script setup lang="ts">
import { computed, inject } from 'vue';
import { layoutPanes } from '@tano.page/workbench/shell/layout/pane-layout';
import { workbenchDocumentsKey, workbenchPrefsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { AssistantPanel } from './async-components';
import { mobile } from '@tano.page/workbench/platform/platform';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import { ASSISTANT_TAB_ID } from '../context/navigation';

defineProps<{ compactPanes: boolean }>();
const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
if (!shell || !prefs || !documents) throw new Error('Workbench context is required');

const windowContext = useWindowContext();
const ownsFullscreen = computed(() => {
  const layout = shell.store.windowLayouts[windowContext.id]?.layout;
  return !!layout && layoutPanes(layout).some(pane => pane.id === shell.assistant.fullscreenPaneId);
});
</script>

<template>
  <AssistantPanel
    v-if="
      shell.assistant.available &&
      shell.assistantPanelMounted &&
      shell.assistant.displayMode !== 'window' &&
      (shell.assistant.displayMode === 'fullscreen' ? ownsFullscreen : windowContext.id === 'main')
    "
    :compact="compactPanes"
    :can-open-window="shell.native && !mobile"
    :toggle-shortcut="prefs.shortcuts.toggleAssistant"
    :voice-shortcut="prefs.shortcuts.voiceInput"
    :fullscreen-target="shell.assistantHosts.get(shell.assistant.fullscreenPaneId ?? '')"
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
