<script setup lang="ts">
import { inject } from 'vue';
import type { WorkspacePane } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n/i18n';
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { tableFileId } from '../data-tables';

const DataTablePage = loadingComponent(
  () => import('./DataTablePage.vue'),
  'spreadsheet',
);

defineOptions({ inheritAttrs: false });
defineProps<{ pane: WorkspacePane; isAuxiliaryWindow: boolean }>();
const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <DataTablePage
    v-if="shell.workspace"
    :key="shell.workspace.id + ':' + pane.activeId"
    :table-id="tableFileId(pane.activeId)"
    :touch-layout="shell.touchLayout"
    :comment-author="shell.extensions.commentAuthor?.() ?? { id: 'local', name: t('本机用户') }"
    :controls-target="isAuxiliaryWindow ? undefined : '#data-table-controls-' + pane.id"
  />
</template>
