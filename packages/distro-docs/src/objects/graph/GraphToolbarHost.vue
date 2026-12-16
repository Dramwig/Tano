<script setup lang="ts">
import type { WorkspacePane } from '@tano.page/protocol';
import { GRAPH_TAB_ID } from '@tano.page/workspace/documents/document-graph';

defineOptions({ inheritAttrs: false });
defineProps<{ pane: WorkspacePane }>();
</script>

<template>
  <div
    :id="'graph-controls-' + pane.id"
    v-show="pane.activeId === GRAPH_TAB_ID"
    class="graph-toolbar-host"
  />
</template>
