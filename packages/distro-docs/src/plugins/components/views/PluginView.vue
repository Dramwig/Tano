<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed, ref } from 'vue';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import PluginSurface from './PluginSurface.vue';
import PluginTrustDialog from '../PluginTrustDialog.vue';
import LoadingSkeleton from '@tano.page/workbench/shell/components/LoadingSkeleton.vue';
const props = defineProps<{ viewKey: string }>();
const store = useWorkspaceStore();
const view = computed(() => store.pluginViews.find(view => view.key === props.viewKey));
const installation = computed(() =>
  view.value ? store.installedPlugins.find(item => item.manifest.id === view.value!.pluginId) : undefined,
);
const needsAuthorization = computed(() =>
  Boolean(
    installation.value &&
      !installation.value.system &&
      installation.value.manifest.manifestVersion === 2 &&
      !installation.value.authorized &&
      installation.value.rule?.integrity,
  ),
);
const trustOpen = ref(false);
const authorizing = ref(false);
async function confirmTrust(options?: { allWorkspaces?: boolean }) {
  if (!store.workspace || !installation.value?.rule?.integrity || authorizing.value) return;
  authorizing.value = true;
  try {
    await store.authorizePlugin(
      installation.value.manifest.id,
      installation.value.rule.integrity,
      store.workspace.id,
      options,
    );
    trustOpen.value = false;
  } catch (cause) {
    store.report(cause);
  } finally {
    authorizing.value = false;
  }
}
</script>
<template>
  <LoadingSkeleton v-if="store.workspaceLoading?.plugins" variant="document" :rows="6" />
  <template v-else-if="view && store.workspace">
    <PluginSurface
      :key="`${store.workspace.id}:${view.key}`"
      :view="view"
      :workspace-id="store.workspace.id"
      :runtime="store.pluginRuntime.find(runtime => runtime.id === view!.pluginId)"
      :execute="store.interactWithPlugin"
      :scroll-fade="view.location === 'sidebar'"
      :can-authorize="needsAuthorization"
      @authorize="trustOpen = true"
      @open-details="store.openPluginDetail(view.pluginId)"
    />
    <PluginTrustDialog
      v-if="trustOpen && needsAuthorization && installation"
      :manifest="installation.manifest"
      :scope="installation.scope"
      :can-authorize-all-workspaces="
        installation.scope === 'user' &&
        !installation.globallyAuthorized &&
        store.canManagePlugins
      "
      :busy="authorizing"
      @close="trustOpen = false"
      @confirm="confirmTrust"
    />
  </template>
  <p v-else role="status">{{ t('插件视图已关闭。') }}</p>
</template>
