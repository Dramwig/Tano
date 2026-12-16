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
  isAuxiliaryWindow: boolean;
}>();
const registry = useWorkbenchContributions();
const shell = inject(workbenchShellKey);
const context = computed(() => ({
  tabId: props.pane.activeId,
  tab: props.tab,
  document: props.active,
}));
const view = computed(() => registry.resolveTabView(context.value));
const disabled = computed(() => view.value ? undefined : registry.unavailableTabOwner(context.value));
const viewProps = computed(() => view.value?.extension
  ? { actions: shell?.viewActions[view.value.id] }
  : { pane: props.pane, tab: props.tab, active: props.active, isAuxiliaryWindow: props.isAuxiliaryWindow },
);
const retainedViews = computed(() =>
  registry.entries('tabViews').filter(item => item.lifetime && props.pane.tabs.includes(item.id)),
);
</script>

<template>
  <DisabledContributionPane v-if="disabled" :group-id="disabled" />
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
    v-bind="viewProps"
  />
</template>
