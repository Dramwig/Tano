<script setup lang="ts">
import { computed } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import type { DocumentTab, OpenDocument } from '../contracts/workbench-session';
import DisabledContributionPane from './DisabledContributionPane.vue';
import { useWorkbenchContributions } from './registry';

const props = defineProps<{
  pane: WorkspacePane;
  tab?: DocumentTab;
  active?: OpenDocument;
  loading: boolean;
  isAuxiliaryWindow: boolean;
}>();
const registry = useWorkbenchContributions();
const context = computed(() => ({
  tabId: props.pane.activeId,
  tab: props.tab,
  document: props.active,
  file: props.tab?.file,
}));
const handler = computed(() => registry.resolveFileHandler(context.value));
const disabled = computed(() => handler.value ? undefined : registry.unavailableFileOwner(context.value));
</script>

<template>
  <DisabledContributionPane v-if="disabled" :group-id="disabled" />
  <slot v-else-if="loading && !handler?.renderWhileLoading" name="loading" />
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
