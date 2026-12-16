// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import type { FileEntry } from '@tano/protocol';
import { documentDirty } from '../../documents/document-session';
import DocumentFileIcon from '../../documents/components/DocumentFileIcon.vue';
import { nativeAttachments } from '../../files/attachments';
import FileMetadataPanel from '../../files/components/FileMetadataPanel.vue';
import FileTree from '../../files/components/FileTree.vue';
import ResourceIcon from '../../files/components/ResourceIcon.vue';
import { t } from '../../i18n/i18n';
import SearchHeaderItem from '../../shell/contributions/SearchHeaderItem.vue';
import {
  useWorkbenchContributions,
  type FactoryContributionDefinition,
  type PaneContentContext,
} from '../../shell/contributions';
import { loadingComponent } from '../../shell/loading-component';
import { createSidebarFilesProvider } from '../../ui-tree/providers/sidebar-files-provider';
import CapabilitySyntax from '../components/CapabilitySyntax.vue';
import WorkspaceDeletionSettings from '../components/WorkspaceDeletionSettings.vue';
import WorkspaceGeneralSettings from '../components/WorkspaceGeneralSettings.vue';
import WorkspaceIcon from '../components/WorkspaceIcon.vue';
import WorkspacePickerMenu from '../components/WorkspacePickerMenu.vue';

const CapabilityExample = defineAsyncComponent(() => import('../components/CapabilityExample.vue'));
const DiffDialog = defineAsyncComponent(() => import('../../documents/components/review/DiffDialog.vue'));
const DocumentHistoryPanel = loadingComponent(
  () => import('../../documents/components/review/DocumentHistoryPanel.vue'),
  'document',
);

export const WORKSPACE_CAPABILITY_NAMES = {
  session: 'workspace.session',
  files: 'workspace.files',
  buffers: 'workspace.buffers',
  fileHandlers: 'workspace.file-handlers',
  trust: 'workspace.trust',
  search: 'workspace.search',
} as const;

export const workspaceContribution: FactoryContributionDefinition = {
  id: 'workspace',
  provides: Object.values(WORKSPACE_CAPABILITY_NAMES),
  create: ({ store }) => ({
    resources: [
      { id: 'file', scheme: 'file', label: '文件' },
    ],
    services: [
      { id: 'workspace-attachments', nativeAttachments },
    ],
    buffers: [
      {
        id: 'workspace.buffers',
        schemes: ['file'],
        list: () =>
          store.documents.map((doc) => ({
            id: doc.id,
            uri: `file:${doc.id}`,
            title: doc.path.split('/').pop() || doc.path || doc.id,
            dirty: documentDirty(doc),
            conflict: !!doc.conflict,
          })),
        isDirty: (uri?: string) => {
          const targetId = uri?.startsWith('file:') ? uri.slice('file:'.length) : uri;
          return store.documents.some((doc) => (!targetId || doc.id === targetId) && documentDirty(doc));
        },
        flush: async (uri?: string) => {
          const targetId = uri?.startsWith('file:') ? uri.slice('file:'.length) : uri;
          const ok = await store.flush();
          if (ok) return { status: 'saved' as const };
          const conflicted = store.documents.find((doc) => (!targetId || doc.id === targetId) && doc.conflict);
          if (conflicted) {
            return {
              status: 'conflict' as const,
              summary: '文档存在外部修改冲突',
              detail: conflicted.path,
            };
          }
          return { status: 'failed' as const, reason: '存在未保存的文档修改' };
        },
        describeConflict: (uri: string) => {
          const targetId = uri.startsWith('file:') ? uri.slice('file:'.length) : uri;
          const doc = store.documents.find((item) => item.id === targetId);
          if (!doc?.conflict) return undefined;
          return { summary: '文档存在外部修改冲突', detail: doc.path };
        },
      },
    ],
    headerItems: [
      { id: 'search', get label() { return t('查找文档'); }, component: SearchHeaderItem },
    ],
    topbarItems: [
      { id: 'breadcrumb', get label() { return t('面包屑'); } },
    ],
    regions: [
      { id: 'file-metadata-panel', component: FileMetadataPanel },
      { id: 'workspace-file-tree', component: FileTree },
      { id: 'workspace-picker-menu', component: WorkspacePickerMenu },
      { id: 'workspace-general-settings', component: WorkspaceGeneralSettings },
      { id: 'workspace-deletion-settings', component: WorkspaceDeletionSettings },
      { id: 'capability-syntax', component: CapabilitySyntax },
      { id: 'capability-example', component: CapabilityExample },
      { id: 'workspace-icon', component: WorkspaceIcon },
      { id: 'resource-icon', component: ResourceIcon },
      { id: 'document-file-icon', component: DocumentFileIcon },
      { id: 'diff-dialog', component: DiffDialog },
      { id: 'document-history-panel', component: DocumentHistoryPanel },
    ],
    uiTreeProviders: [
      {
        id: 'sidebar-files',
        create: (deps) => createSidebarFilesProvider({
          getFiles: () => deps.store.workspace?.files ?? [],
          openFile: (file) => deps.store.openFile(file),
        }),
      },
    ],
  }),
  activate: ({ pinia, store }, moduleCtx) => {
    if (!moduleCtx) return;

    moduleCtx.provide(
      WORKSPACE_CAPABILITY_NAMES.session,
      {
        current: () => store.workspace,
        isDemo: () => store.isDemo,
        isReadOnly: () => !!store.workspace?.readOnly,
      },
      { reads: ['current', 'isDemo', 'isReadOnly'] },
    );

    moduleCtx.provide(
      WORKSPACE_CAPABILITY_NAMES.files,
      {
        list: (): readonly FileEntry[] => store.workspace?.files ?? [],
        openFile: (file: FileEntry) => store.openFile(file),
      },
      { reads: ['list'], writes: ['openFile'] },
    );

    moduleCtx.provide(
      WORKSPACE_CAPABILITY_NAMES.buffers,
      {
        list: () =>
          store.documents.map((doc) => ({
            id: doc.id,
            uri: `file:${doc.id}`,
            dirty: documentDirty(doc),
            conflict: !!doc.conflict,
          })),
        isDirty: (id?: string) => store.documents.some((doc) => (!id || doc.id === id) && documentDirty(doc)),
        flush: () => store.flush(),
      },
      { reads: ['list', 'isDirty'], writes: ['flush'] },
    );

    moduleCtx.provide(
      WORKSPACE_CAPABILITY_NAMES.fileHandlers,
      {
        resolve: (context: PaneContentContext) => useWorkbenchContributions(pinia).resolveFileHandler(context),
      },
      { reads: ['resolve'] },
    );

    moduleCtx.provide(
      WORKSPACE_CAPABILITY_NAMES.trust,
      {
        workspaceId: () => store.workspace?.id ?? null,
      },
      { reads: ['workspaceId'] },
    );

    moduleCtx.provide(
      WORKSPACE_CAPABILITY_NAMES.search,
      {
        available: () => !!store.workspace,
        listFiles: (): readonly FileEntry[] => store.workspace?.files ?? [],
      },
      { reads: ['available', 'listFiles'] },
    );
  },
};
