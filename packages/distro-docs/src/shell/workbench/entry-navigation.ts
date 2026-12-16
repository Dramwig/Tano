// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowRef, watch, type Ref } from 'vue';
import {
  editableDocumentKind,
  fileHandlers,
  isObjectPath,
  isPlanObject,
  isPlanObjectType,
  resolveReference,
  type FileEntry,
  type ReferenceIdentity,
} from '@tano.page/protocol';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import type { AttachmentService, AttachmentStatusUpdate } from '@tano.page/workbench/shell/contracts/attachments';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { EntryNavigationStorePort } from '@tano.page/workbench/shell/contracts/workbench-store';
import { PLUGINS_TAB_ID, type MarketplaceSection } from '@tano.page/workbench/stores/ports/workspace-plugins-port';
import type { ObjectRecord } from '@tano.page/workbench/shell/contracts/workbench-session';
import type { WindowContext } from '@tano.page/workbench/windows/context';
import type { useAuxiliaryWindows } from '@tano.page/workbench/windows/manager';
import type { WorkbenchPlansService } from '@tano.page/workbench/shell/contributions/types';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';

export interface WorkbenchEntryNavigationDeps {
  store: EntryNavigationStorePort;
  plans: WorkbenchPlansService;
  attachments?: AttachmentService;
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  activeWindow: Ref<WindowContext>;
  native: boolean;
  mobile: boolean;
  tabsEnabled: boolean;
  compactPanes: Ref<boolean>;
  sidebar: Ref<boolean>;
  menu: Ref<boolean>;
  workspaceMenu: Ref<boolean>;
  importPanel: Ref<boolean>;
  selectContext: (context: 'home' | 'workspace') => void;
  getFolderHomes: () => Map<string, FileEntry>;
  revealAssistantSelection: (source: NonNullable<ReturnType<WorkbenchPlansService['extractDocumentSource']>>) => Promise<void>;
  closeMenus: () => void;
  closeWorkspaceEntryContextMenu: () => void;
}

