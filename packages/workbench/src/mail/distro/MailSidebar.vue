<script setup lang="ts">
import { inject } from 'vue';
import { workbenchShellKey } from '../../shell/workbench-context';
import { SidebarMail } from '../../shell/workbench-async-components';
import { MAIL_TAB_ID } from '../types';

const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <SidebarMail :id="'sidebar-' + MAIL_TAB_ID" @open-mail="shell.openMail" />
</template>
