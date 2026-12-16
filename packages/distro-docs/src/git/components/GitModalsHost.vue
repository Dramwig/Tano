<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useGitStore } from '../store';

const WorkspaceSyncPanel = defineAsyncComponent(
  () => import('./WorkspaceSyncPanel.vue'),
);

const store = useWorkspaceStore();
const git = useGitStore();
</script>

<template>
  <WorkspaceSyncPanel
    v-if="git.started && git.panelOpen && store.workspace && !store.isWeb && !store.isDemo"
    :workspace-id="store.workspace.id"
    @close="git.closePanel()"
  />
</template>