export function useWorkbenchEntryNavigation(deps: WorkbenchEntryNavigationDeps) {
  const {
    store,
    plans,
    attachments,
    auxiliaryWindows,
    activeWindow,
    native,
    mobile,
    tabsEnabled,
    compactPanes,
    sidebar,
    menu,
    workspaceMenu,
    importPanel,
    selectContext,
    getFolderHomes,
    revealAssistantSelection,
    closeMenus,
    closeWorkspaceEntryContextMenu,
  } = deps;
  const workspace = computed(() => store.workspace);
  const contributions = useWorkbenchContributions();

  const objectDetail = shallowRef<{ record?: ObjectRecord; initialType?: string }>();
  const planArchiveOpen = ref(false);
  const planDetail = shallowRef<ObjectRecord>();
  const templateSource = ref('');
  const templateInitialization = shallowRef<{
    title: string;
    apply: (content: string) => void | Promise<void>;
    returnFileId?: string;
  }>();

  watch(
    () => [store.workspace?.id, store.workspace?.path, store.activeId],
    ([, , currentActiveId]) => {
      if (currentActiveId !== PLUGINS_TAB_ID) {
        templateInitialization.value = undefined;
      }
    },
  );

  // Attachment status
  const attachmentStates = ref<Record<string, AttachmentStatusUpdate>>({});
  function receiveAttachmentStatus(paneId: string, update: AttachmentStatusUpdate) {
    if (update.state) attachmentStates.value[paneId] = update;
    else if (attachmentStates.value[paneId]?.source === update.source)
      delete attachmentStates.value[paneId];
  }
  function currentAttachmentStatus(paneId: string, file?: FileEntry) {
    const update = attachmentStates.value[paneId];
    return update?.documentKey === `${workspace.value?.id}:${file?.id}` ? update.state : undefined;
  }
  const attachmentStatus = (paneId: string, file?: FileEntry) =>
    currentAttachmentStatus(paneId, file)?.items ??
    (attachments?.writeSpreadsheet &&
    file &&
    /\.(xlsx|xls)$/i.test(file.path) &&
    !file.readOnly &&
    !workspace.value?.readOnly
      ? [
          {
            kind: 'preview' as const,
            label: t('Excel 编辑'),
            detail: t('支持调整列宽、编辑单元格和新增工作表；修改会自动保存。'),
          },
        ]
      : [
          {
            kind: 'locked' as const,
            label: t('只读预览'),
            detail: t('附件以只读方式打开，不会修改原文件。'),
          },
        ]);

  function openMarketplace(
    section: MarketplaceSection = 'featured',
    options?: { newTab?: boolean },
  ) {
    menu.value = false;
    workspaceMenu.value = false;
    templateSource.value = store.active?.content ?? '';
    templateInitialization.value = undefined;
    void store.openPluginsTab({ section, newTab: options?.newTab });
  }
  function openTemplateLibrary(options?: { newTab?: boolean }) {
    if (!contributions.service('templates')) return;
    openMarketplace('templates', options);
  }
  function dismissTemplateInitialization(returnToDocument = true) {
    const returnFileId = templateInitialization.value?.returnFileId;
    templateInitialization.value = undefined;
    if (returnToDocument && returnFileId && store.workspace) {
      const target = store.workspace.files.find((file) => file.id === returnFileId);
      if (target) void store.openFile(target);
    }
  }
  function openImport() {
    menu.value = false;
    workspaceMenu.value = false;
    importPanel.value = true;
  }

  function openObjectDetail(record: ObjectRecord) {
    planDetail.value = undefined;
    objectDetail.value = { record };
    workspaceMenu.value = false;
    if (compactPanes.value) sidebar.value = false;
  }
  function createPluginObject(initialType: string) {
    planDetail.value = undefined;
    objectDetail.value = { initialType };
    workspaceMenu.value = false;
  }
  function openPlanArchive() {
    planArchiveOpen.value = true;
    workspaceMenu.value = false;
  }
  function showPlanEvent(key: string) {
    const local = store.objects.find(
      (item) => item.object.id === key && isPlanObject(item.object),
    );
    const externalOrPersonal = plans.findEventByKey(key);
    const record =
      (externalOrPersonal?.source?.scope === 'personal' ? externalOrPersonal : undefined) ??
      (local && workspace.value
        ? {
            ...local,
            source: {
              scope: 'workspace' as const,
              id: workspace.value.id,
              name: workspace.value.name,
            },
          }
        : undefined) ??
      externalOrPersonal;
    if (!record) {
      store.report(t('事项已不存在，请刷新计划后重试'));
      return;
    }
    objectDetail.value = undefined;
    if (record.source?.scope === 'workspace' && record.source.id === workspace.value?.id) {
      selectContext('workspace');
    }
    planDetail.value = record;
    if (compactPanes.value) sidebar.value = false;
  }
  async function openBreadcrumbDirectory(path: string, newTab = false) {
    const home = getFolderHomes().get(path);
    if (home) await openEntry(home, newTab);
    else await store.openDirectory(path, { newTab });
    if (compactPanes.value) sidebar.value = false;
  }
  async function openEntry(file: FileEntry, newTab = false) {
    newTab = newTab && tabsEnabled;
    if (file.kind === 'directory') {
      await openBreadcrumbDirectory(file.path, newTab);
      return;
    }
    const handler = fileHandlers.resolve(file.path);
    if (isObjectPath(file.path)) {
      const record = store.objects.find((item) => item.path === file.path);
      if (!record) store.report(t('对象文件不可用，请检查格式或是否存在重复 ID'));
      else if (isPlanObject(record.object)) showPlanEvent(record.object.id);
      else openObjectDetail(record);
      return;
    }
    const editableKind = editableDocumentKind(file.path, isFeatureEnabled('codeFileEditing'));
    const openDirectlyAsCode =
      editableKind === 'code' &&
      file.size <= 2 * 1024 * 1024 &&
      handler.preview !== 'csv';
    if (handler.preview === 'markdown' || handler.preview === 'table' || openDirectlyAsCode) {
      if (newTab) await store.openFileInNewTab(file);
      else await store.openFile(file);
      if (compactPanes.value) sidebar.value = false;
      return;
    }
    if (workspace.value) {
      if (newTab) await store.openAttachmentInNewTab(file);
      else await store.openAttachment(file);
      if (compactPanes.value) sidebar.value = false;
      return;
    }
  }
  async function openReference(identity: ReferenceIdentity) {
    const result = resolveReference(store.referenceTargets, identity);
    if (!result.target) {
      if (result.error === 'unregistered') {
        const legacy = store.objects.find(
          (item) => item.object.type === identity.type && item.object.id === identity.id,
        );
        if (legacy) {
          openObjectDetail(legacy);
          return;
        }
      }
      store.report(t('当前工作区中引用目标不可用，请检查对象是否被移除或 ID 是否重复'));
      return;
    }
    if (identity.type === 'document' || identity.type === 'asset') {
      const file =
        workspace.value?.files.find(
          (file) => file.id === identity.id && file.path === result.target!.path,
        ) ?? workspace.value?.files.find((file) => file.id === identity.id);
      if (file) await openEntry(file);
      return;
    }
    if (isPlanObjectType(identity.type)) {
      showPlanEvent(identity.id);
      return;
    }
    const record = store.objects.find(
      (item) => item.object.type === identity.type && item.object.id === identity.id,
    );
    if (record) openObjectDetail(record);
  }
  async function openObjectReference(identity: ReferenceIdentity) {
    if (identity.type === 'document' || identity.type === 'asset' || isPlanObjectType(identity.type))
      objectDetail.value = undefined;
    await openReference(identity);
  }
  async function openPlanReference(identity: ReferenceIdentity) {
    const current = planDetail.value;
    if (current?.source?.scope === 'personal') {
      const record = plans.personal.find(
        (item) => item.object.type === identity.type && item.object.id === identity.id,
      );
      if (record) planDetail.value = record;
      else store.report(t('个人事项引用目标不可用'));
      return;
    }
    const docSource = plans.extractDocumentSource(current);
    planDetail.value = undefined;
    await openReference(identity);
    if (docSource && identity.type === 'document' && identity.id === docSource.fileId)
      await revealAssistantSelection(docSource);
  }

  function toggleWorkspaceMenu() {
    workspaceMenu.value = !workspaceMenu.value;
    if (!workspaceMenu.value) closeWorkspaceEntryContextMenu();
    if (workspaceMenu.value && store.isWeb) void store.refreshWorkspaces();
  }
  watch(workspaceMenu, (opened) => {
    if (!opened) closeWorkspaceEntryContextMenu();
  });

  function closeButtonVisibilityMenus() {
    closeMenus();
    menu.value = false;
    workspaceMenu.value = false;
  }

  function toggleSidebar() {
    if (activeWindow.value.id !== 'main') return;
    sidebar.value = !sidebar.value;
    workspaceMenu.value = false;
  }

  function openUiTreeInspector() {
    if (!native || mobile || !contributions.get('regions', 'ui-tree-inspector-window')) return;
    void auxiliaryWindows
      .open('ui-tree-devtools', 'devtools', 'AUTP UI Tree Inspector — Tano / 同页')
      .catch(store.report);
  }

  return {
    objectDetail,
    planArchiveOpen,
    planDetail,
    templateSource,
    templateInitialization,
    receiveAttachmentStatus,
    currentAttachmentStatus,
    attachmentStatus,
    openMarketplace,
    openTemplateLibrary,
    dismissTemplateInitialization,
    openImport,
    openObjectDetail,
    createPluginObject,
    openPlanArchive,
    showPlanEvent,
    openBreadcrumbDirectory,
    openEntry,
    openReference,
    openObjectReference,
    openPlanReference,
    toggleWorkspaceMenu,
    closeButtonVisibilityMenus,
    toggleSidebar,
    openUiTreeInspector,
  };
}
