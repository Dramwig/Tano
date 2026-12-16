<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import SshStatusBadge from '../components/SshStatusBadge.vue';

defineOptions({ inheritAttrs: false });
const store = useWorkspaceStore();
</script>

<template>
  <SshStatusBadge v-if="store.workspace?.remote?.kind === 'ssh'" />
</template>
