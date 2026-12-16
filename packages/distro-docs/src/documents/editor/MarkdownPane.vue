<script setup lang="ts">
import type { WorkspacePane } from '@tano.page/protocol';
import type { OpenDocument } from '@tano.page/workspace/stores/workspace-types';
import DocumentPane from '../components/DocumentPane.vue';

defineOptions({ inheritAttrs: false });
defineProps<{ pane: WorkspacePane; active?: OpenDocument; isAuxiliaryWindow: boolean }>();
</script>

<template>
  <DocumentPane v-if="active" :pane="pane" :active="active" :is-auxiliary-window="isAuxiliaryWindow" />
</template>
