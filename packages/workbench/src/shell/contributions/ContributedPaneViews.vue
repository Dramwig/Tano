<script setup lang="ts">
import { computed } from 'vue';
import type { WorkspacePane } from '@tano/protocol';
import type { DocumentTab, OpenDocument } from '../../stores/workspace-types';
import { useWorkbenchContributions } from './registry';

const props = defineProps<{
  pane: WorkspacePane;
  tab?: DocumentTab;
  active?: OpenDocument;
  isAuxiliaryWindow: boolean;
}>();
const registry = useWorkbenchContributions();
const view = computed(() => registry.resolveTabView({
  tabId: props.pane.activeId,
  tab: props.tab,
  document: props.active,
}));
const retainedViews = computed(() =>
  registry.entries('tabViews').filter(item => item.lifetime && props.pane.tabs.includes(item.id)),
);
</script>

<template>
  <template v-for="item in retainedViews" :key="item.id">
    <KeepAlive v-if="item.lifetime === 'cached'">
      <component
        :is="item.component"
        v-if="view === item"
        :pane="pane"
        :tab="tab"
        :active="active"
        :is-auxiliary-window="isAuxiliaryWindow"
      />
    </KeepAlive>
    <component
      v-else
      :is="item.component"
      v-show="view === item"
      :pane="pane"
      :is-auxiliary-window="isAuxiliaryWindow"
    />
  </template>
  <component
    v-if="view && !view.lifetime"
    :is="view.component"
    :key="view.id"
    :pane="pane"
    :tab="tab"
    :active="active"
    :is-auxiliary-window="isAuxiliaryWindow"
  />
</template>
