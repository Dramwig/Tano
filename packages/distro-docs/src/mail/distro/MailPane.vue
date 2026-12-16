<script setup lang="ts">
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';

const MailWorkspaceView = loadingComponent(
  () => import('../components/MailWorkspaceView.vue'),
  'document',
);

defineOptions({ inheritAttrs: false });
</script>

<template>
  <MailWorkspaceView />
</template>
