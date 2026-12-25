// SPDX-License-Identifier: Apache-2.0
import { isNativeRuntime, hasNativeCommand, getNativeCurrentWindow } from '@tano.page/workbench/platform/native-bridge';
import { activateNativeWorkspace } from './native';
import type { FileEntry } from '@tano.page/protocol';
import { resolveCompositionSession } from '@tano.page/workbench/distro/composition';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { watchRecommendations } from './recommendations';
import { documentDirty } from '../../documents/document-session';
import DocumentFileIcon from '../../documents/components/DocumentFileIcon.vue';
import { nativeAttachments } from '../../files/attachments';
import { bindDirectoryRenderer } from '../../files/folder-home/contribution';
import FileMetadataPanel from '../../files/components/FileMetadataPanel.vue';
import FileTree from '../../files/components/FileTree.vue';
import ResourceIcon from '../../files/components/ResourceIcon.vue';
import { t } from '@tano.page/workbench/i18n';
import SearchHeaderItem from '@tano.page/workbench/shell/contributions/SearchHeaderItem.vue';
import {
  useWorkbenchContributions,
  type FactoryContributionDefinition,
  type PaneContentContext,
} from '@tano.page/workbench/distro';
import { useWorkspaceStore } from '../../stores/workspace';
import { createSidebarFilesProvider } from './sidebar-files-provider';
import CapabilitySyntax from '../components/CapabilitySyntax.vue';
import MountedFoldersSettings from '../components/MountedFoldersSettings.vue';
import WorkspaceDeletionSettings from '../components/WorkspaceDeletionSettings.vue';
import WorkspaceGeneralSettings from '../components/WorkspaceGeneralSettings.vue';
import WorkspaceIcon from '../components/WorkspaceIcon.vue';
import WorkspacePickerMenu from '../components/WorkspacePickerMenu.vue';
import { MountedSpaceTree } from '../mounts';

export const WORKSPACE_CAPABILITY_NAMES = {
  session: 'workspace.session',
  // workspace.files is the existing filtered Markdown read contract of the host.
  files: 'workspace.file-navigation',
  buffers: 'workspace.buffers',
  fileHandlers: 'workspace.file-handlers',
  trust: 'workspace.trust',
  search: 'workspace.search',
} as const;

export const workspaceContribution: FactoryContributionDefinition<ReturnType<typeof useWorkspaceStore>> = {
  id: 'workspace',
  requires: [
    'workbench.factory.file-handlers',
    { name: 'workbench.collections', optional: true },
    { name: 'collection.directory', optional: true },
  ],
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
    navigation: [
      { id: 'search', get label() { return t('查找文档'); }, component: SearchHeaderItem, hints: { priority: 'secondary' } },
    ],
    viewStatusItems: [
      { id: 'breadcrumb', get label() { return t('面包屑'); } },
    ],
    regions: [
      { id: 'file-metadata-panel', component: FileMetadataPanel },
      { id: 'workspace-file-tree', component: FileTree },
      { id: 'workspace-space-tree', component: MountedSpaceTree },
      { id: 'workspace-picker-menu', component: WorkspacePickerMenu },
      { id: 'workspace-general-settings', component: WorkspaceGeneralSettings },
      { id: 'workspace-deletion-settings', component: WorkspaceDeletionSettings },
      { id: 'mounted-folders-settings', component: MountedFoldersSettings },
      { id: 'capability-syntax', component: CapabilitySyntax },
      { id: 'workspace-icon', component: WorkspaceIcon },
      { id: 'resource-icon', component: ResourceIcon },
      { id: 'document-file-icon', component: DocumentFileIcon },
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
  activate: ({ pinia, store, native, mobile }, moduleCtx) => {
    if (!moduleCtx) return;
    bindDirectoryRenderer(moduleCtx, mobile || (native && isNativeRuntime() && getNativeCurrentWindow().label !== 'main'));
    if (native && !mobile && isNativeRuntime() && getNativeCurrentWindow().label === 'main') {
      moduleCtx.waitUntilReady?.(hasNativeCommand('host_claim_activation').then(async scoped => {
        if (!scoped || moduleCtx.signal.aborted) return;
        const lease = activateNativeWorkspace(() => moduleCtx.reportFailure(new Error('文件工作区原生授权已失效')));
        moduleCtx.onDispose(lease.release);
        await lease.ready;
      }));
    }
    const session = resolveCompositionSession(pinia);
    if (session) moduleCtx.onDispose(watchRecommendations(session, () => store.workspace, useWorkbenchRuntime(pinia).adapter));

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
