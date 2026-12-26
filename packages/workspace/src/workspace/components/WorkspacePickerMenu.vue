<script setup lang="ts">
import { inject, toRefs } from 'vue';
import { Settings, Trash2 } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import { mobile } from '@tano.page/workbench/platform';
import {
  workbenchModalsKey,
  workbenchShellKey,
} from '@tano.page/workbench/shell/workbench-context';

const shell = inject(workbenchShellKey);
const modals = inject(workbenchModalsKey);
if (!shell || !modals) throw new Error('Workbench context is required');

const { workspace, openSettings } = toRefs(shell);
const { recyclePanel } = toRefs(modals);
</script>

<template>
  <div class="workspace-picker-wrap">
    <button
      v-if="mobile && workspace"
      type="button"
      class="icon-button"
      :aria-label="t('手机回收站')"
      :data-tooltip="t('手机回收站')"
      @click="recyclePanel = true"
    >
      <Trash2 :size="16" :stroke-width="1.6" aria-hidden="true" />
    </button>
    <button
      type="button"
      class="icon-button workspace-picker workspace-utility-trigger"
      :aria-label="t('设置')"
      :data-tooltip="t('设置')"
      @click="openSettings()"
    >
      <Settings :size="16" :stroke-width="1.6" aria-hidden="true" />
    </button>
  </div>
</template>
