<script setup lang="ts">
import { inject } from 'vue';
import { workbenchPrefsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import PluginsTabPage from '../components/center/PluginsTabPage.vue';

defineOptions({ inheritAttrs: false });
const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
if (!shell || !prefs) throw new Error('Workbench context is required');
</script>

<template>
  <PluginsTabPage
    v-if="shell.workspace"
    :workspace="shell.workspace"
    :object-references-enabled="shell.store.capabilities.features.objectReferences"
    :developer-mode="prefs.developerMode"
    :extensions="shell.extensions"
    :extension-actions="shell.extensionActions"
    :template-source="shell.templateSource"
    :template-initialize="shell.templateInitialization"
    @enable-developer-mode="prefs.developerMode = true"
    @create-object="shell.createPluginObject"
    @dismiss-template-initialize="shell.dismissTemplateInitialization()"
  />
</template>
