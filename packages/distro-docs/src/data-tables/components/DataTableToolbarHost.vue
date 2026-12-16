<script setup lang="ts">
import type { WorkspacePane } from '@tano.page/protocol';

defineOptions({ inheritAttrs: false });
defineProps<{ pane: WorkspacePane }>();
</script>

<template>
  <div :id="'data-table-controls-' + pane.id" />
</template>
