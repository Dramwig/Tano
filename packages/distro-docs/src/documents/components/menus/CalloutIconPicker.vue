<script setup lang="ts">
import { CirclePlus } from 'lucide-vue-next';
import WorkspaceIcon from '@tano.page/workspace/workspace/components/WorkspaceIcon.vue';
import WorkspaceIconPicker from '@tano.page/workspace/workspace/components/WorkspaceIconPicker.vue';
import { t } from '@tano.page/workbench/i18n/i18n';

defineProps<{ icon: string; readonly?: boolean }>();
const emit = defineEmits<{ select: [icon: string] }>();
</script>

<template>
  <WorkspaceIcon v-if="readonly && icon" :icon="icon" :size="18" />
  <WorkspaceIconPicker v-else-if="!readonly" :icon="icon" mode="local" :label="t('自定义块图标')"
    :allow-upload="false" align="start" trigger-class="callout-icon-trigger" @select="emit('select', $event)">
    <template #preview>
      <WorkspaceIcon v-if="icon" :icon="icon" :size="18" />
      <CirclePlus v-else class="callout-icon-placeholder" :size="20" aria-hidden="true" />
    </template>
  </WorkspaceIconPicker>
</template>

<style>
@layer components {
.settings-button.workspace-icon-preview.callout-icon-trigger {
  display: flex; align-items: center; justify-content: center;
  width: 26px; height: 100%; min-height: 0; padding: 0; border: 0; border-radius: 5px; background: transparent;
}
.callout-icon-trigger:hover { background: var(--hover); }
.callout-icon-placeholder { color: var(--muted); opacity: .35; }
.callout-icon-trigger:hover .callout-icon-placeholder, .callout-icon-trigger:focus-visible .callout-icon-placeholder { opacity: 1; }
}
</style>
