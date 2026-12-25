<script setup lang="ts">
import { defineAsyncComponent, inject } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import { workbenchPrefsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import RelationGraphSkeleton from '../components/RelationGraphSkeleton.vue';

const RelationGraph = defineAsyncComponent({
  loader: () => import('../components/RelationGraph.vue'),
  delay: 0,
  loadingComponent: RelationGraphSkeleton,
});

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
