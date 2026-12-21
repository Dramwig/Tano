<script setup lang="ts">
import { inject } from 'vue';
import { parentPath, type WorkspacePane } from '@tano.page/protocol';
import { workbenchShellKey, workbenchTreeMenusKey } from '@tano.page/workbench/shell/workbench-context';
import type { DocumentTab } from '../../stores/workspace-types';
import FolderView from '../components/FolderView.vue';
import type { DirectoryLayout } from './layout';

defineOptions({ inheritAttrs: false });
defineProps<{ pane: WorkspacePane; tab?: DocumentTab; layout: DirectoryLayout; live: () => boolean }>();
const shell = inject(workbenchShellKey);
const tree = inject(workbenchTreeMenusKey);
if (!shell || !tree) throw new Error('Workbench context is required');
</script>

<template>
  <FolderView
    v-if="shell.workspace && tab?.directory"
    :directory="tab.directory"
    :layout="layout"
    :entries="shell.workspace.files"
    :folder-home-file-name="shell.store.workspaceSettings.folderHomeFileName"
    :document-icons="tree.treeDocumentIcons"
    :load-document-icon="tree.loadTreeDocumentIcon"
    @open="(file) => { if (live()) { shell.store.focusPane(pane.id); void shell.openEntry(file); } }"
    @up="() => { if (live()) { shell.store.focusPane(pane.id); void shell.openBreadcrumbDirectory(parentPath(tab?.directory?.path ?? '')); } }"
  />
</template>
