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
const shell = inject(workbenchShellKey, null);
const refreshRevision = (tabId: string) =>
  shell?.tabRefreshRevisions?.[`${props.pane.id}:${tabId}`] ?? 0;
const context = computed(() => ({
  tabId: props.pane.activeId,
  tab: props.tab,
  document: props.active,
}));
const view = computed(() => registry.resolveTabView(context.value));
const disabled = computed(() => view.value ? undefined : registry.unavailableTabOwner(context.value));
const viewProps = computed(() => view.value?.extension
  ? { actions: shell?.viewActions[view.value.id] }
  : { pane: props.pane, tabId: props.pane.activeId, tab: props.tab, active: props.active, isAuxiliaryWindow: props.isAuxiliaryWindow },
);
const retainedViews = computed(() =>
  registry.entries('views').filter(item => item.lifetime && !item.multiInstance && props.pane.tabs.includes(item.id)),
);
const retainedMultiInstances = computed(() => {
  const multiViews = registry.entries('views').filter(item => item.lifetime && item.multiInstance);
  if (!multiViews.length) return [];
  const instances: { view: (typeof multiViews)[number]; tabId: string }[] = [];
  for (const tabId of props.pane.tabs) {
    const matched = multiViews.find(item => item.id === tabId || item.matches?.({ tabId }));
    if (matched) instances.push({ view: matched, tabId });
  }
  return instances;
});
</script>

<template>
  <DisabledContributionPane v-if="disabled" :group-id="disabled" />
  <template v-for="item in retainedViews" :key="`${item.id}:${refreshRevision(item.id)}`">
    <KeepAlive v-if="item.lifetime === 'cached'">
      <component
        :is="item.component"
        v-if="view === item"
        :key="`${item.id}:${refreshRevision(item.id)}`"
        :pane="pane"
        :tab-id="item.id"
        :tab="tab"
        :active="active"
        :is-auxiliary-window="isAuxiliaryWindow"
      />
    </KeepAlive>
    <component
      v-else
      :is="item.component"
      v-show="view === item"
      :key="`${item.id}:${refreshRevision(item.id)}`"
      :pane="pane"
      :tab-id="item.id"
      :is-auxiliary-window="isAuxiliaryWindow"
    />
  </template>
  <template v-for="entry in retainedMultiInstances" :key="`${entry.tabId}:${refreshRevision(entry.tabId)}`">
    <KeepAlive v-if="entry.view.lifetime === 'cached'">
      <component
        :is="entry.view.component"
        v-if="pane.activeId === entry.tabId"
        :key="`${entry.tabId}:${refreshRevision(entry.tabId)}`"
        :pane="pane"
        :tab-id="entry.tabId"
        :tab="tab"
        :active="active"
        :is-auxiliary-window="isAuxiliaryWindow"
      />
    </KeepAlive>
    <component
      v-else
      :is="entry.view.component"
      v-show="pane.activeId === entry.tabId"
      :key="`${entry.tabId}:${refreshRevision(entry.tabId)}`"
      :pane="pane"
      :tab-id="entry.tabId"
      :tab="pane.activeId === entry.tabId ? tab : undefined"
      :is-auxiliary-window="isAuxiliaryWindow"
    />
  </template>
  <component
    v-if="view && !view.lifetime"
    :is="view.component"
    :key="`${view.multiInstance ? pane.activeId : view.id}:${refreshRevision(pane.activeId)}`"
    v-bind="viewProps"
  />
</template>
