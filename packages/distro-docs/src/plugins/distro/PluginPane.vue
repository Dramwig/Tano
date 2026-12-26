<script setup lang="ts">
import { parsePluginCatalogDetailTabId } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import { computed, inject } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import { workbenchPrefsKey } from '@tano.page/workbench/shell/workbench-context';
import type { DocumentTab } from '@tano.page/workspace/stores/workspace-types';
import PluginDetailPage from '../components/center/PluginDetailPage.vue';
import PluginView from '../components/views/PluginView.vue';

defineOptions({ inheritAttrs: false });
const props = defineProps<{ pane: WorkspacePane; tab?: DocumentTab }>();
const remote = computed(() => parsePluginCatalogDetailTabId(props.tab?.id ?? ''));
const prefs = inject(workbenchPrefsKey);
if (!prefs) throw new Error('Workbench context is required');
</script>

<template>
  <PluginDetailPage v-if="tab?.pluginDetail || remote"
    :plugin-id="remote?.pluginId ?? tab!.pluginDetail!.id" :source-id="remote?.sourceId"
    :developer-mode="prefs.developerMode" />
  <PluginView v-else :view-key="pane.activeId" />
</template>
