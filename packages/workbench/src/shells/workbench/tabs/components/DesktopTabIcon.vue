<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { getActivePinia } from 'pinia';
import { Bot, CalendarDays, FilePlus2, GitFork, Puzzle } from 'lucide-vue-next';
import { FILE_ICON_SIZES } from '../../../../file-icons/registry';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import type { DocumentTab } from '../../../../shell/contracts/workbench-session';

const props = withDefaults(
  defineProps<{
    tab?: DocumentTab;
    path?: string;
    icon?: string;
    assistant?: boolean;
    size?: number;
  }>(),
  {
    size: FILE_ICON_SIZES.tab,
  },
);

const activePinia = getActivePinia();
const contributions = activePinia ? useWorkbenchContributions(activePinia) : undefined;
const pluginIconComponent = computed(() => contributions?.service('plugins')?.iconComponent ?? Puzzle);
const workspaceIconComponent = computed(() => contributions?.get('regions', 'workspace-icon')?.component);
const resourceIconComponent = computed(() => contributions?.get('regions', 'resource-icon')?.component);
const targetPath = computed(() => props.tab?.path ?? props.path ?? '');
const viewIconFailed = ref(false);
watch(
  () => props.tab?.view?.iconUrl,
  () => {
    viewIconFailed.value = false;
  },
);
</script>

<template>
  <Bot v-if="assistant" class="desktop-tab-icon" :size="size" :stroke-width="1.6" />
  <component
    :is="resourceIconComponent"
    v-else-if="tab?.directory && resourceIconComponent"
    :path="targetPath"
    kind="directory"
    class="desktop-tab-icon"
    :size="size"
  />
  <GitFork v-else-if="tab?.graph" class="desktop-tab-icon" :size="size" :stroke-width="1.6" />
  <Puzzle v-else-if="tab?.plugins" class="desktop-tab-icon" :size="size" :stroke-width="1.6" />
  <CalendarDays v-else-if="tab?.calendar" class="desktop-tab-icon" :size="size" :stroke-width="1.6" />
  <component
    :is="pluginIconComponent"
    v-else-if="tab?.pluginDetail"
    :id="tab.pluginDetail.id"
    :size="size"
    class="desktop-tab-icon"
  />
  <Puzzle v-else-if="tab?.pluginView" class="desktop-tab-icon" :size="size" :stroke-width="1.6" />
  <template v-else-if="tab?.view">
    <img
      v-if="tab.view.iconUrl && !viewIconFailed"
      :key="tab.view.iconUrl"
      :src="tab.view.iconUrl"
      class="desktop-tab-icon desktop-tab-icon-image"
      :style="{ width: `${size}px`, height: `${size}px` }"
      alt=""
      draggable="false"
      referrerpolicy="no-referrer"
      @error="viewIconFailed = true"
    />
    <component v-else :is="tab.view.icon" class="desktop-tab-icon" :size="size" :stroke-width="1.6" />
  </template>
  <span
    v-else-if="!tab?.blank && icon"
    class="desktop-tab-icon desktop-tab-document-icon"
    :style="{ width: `${size}px`, height: `${size}px` }"
    aria-hidden="true"
  >
    <component :is="workspaceIconComponent" v-if="workspaceIconComponent" :icon="icon" :size="size" :stroke-width="1.6" />
  </span>
  <FilePlus2 v-else-if="tab?.blank" class="desktop-tab-icon" :size="size" :stroke-width="1.6" />
  <component
    :is="resourceIconComponent"
    v-else-if="resourceIconComponent"
    :path="targetPath"
    class="desktop-tab-icon"
    :size="size"
  />
</template>
