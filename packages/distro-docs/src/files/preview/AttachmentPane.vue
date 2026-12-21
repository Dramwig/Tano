<script setup lang="ts">
import { inject, type Component } from 'vue';
import { fileHandlers, relativeWorkspaceReference, type WorkspacePane } from '@tano.page/protocol';
import { workbenchDocumentsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import type { DocumentTab } from '@tano.page/workspace/stores/workspace-types';
import AttachmentPreview from '../components/AttachmentPreview.vue';

defineOptions({ inheritAttrs: false });
defineProps<{ officeRenderer: Component; pane: WorkspacePane; tab?: DocumentTab; isAuxiliaryWindow: boolean }>();
const shell = inject(workbenchShellKey);
const documents = inject(workbenchDocumentsKey);
if (!shell || !documents) throw new Error('Workbench context is required');
</script>

<template>
  <AttachmentPreview
    v-if="shell.workspace"
    :office-renderer="officeRenderer"
    status-managed
    @status="documents.receiveAttachmentStatus(pane.id, $event)"
    @edit-source="(file) => { shell.store.focusPane(pane.id); void shell.store.openFile(file, { rawSource: true }); }"
    :read-only="!!shell.workspace.readOnly || shell.updateLock || shell.busy"
    :controls-target="isAuxiliaryWindow ? undefined : '#attachment-controls-' + pane.id"
    :file="tab?.attachment"
    :workspace-id="shell.workspace.id"
    :url="
      shell.attachments &&
      tab?.attachment &&
      fileHandlers.resolve(tab.attachment.path).preview !== 'office'
        ? shell.attachments.imageUrl(
            shell.workspace,
            '',
            relativeWorkspaceReference('', tab.attachment.path),
          )
        : null
    "
  />
</template>
