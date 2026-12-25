<script setup lang="ts">
import { computed, inject } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import type { DocumentTab, OpenDocument } from '../contracts/workbench-session';
import DisabledContributionPane from './DisabledContributionPane.vue';
import { workbenchShellKey } from '../workbench-context';
import { useWorkbenchContributions } from './registry';

const props = defineProps<{
  pane: WorkspacePane;
  tab?: DocumentTab;
  active?: OpenDocument;
  loading: boolean;
  isAuxiliaryWindow: boolean;
}>();
const registry = useWorkbenchContributions();
const shell = inject(workbenchShellKey, null);
const refreshRevision = computed(
  () => shell?.tabRefreshRevisions?.[`${props.pane.id}:${props.pane.activeId}`] ?? 0,
);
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
    :key="`${handler.id}:${refreshRevision}`"
    :pane="pane"
    :active="active"
    :tab="tab"
    :is-auxiliary-window="isAuxiliaryWindow"
  />
  <slot v-else />
</template>
