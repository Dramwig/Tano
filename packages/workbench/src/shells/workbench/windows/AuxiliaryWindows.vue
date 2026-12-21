<script setup lang="ts">
import { computed, inject, watch } from 'vue';
import { t } from '../../../i18n/i18n';
import { mobile, nativeOs } from '../../../platform/platform';
import { getNativeWindowByLabel } from '../../../platform/native-bridge';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';
import { workbenchDocumentsKey, workbenchPrefsKey, workbenchShellKey } from '../../../shell/workbench-context';
import { layoutPanes } from '../layout/pane-layout';
import AppTooltip from '../components/AppTooltip.vue';
import WorkbenchSettings from '../../../settings/components/WorkbenchSettings.vue';
import DesktopWindow from '../components/DesktopWindow.vue';
import WorkbenchPanes from '../components/WorkbenchPanes.vue';
import WindowScope from './WindowScope.vue';

const contributions = useWorkbenchContributions();
const workbench = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
if (!workbench || !prefs || !documents) throw new Error('Workbench context is required');
const entries = computed(() => [...workbench.auxiliaryWindows.entries.values()]);
function openAssistantSettings() {
  workbench!.openSettings('assistant');
  void getNativeWindowByLabel('main').then(main => main?.setFocus()).catch(() => {});
}
// Unloading `tano.ui-tree-inspector` withdraws its region; close any inspector window it left open.
watch(
  () => !contributions.get('regions', 'ui-tree-inspector-window')
    && entries.value.some(entry => entry.kind === 'devtools'),
  (orphaned) => {
    if (!orphaned) return;
    for (const entry of entries.value) {
      if (entry.kind === 'devtools') void workbench!.auxiliaryWindows.close(entry.id).catch(workbench!.store.report);
    }
  },
);
watch(() => entries.value.map(entry => {
  if (entry.kind === 'devtools') {
    return { entry, title: 'AUTP UI Tree Inspector — Tano / 同页' };
  }
  if (entry.kind === 'assistant') {
    const label = workbench.assistant.session?.messages.length ? workbench.assistant.session.title : t('Tano 助手');
    return { entry, title: label + ' — Tano / 同页' };
  }
  const state = workbench.store.windowLayouts[entry.id];
  const active = state && layoutPanes(state.layout).find(pane => pane.id === state.activePaneId)?.activeId;
  const tab = workbench.store.tabs.find((tab: { id: string }) => tab.id === active);
  return { entry, title: tab ? workbench.detachedTitle(tab) + ' — Tano / 同页' : undefined };
}), titles => {
  for (const { entry, title } of titles) {
    if (!title) continue;
    entry.aux.document.title = title;
    void entry.context.native?.setTitle(title).catch(workbench.store.report);
  }
});
</script>

<template>
  <Teleport v-for="entry in entries" :key="entry.id" :to="entry.aux.mount">
    <WindowScope :context="entry.context">
      <AppTooltip />
      <DesktopWindow
        :native-controls="entry.kind === 'assistant' && nativeOs === 'macos'"
        :title="entry.kind === 'devtools' ? 'AUTP DevTools — Semantic UI Tree (v0.1)' : undefined"
      >
        <WorkbenchSettings v-if="entry.kind === 'settings'" windowed />
        <component
          :is="contributions.get('regions', 'ui-tree-inspector-window')?.component"
          v-else-if="entry.kind === 'devtools' && contributions.get('regions', 'ui-tree-inspector-window')"
        />
        <div v-else-if="entry.kind === 'assistant'" class="assistant-windowed-shell">
          <component
            :is="contributions.get('regions', 'assistant-window')?.component"
            v-if="workbench.assistant.available && contributions.get('regions', 'assistant-window')"
            windowed
            :can-open-window="workbench.native && !mobile"
            :toggle-shortcut="prefs.shortcuts.toggleAssistant"
            :voice-shortcut="prefs.shortcuts.voiceInput"
            @open-reference="workbench.openReference"
            @reveal-selection="documents.revealAssistantSelection"
            @open-settings="openAssistantSettings"
          >
            <template #quota>
              <component
                :is="workbench.extensions.regions['assistant-quota']"
                v-if="workbench.extensions.regions['assistant-quota']"
                :actions="workbench.extensionActions"
              />
            </template>
          </component>
        </div>
        <div v-else class="app-shell sidebar-hidden">
          <div class="main-column"><WorkbenchPanes /></div>
        </div>
      </DesktopWindow>
    </WindowScope>
  </Teleport>
</template>
