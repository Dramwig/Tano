<script setup lang="ts">
import { inject } from 'vue';
import { Search } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import { vUiNode } from '../../ui-tree/vue';
import { workbenchModalsKey, workbenchPrefsKey, workbenchShellKey } from '../workbench-context';

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const modals = inject(workbenchModalsKey);
if (!shell || !prefs || !modals) throw new Error('Workbench context is required');
</script>

<template>
  <button
    v-ui-node="{ id: 'sidebar:btn:search', parent: 'sidebar:header', kind: 'item', commandId: 'workbench.search', label: t('查找文档') }"
    type="button"
    class="icon-button"
    :aria-label="t('查找文档')"
    :data-tooltip="t('查找文档')"
    :data-tooltip-shortcut="prefs.shortcuts.findDocument"
    :disabled="!shell.workspace"
    @click="modals.showModal('search')"
  >
    <Search :size="16" :stroke-width="1.6" />
  </button>
</template>
