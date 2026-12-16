<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { inject, toRefs } from 'vue';
import { workbenchModalsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import ImportPanel from '../components/ImportPanel.vue';

const shell = inject(workbenchShellKey);
const modals = inject(workbenchModalsKey);
if (!shell || !modals) throw new Error('Workbench context is required');

const { workspace, attachments } = toRefs(shell);
const { importPanel, importRecords } = toRefs(modals);
</script>

<template>
  <ImportPanel
    v-if="importPanel && workspace"
    :key="workspace.id"
    :attachments="attachments"
    :records="importRecords"
    @close="importPanel = false"
    @completed="importRecords.unshift($event)"
  />
</template>
