<script setup lang="ts">
import { inject } from 'vue';
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { MAIL_TAB_ID } from '../types';

const SidebarMail = loadingComponent(
  () => import('../components/SidebarMail.vue'),
  'tree',
);

const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <SidebarMail :id="'sidebar-' + MAIL_TAB_ID" @open-mail="shell.openHomeView(MAIL_TAB_ID)" />
</template>
