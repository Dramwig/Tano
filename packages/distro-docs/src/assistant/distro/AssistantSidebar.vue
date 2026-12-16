<script setup lang="ts">
import { inject } from 'vue';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { SidebarAssistant } from './async-components';

const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <SidebarAssistant @open="shell.compactPanes && (shell.sidebar = false)" />
</template>
