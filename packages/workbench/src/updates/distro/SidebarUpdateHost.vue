<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { inject, toRefs } from 'vue';
import { mobile } from '../../platform/platform';
import { workbenchShellKey } from '../../shell/workbench-context';
import SidebarUpdateButton from '../components/SidebarUpdateButton.vue';
import { useUpdatesStore } from '../store';

const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
const { native, isAuxiliaryWindow } = toRefs(shell);
const updates = useUpdatesStore();
</script>

<template>
  <SidebarUpdateButton
    :enabled="native && !mobile && !isAuxiliaryWindow"
    :state="updates.state"
    @download="updates.download()"
    @install="updates.install()"
  >
    <slot />
  </SidebarUpdateButton>
</template>
