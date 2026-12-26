<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { activeSshWorkspace } from './active-remote';
import SshStatusBadge from '../components/SshStatusBadge.vue';

defineOptions({ inheritAttrs: false });
const store = useWorkspaceStore();
</script>

<template>
  <SshStatusBadge v-if="activeSshWorkspace(store)?.remote" />
</template>
