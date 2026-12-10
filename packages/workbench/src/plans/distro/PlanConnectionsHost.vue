<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { usePlanSyncStore } from '../../plan-sync/store';

const PlanConnectionsDialog = defineAsyncComponent(
  () => import('../components/PlanConnectionsDialog.vue'),
);

const planSync = usePlanSyncStore();
</script>

<template>
  <PlanConnectionsDialog
    v-if="planSync.dialogKind"
    :initial-kind="planSync.dialogKind"
    @close="planSync.closeDialog()"
  />
</template>
