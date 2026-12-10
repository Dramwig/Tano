<script setup lang="ts">
import { loadingComponent } from '../../shell/loading-component';

const MailWorkspaceView = loadingComponent(
  () => import('../components/MailWorkspaceView.vue'),
  'document',
);

defineOptions({ inheritAttrs: false });
</script>

<template>
  <MailWorkspaceView />
</template>
