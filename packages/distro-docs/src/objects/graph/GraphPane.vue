<script setup lang="ts">
import { inject } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';
import { workbenchPrefsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';

const RelationGraph = loadingComponent(
  () => import('../components/RelationGraph.vue'),
  'document',
);

defineOptions({ inheritAttrs: false });
defineProps<{ pane: WorkspacePane; isAuxiliaryWindow: boolean }>();
const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
if (!shell || !prefs) throw new Error('Workbench context is required');
</script>

<template>
  <RelationGraph
    v-if="shell.workspace"
    :key="shell.workspace.id + ':' + shell.workspace.path"
    :open-in-new-tab="prefs.tabsEnabled"
    :controls-target="isAuxiliaryWindow ? undefined : '#graph-controls-' + pane.id"
  />
</template>
