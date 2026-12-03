<script setup lang="ts">
import { computed } from 'vue';
import type { WorkspacePane } from '@tano/protocol';
import type { DocumentTab, OpenDocument } from '../../stores/workspace-types';
import { useWorkbenchContributions } from './registry';

const props = defineProps<{
  pane: WorkspacePane;
  tab?: DocumentTab;
  active?: OpenDocument;
  loading: boolean;
  isAuxiliaryWindow: boolean;
}>();
const registry = useWorkbenchContributions();
const handler = computed(() => registry.resolveFileHandler({
  tabId: props.pane.activeId,
  tab: props.tab,
  document: props.active,
  file: props.tab?.file,
}));
</script>

<template>
  <slot v-if="loading && !handler?.renderWhileLoading" name="loading" />
  <component
    v-else-if="handler"
    :is="handler.component"
    :key="handler.id"
    :pane="pane"
    :active="active"
    :tab="tab"
    :is-auxiliary-window="isAuxiliaryWindow"
  />
  <slot v-else />
</template>
