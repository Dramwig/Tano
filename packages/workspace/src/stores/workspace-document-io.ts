import { pluginCatalogDetailTabId } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import { ref, shallowRef, type Ref } from 'vue';
import { getActivePinia } from 'pinia';
import { resolveCompositionSession, suggestMarketplaceResource, suggestResource } from '@tano.page/workbench/distro/composition';
import {
  documentLayoutPath,
  editableDocumentKind,
  fileHandlers,
  isDataTableFilePath,
  isMarkdown,
  parentPath,
  parseDocumentLayout,
  validatePath,
  type FileEntry,
  type FileRegistry,
  type ReferenceTarget,
  type TableLayout,
  type Workspace,
  type WorkspaceAdapter,
} from '@tano.page/protocol';
import type { WorkspaceSettings } from '../workspace/workspace-settings';
import type { WorkspaceAssistantHost } from '@tano.page/workbench/stores/ports/workspace-assistant-port';
import { isTableTab, tableTabId, type WorkspaceDataTableHost } from '@tano.page/workbench/stores/ports/workspace-data-table-port';
import { GRAPH_TAB_ID } from '../documents/document-graph';
import type { useDocumentIndex } from '../documents/document-index';
import { conflictCopyPath, documentDirty as dirty, type OpenDocument } from '../documents/document-session';
import { indexFolderHomes } from '../files/folder-home';
import type { optimisticFiles } from '../files/optimistic-files';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { recordHelpCompleted } from '@tano.page/workbench/help/help-checklist';
import type { createHelpEditQueue } from '../help/help-edit-queue';
import {
  PLUGINS_TAB_ID,
  type MarketplaceBreadcrumbPage,
  type MarketplaceSection,
  type PluginWorkbenchFileHandler,
  type WorkspacePluginsHost,
} from '@tano.page/workbench/stores/ports/workspace-plugins-port';
import type { SessionJournal } from '@tano.page/workbench/shell-workbench';
import {
  DocumentLayoutConflict,
  layoutDirty,
  loadDocumentLayout,
  saveDocumentLayout,
} from '../workspace/workspace-document-layout';
import type { createWorkspaceFileOps } from './workspace-file-ops';
import type { createWorkspaceTabsLayout } from './workspace-tabs-layout';
import type { WorkspaceLifecycleHooks } from './workspace-types';
import type { Activity } from './workspace-types';

export interface WorkspaceDocumentIODeps {
  adapter: WorkspaceAdapter;
  workspace: Ref<Workspace | null>;
  fileRegistry: Ref<FileRegistry | null>;
  fileMutations: ReturnType<typeof optimisticFiles>;
  documents: Ref<OpenDocument[]>;
  documentIndex: ReturnType<typeof useDocumentIndex>;
  dataTables: WorkspaceDataTableHost;
  workspaceSettings: Ref<WorkspaceSettings>;
  referenceTargets: Ref<ReferenceTarget[]>;
  tabIds: Ref<string[]>;
  activeId: Ref<string>;
  busy: Ref<boolean>;
  openingDocuments: Ref<Record<string, { request: number; tabId: string }>>;
  plugins: WorkspacePluginsHost;
  tabsLayout: ReturnType<typeof createWorkspaceTabsLayout>;
  assistantBridge: WorkspaceAssistantHost;
  fileOps: ReturnType<typeof createWorkspaceFileOps>;
  helpEdits: ReturnType<typeof createHelpEditQueue>;
  journal: SessionJournal;
  autoSave: Ref<boolean>;
  hooks: WorkspaceLifecycleHooks;
  isDisposed: () => boolean;
  layoutPending: (doc: OpenDocument) => boolean;
  serial: <T>(task: () => Promise<T>) => Promise<T>;
  saveInternal: (doc: OpenDocument) => Promise<void>;
  invalidate: (id: string) => void;
  activity: (
    label: string,
    detail: string,
    kind: Activity['kind'],
    change?: Activity['change'],
  ) => void;
  report: (error: unknown) => void;
}

export function createWorkspaceDocumentIO(deps: WorkspaceDocumentIODeps) {
  const pinia = getActivePinia();
  const {
    adapter,
    workspace,
    fileRegistry,
    fileMutations,
    documents,
    documentIndex,
    dataTables,
    workspaceSettings,
    referenceTargets,
    tabIds,
    activeId,
    busy,
    openingDocuments,
    plugins,
    tabsLayout,
    assistantBridge,
    fileOps,
    helpEdits,
    journal,
    autoSave,
    hooks,
    isDisposed,
    layoutPending,
    serial,
    saveInternal,
    invalidate,
    activity,
    report,
  } = deps;

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let fileOpenRevision = 0;

  function dataTableFileId(id: string) {
    if (workspace.value?.files.some((file) => file.id === id && isDataTableFilePath(file.path)))
      return id;
    return dataTables.records.value.find((record) => record.table.id === id)?.fileId ?? id;
  }

  async function openDataTable(
    id?: string,
    options?: { newTab?: boolean; historyIndex?: number },
  ) {
    if (!id) {
      tabsLayout.createBlankTab();
      return;
    }
    const fileId = dataTableFileId(id);
    const path = workspace.value?.files.find(entry => entry.id === fileId)?.path;
    if (pinia && path && options?.historyIndex === undefined) suggestResource(resolveCompositionSession(pinia), path, false);
    await openPageTab(tableTabId(fileId), options);
  }

  async function createDataTable(template: 'blank' | 'parts' = 'blank', parent = '') {
    const id = await dataTables.create(template, undefined, parent);
    recordHelpCompleted('data-table');
    await openDataTable(id);
    return id;
  }

  async function renameDataTable(id: string, name: string) {
    const file = workspace.value?.files.find(
      (file) => file.id === id && isDataTableFilePath(file.path),
    );
    if (!file) throw new Error('数据表文件已不存在');
    const path = `${parentPath(file.path) ? `${parentPath(file.path)}/` : ''}${name.trim().normalize('NFC')}.table.json`;
    if (!name.trim() || /[\\/]/.test(name)) throw new Error('请输入有效的文件名称');
    const error = validatePath(path);
    if (error) throw new Error(error);
    if (path !== file.path) await fileOps.renameEntry(file, path);
  }

  async function hydrateDocumentLayout(doc: OpenDocument) {
    if (!workspace.value || !/^[0-9a-f]{6}$/.test(doc.id)) return;
    try {
      doc.tableLayout = await loadDocumentLayout(adapter, workspace.value, doc.id);
    } catch (error) {
      report(`无法读取表格布局，原文件已保留：${String(error)}`);
    }
  }

  async function saveTableLayout(doc: OpenDocument) {
    const state = doc.tableLayout;
    if (!state || !layoutDirty(state) || doc.missing || doc.conflict) return;
    const draft = JSON.stringify(state.file);
    if (state.conflict?.draft === draft) return;
    try {
      const saved = await saveDocumentLayout(adapter, state);
      state.base = saved.base;
      if (JSON.stringify(state.file) === draft) state.file = saved.file;
      state.error = undefined;
      state.conflict = undefined;
    } catch (error) {
      if (error instanceof DocumentLayoutConflict) state.conflict = { path: error.path, draft };
      state.error = String(error);
      report(error);
    }
  }

  function documentKindForEntry(file: FileEntry): OpenDocument['format'] {
    if (file.kind !== 'file') return;
    const kind = editableDocumentKind(file.path, true);
    if (kind === 'code' && file.size > 2 * 1024 * 1024) return;
    return kind ?? undefined;
  }

  async function readOpenDocument(file: FileEntry): Promise<OpenDocument> {
    const code = editableDocumentKind(file.path, true) === 'code';
    const snapshot = await adapter.read(file.path);
    const doc: OpenDocument = {
      id: file.id,
      path: file.path,
      ...(code ? { format: 'code' as const } : {}),
      content: snapshot.content,
      base: snapshot,
      saving: false,
      creating: file.pendingCreation,
      missing: false,
    };
    if (!doc.creating && doc.format !== 'code') await hydrateDocumentLayout(doc);
    return doc;
  }

  async function openInternal(file: FileEntry, replaceId?: string, current = () => true) {
    file = workspace.value?.files.find((entry) => entry.id === file.id) ?? file;
    if (file.kind === 'file' && isDataTableFilePath(file.path)) {
      tabsLayout.activateTab(tableTabId(file.id), replaceId);
      return;
    }
    if (!documentKindForEntry(file)) return;
    let doc = documentIndex.byId.value.get(file.id);
    if (!doc) doc = await readOpenDocument(file);
    if (!current()) return;
    if (tabIds.value.includes(doc.id) && !documentIndex.byId.value.has(doc.id))
      documents.value.push(doc);
    tabsLayout.activateTab(doc.id, replaceId, doc);
    const opened = documentIndex.byId.value.get(doc!.id)!;
    if (opened.creating)
      void fileOps.confirmCreation(opened).then((confirmed) => {
        if (confirmed && !isDisposed() && dirty(opened)) void flush();
      });
  }

  async function prepareTabReplacement(id?: string) {
    if (id && isTableTab(id) && !(await flush())) {
      report('此数据表尚未保存，请先处理保存错误。');
      return false;
    }
    if (assistantBridge.suggestionPersistence.value?.pending() && !(await flush())) return false;
    const current = documentIndex.byId.value.get(tabsLayout.tabTarget(id ?? ''));
    if (!current) return true;
    if ((dirty(current) || layoutPending(current)) && !(await flush())) {
      report('此文档尚未保存，请先处理保存错误。');
      return false;
    }
    if (current.conflict || current.missing) {
      report('请先处理当前文档的冲突或缺失，再替换标签页。');
      return false;
    }
    await hooks.beforeCloseDocument?.(current.id);
    if ((dirty(current) || layoutPending(current)) && !(await flush())) {
      report('此文档尚未保存，请先处理保存错误。');
      return false;
    }
    if (current.conflict || current.missing) {
      report('请先处理当前文档的冲突或缺失，再替换标签页。');
      return false;
    }
    return true;
  }

  function prefetchFile(file: FileEntry) {
    const kind = documentKindForEntry(file);
    if (!adapter.prefetch || busy.value || isDisposed() || !kind)
      return;
    const entry = fileRegistry.value?.get(file.id);
    if (!entry || entry.pendingCreation) return;
    void adapter.prefetch(entry.path).catch(() => {});
    if (kind === 'markdown' && /^[0-9a-f]{6}$/.test(entry.id)) {
      const path = documentLayoutPath(entry.id);
      if (fileRegistry.value?.at(path)) void adapter.prefetch(path).catch(() => {});
    }
  }

  function openCached(file: FileEntry, replaceId?: string) {
    if (fileMutations.pending.value) return false;
    const existing = documentIndex.byId.value.get(file.id);
    if (existing) {
      tabsLayout.activateTab(existing.id, replaceId, existing);
      return true;
    }
    const entry = fileRegistry.value?.get(file.id);
    if (!entry || entry.pendingCreation) return false;
    const kind = documentKindForEntry(entry);
    if (!kind) return false;
    const snapshot = adapter.readCached?.(entry.path);
    if (!snapshot) return false;
    const doc: OpenDocument = {
      id: entry.id,
      path: entry.path,
      ...(kind === 'code' ? { format: kind } : {}),
      content: snapshot.content,
      base: snapshot,
      saving: false,
      missing: false,
    };
    if (kind === 'markdown' && /^[0-9a-f]{6}$/.test(entry.id)) {
      const path = documentLayoutPath(entry.id);
      const exists = !!fileRegistry.value?.at(path);
      const base = exists ? adapter.readCached?.(path) : null;
      if (exists && !base) return false;
      try {
        doc.tableLayout = {
          base: base ?? null,
          file: base
            ? parseDocumentLayout(base.content, entry.id)
            : { version: 1, fileId: entry.id, tables: [] },
        };
      } catch {
        return false;
      }
    }
    tabsLayout.activateTab(doc.id, replaceId, doc);
    return true;
  }

  function recordOpenedDocument(file: FileEntry) {
    recordHelpCompleted('welcome');
    if (
      workspace.value &&
      indexFolderHomes(
        workspace.value.files,
        workspaceSettings.value.folderHomeFileName,
      ).get(parentPath(file.path))?.id === file.id
    )
      recordHelpCompleted('folder-home');
  }

  function fileEditorHandler(file: FileEntry) {
    if (file.kind !== 'file' || !workspace.value || !isMarkdown(file.path)) return undefined;
    return plugins.resolveFileHandler(file.path, 'editor');
  }

  function filePreviewHandler(file: FileEntry) {
    if (
      file.kind !== 'file' ||
      !workspace.value ||
      isMarkdown(file.path) ||
      isDataTableFilePath(file.path)
    )
      return undefined;
    return plugins.resolveFileHandler(file.path, 'preview');
  }

  async function openFileWithEditorHandler(file: FileEntry, handler: PluginWorkbenchFileHandler) {
    const currentWorkspace = workspace.value;
    if (!currentWorkspace) return false;
    try {
      await plugins.invokeFileHandlerCommand(handler.pluginId, handler.command, {
        workspaceId: currentWorkspace.id,
        fileId: file.id,
      });
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }

  function hasMarkdownFileHandler(file: FileEntry) {
    return !!fileEditorHandler(file);
  }

  function suggestFileHandler(path: string, fallback: boolean) {
    if (!pinia) return;
    const composition = resolveCompositionSession(pinia);
    if (composition) suggestResource(composition, path, fallback);
    else suggestMarketplaceResource(useWorkbenchContributions(pinia).service('plugins'), path);
  }

  async function openFile(
    file: FileEntry,
    options?: { historyIndex?: number; rawSource?: boolean },
  ) {
    if (!options?.rawSource && filePreviewHandler(file)) return openAttachment(file, options);
    const editorHandler = options?.rawSource ? undefined : fileEditorHandler(file);
    if (editorHandler && (await openFileWithEditorHandler(file, editorHandler))) return;
    if (!options?.rawSource && options?.historyIndex === undefined && isMarkdown(file.path)) suggestFileHandler(file.path, false);
    const creationAtRequest = fileOps.getCreationRevision();
    const request = ++fileOpenRevision;
    const paneId = tabsLayout.activePaneId.value;
    const epoch = assistantBridge.assistantEpoch.value;
    const activation = tabsLayout.getActivationRevision();
    const workspaceId = workspace.value?.id;
    const current = () =>
      !isDisposed() &&
      !busy.value &&
      request === fileOpenRevision &&
      creationAtRequest === fileOps.getCreationRevision() &&
      epoch === assistantBridge.assistantEpoch.value &&
      workspaceId === workspace.value?.id &&
      activation === tabsLayout.getActivationRevision();
    try {
      if (file.kind === 'file' && isDataTableFilePath(file.path))
        return openDataTable(file.id, options);
      if (!documentKindForEntry(file)) return;
      const replaceId =
        tabsLayout.isUtilityTab(activeId.value) &&
        !activeId.value.startsWith('blank:') &&
        !tabsLayout.isNavigationPage(activeId.value)
          ? undefined
          : activeId.value;
      const wasOpen = documents.value.some((doc) => doc.id === file.id);
      prefetchFile(file);
      if (!wasOpen && !(await prepareTabReplacement(replaceId))) return;
      if (!current()) return;
      if (!wasOpen) openingDocuments.value[paneId] = { request, tabId: activeId.value };
      if (!openCached(file, replaceId))
        await serial(async () => {
          if (!current()) return;
          await openInternal(file, replaceId, current);
        });
      if (!wasOpen && replaceId && activeId.value === file.id)
        tabsLayout.recordTabNavigation(replaceId, file.id, options?.historyIndex);
      else if (!replaceId && activeId.value === file.id)
        tabsLayout.ensureTabNavigation(file.id, file.id);
      if (tabsLayout.active.value?.id === file.id) recordOpenedDocument(file);
    } catch (e) {
      if (current()) report(e);
    } finally {
      if (openingDocuments.value[paneId]?.request === request) delete openingDocuments.value[paneId];
    }
  }

  async function openFileInNewTab(file: FileEntry, options?: { rawSource?: boolean }) {
    try {
      if (!options?.rawSource && filePreviewHandler(file)) return openAttachmentInNewTab(file);
      const editorHandler = options?.rawSource ? undefined : fileEditorHandler(file);
      if (editorHandler && (await openFileWithEditorHandler(file, editorHandler))) return;
      if (!options?.rawSource && isMarkdown(file.path)) suggestFileHandler(file.path, false);
      await serial(async () => {
        if (file.kind === 'file' && isDataTableFilePath(file.path)) {
          const target = tableTabId(dataTableFileId(file.id));
          if (tabIds.value.includes(target)) {
            const alias = tabsLayout.newTabAlias(target);
            tabIds.value.push(alias);
            activeId.value = alias;
            tabsLayout.ensureTabNavigation(alias, target);
            tabsLayout.touchNavigation();
          } else await openDataTable(file.id, { newTab: true });
          return;
        }
        const target = file.id;
        if (tabIds.value.includes(target)) {
          const alias = tabsLayout.newTabAlias(target);
          tabIds.value.push(alias);
          activeId.value = alias;
          tabsLayout.ensureTabNavigation(alias, target);
          tabsLayout.touchNavigation();
          return;
        }
        await openInternal(file);
        if (activeId.value === file.id) tabsLayout.ensureTabNavigation(file.id, file.id);
      });
      if (tabsLayout.active.value?.id === file.id) recordOpenedDocument(file);
    } catch (error) {
      report(error);
    }
  }

  async function openAttachment(
    file: FileEntry,
    options?: { newTab?: boolean; historyIndex?: number },
  ) {
    const currentWorkspace = workspace.value;
    if (
      !currentWorkspace ||
      file.kind !== 'file' ||
      isMarkdown(file.path) ||
      isDataTableFilePath(file.path) ||
      !currentWorkspace.files.some((entry) => entry.id === file.id && entry.path === file.path)
    )
      return;
    const workspaceId = currentWorkspace.id;
    const request = ++fileOpenRevision;
    const activation = tabsLayout.getActivationRevision();
    const current = () => request === fileOpenRevision && !busy.value && !isDisposed();
    const target = `attachment:${file.id}`;
    const handler = filePreviewHandler(file);
    const usePlugin =
      !!handler && plugins.pluginViews.value.some((view) => view.key === handler.viewKey);
    if (pinia && !usePlugin && options?.historyIndex === undefined && fileHandlers.resolve(file.path).preview === 'binary') {
      suggestFileHandler(file.path, true);
    }
    const id = usePlugin && handler ? handler.viewKey : target;
    const opened = await openPageTab(id, {
      ...options,
      target,
      current: () => current() && tabsLayout.getActivationRevision() === activation,
    });
    if (
      !opened ||
      !usePlugin ||
      !handler ||
      !current() ||
      activeId.value !== id ||
      workspace.value?.id !== workspaceId
    )
      return;
    const previewActivation = tabsLayout.getActivationRevision();
    try {
      await plugins.invokeFileHandlerCommand(handler.pluginId, handler.command, {
        workspaceId,
        fileId: file.id,
        viewAlreadyOpen: true,
      });
    } catch (error) {
      if (
        !current() ||
        tabsLayout.getActivationRevision() !== previewActivation ||
        workspace.value?.id !== workspaceId
      )
        return;
      report(error);
      await openPageTab(target, {
        target,
        current: () => current() && tabsLayout.getActivationRevision() === previewActivation,
      });
    }
  }

  function openAttachmentInNewTab(file: FileEntry) {
    return openAttachment(file, { newTab: true });
  }

  async function openFilesInNewTabsAt(
    ids: readonly string[],
    index: number,
    workspaceId: string,
  ) {
    try {
      await serial(async () => {
        if (workspace.value?.id !== workspaceId) return;
        const files = [...new Set(ids)].map((id) =>
          workspace.value!.files.find((file) => file.id === id),
        );
        if (
          !files.length ||
          files.some(
            (file) =>
              !file ||
              file.kind !== 'file' ||
              !(documentKindForEntry(file) || isDataTableFilePath(file.path)),
          )
        )
          return;
        const moving = new Set(
          files.map((file) => (isDataTableFilePath(file!.path) ? tableTabId(file!.id) : file!.id)),
        );
        const soleBlankId =
          tabIds.value.length === 1 && tabIds.value[0].startsWith('blank:')
            ? tabIds.value[0]
            : undefined;
        const following = tabIds.value
          .slice(Math.max(0, index))
          .filter((id) => !moving.has(id) && id !== soleBlankId);
        for (const file of files) {
          await openInternal(file!);
          if (tabsLayout.active.value?.id === file!.id) recordHelpCompleted('welcome');
          const id = isDataTableFilePath(file!.path) ? tableTabId(file!.id) : file!.id;
          tabsLayout.ensureTabNavigation(id, id);
          const target = following.find((tabId) => tabIds.value.includes(tabId));
          if (target) tabsLayout.moveDocument(id, target, 'before');
          else tabsLayout.placeTab(id, tabIds.value.length);
        }
        if (soleBlankId && tabIds.value.includes(soleBlankId) && tabIds.value.length > 1) {
          tabIds.value = tabIds.value.filter((id) => id !== soleBlankId);
          tabsLayout.removeTabNavigation(soleBlankId);
        }
      });
    } catch (error) {
      report(error);
    }
  }

  async function openPageTab(
    id: string,
    options?: { newTab?: boolean; historyIndex?: number; target?: string; current?: () => boolean },
  ) {
    if (!workspace.value || tabsLayout.isUnavailableTab(id)) return false;
    if (options?.newTab) {
      tabsLayout.activateTab(id);
      tabsLayout.ensureTabNavigation(id, options.target);
      if (options.target) tabsLayout.recordTabNavigation(id, id, undefined, options.target);
      else tabsLayout.touchNavigation();
      return true;
    }
    const workspaceId = workspace.value.id;
    const epoch = assistantBridge.assistantEpoch.value;
    const replaceId = activeId.value;
    const wasOpen = tabIds.value.includes(id);
    try {
      if (!wasOpen && !(await prepareTabReplacement(replaceId))) return false;
      return await serial(async () => {
        if (
          workspace.value?.id !== workspaceId ||
          assistantBridge.assistantEpoch.value !== epoch ||
          (options?.current && (!options.current() || activeId.value !== replaceId))
        )
          return false;
        const targetId = activeId.value === replaceId ? replaceId : undefined;
        tabsLayout.activateTab(id, targetId);
        if (!wasOpen && targetId)
          tabsLayout.recordTabNavigation(targetId, id, options?.historyIndex, options?.target);
        else if (options?.target) {
          tabsLayout.ensureTabNavigation(id, options.target);
          tabsLayout.recordTabNavigation(
            id,
            id,
            targetId === id ? options.historyIndex : undefined,
            options.target,
          );
        } else {
          tabsLayout.ensureTabNavigation(id);
          tabsLayout.touchNavigation();
        }
        return true;
      });
    } catch (error) {
      report(error);
      return false;
    }
  }

  async function openGraphTab(options?: { newTab?: boolean; historyIndex?: number }) {
    await openPageTab(GRAPH_TAB_ID, options);
    if (workspace.value && activeId.value === GRAPH_TAB_ID) recordHelpCompleted('graph');
  }

  async function openDirectory(
    path: string,
    options?: { newTab?: boolean; historyIndex?: number },
  ) {
    if (!workspace.value) return;
    const entry = workspace.value.files.find(
      (file) => file.kind === 'directory' && file.path === path,
    );
    if (path && !entry) return;
    await openPageTab(path ? `directory:${entry!.id}` : 'directory:/', options);
  }

  async function openPluginDetail(
    pluginId: string,
    options?: { newTab?: boolean; historyIndex?: number; sourceId?: string },
  ) {
    const sourceId = options?.sourceId;
    const tabId = sourceId ? pluginCatalogDetailTabId(pluginId, sourceId) : 'plugin:' + pluginId;
    if (sourceId && !tabsLayout.pluginDetailManifest(tabId)) {
      const enabled = plugins.catalogSources.value.some(
        (source) => source.id === sourceId && source.enabled,
      );
      const loaded = plugins.loadedPluginCatalogs.value.some(
        (entry) => entry.source.id === sourceId,
      );
      if (enabled && !loaded) {
        const expectedWorkspace = workspace.value?.id;
        const result = await plugins.loadPluginCatalogSource(sourceId, AbortSignal.timeout(15000));
        if (workspace.value?.id !== expectedWorkspace) return;
        if (result.error) throw new Error(result.error);
      }
    }
    if (tabsLayout.pluginDetailManifest(tabId)) await openPageTab(tabId, options);
  }

  const marketplaceNavigation = ref<{ section: MarketplaceSection; seq: number }>();
  const marketplaceBreadcrumb = shallowRef<MarketplaceBreadcrumbPage[]>([]);
  let marketplaceNavigationSeq = 0;

  function setMarketplaceBreadcrumb(pages: MarketplaceBreadcrumbPage[]) {
    marketplaceBreadcrumb.value = pages;
  }

  function navigateMarketplaceBreadcrumb(id: string) {
    const target = marketplaceBreadcrumb.value.find((page) => page.id === id);
    if (target && !target.current && !target.disabled) target.action?.();
  }

  async function openPluginsTab(options?: {
    newTab?: boolean;
    historyIndex?: number;
    section?: MarketplaceSection;
  }) {
    if (tabsLayout.isUnavailableTab(PLUGINS_TAB_ID)) return;
    if (options?.section) {
      marketplaceNavigation.value = { section: options.section, seq: ++marketplaceNavigationSeq };
    }
    await openPageTab(PLUGINS_TAB_ID, options);
    if (workspace.value && activeId.value === PLUGINS_TAB_ID) recordHelpCompleted('plugins');
  }

  async function readGraphDocument(
    expectedWorkspace: Pick<Workspace, 'id' | 'path'>,
    file: Pick<FileEntry, 'id'> & Partial<Pick<FileEntry, 'path'>>,
  ) {
    // Keep graph reads off the workspace mutation serial queue so scanning
    // large workspaces never stalls document open, save, edit, or rename.
    const assertValid = () => {
      if (
        workspace.value?.id !== expectedWorkspace.id ||
        workspace.value.path !== expectedWorkspace.path
      )
        throw new Error('工作区已切换');
      const entry = fileRegistry.value?.get(file.id);
      if (
        !entry ||
        (file.path !== undefined && entry.path !== file.path) ||
        entry.kind !== 'file' ||
        !isMarkdown(entry.path)
      )
        throw new Error('文档已移动或删除');
      return entry;
    };
    const entry = assertValid();
    const draft = documentIndex.byId.value.get(file.id);
    if (draft) return draft.content;
    const snapshot = await adapter.read(entry.path);
    assertValid();
    return documentIndex.byId.value.get(file.id)?.content ?? snapshot.content;
  }

  function edit(content: string) {
    if (tabsLayout.active.value) editDocument(tabsLayout.active.value.id, content);
  }

  function editDocument(id: string, content: string, options: { origin?: 'local' | 'remote' } = {}) {
    const doc = documentIndex.byId.value.get(id);
    if (!doc || doc.conflict || workspace.value?.readOnly || fileRegistry.value?.get(id)?.readOnly)
      return;
    const before = doc.content;
    doc.content = content;
    if (!doc.creating) doc.error = undefined;
    clearTimeout(saveTimer);
    if (autoSave.value || options.origin === 'remote') {
      saveTimer = setTimeout(() => {
        void flush();
      }, 600);
    }
    if (options.origin !== 'remote')
      helpEdits.record(id, before, content, referenceTargets.value);
  }

  function receiveDocument(
    id: string,
    content: string,
    options: { origin?: 'local' | 'remote' } = {},
  ) {
    const doc = documentIndex.byId.value.get(id);
    if (!doc || doc.conflict || doc.missing) return;
    const before = doc.content;
    doc.content = content;
    clearTimeout(saveTimer);
    if (autoSave.value || options.origin === 'remote') {
      saveTimer = setTimeout(() => {
        void flush();
      }, 600);
    }
    if (options.origin === 'local')
      helpEdits.record(id, before, content, referenceTargets.value);
  }

  function editTableLayout(id: string, tables: TableLayout[]) {
    const doc = documentIndex.byId.value.get(id);
    if (!doc?.tableLayout || doc.conflict || doc.missing || workspace.value?.readOnly) return;
    doc.tableLayout.file = {
      ...doc.tableLayout.file,
      tables: JSON.parse(JSON.stringify(tables)),
    };
    doc.tableLayout.error = undefined;
    clearTimeout(saveTimer);
    if (autoSave.value) {
      saveTimer = setTimeout(() => {
        void flush();
      }, 300);
    }
  }

  // An unresolved conflict freezes the original tab, but the copy is an ordinary
  // editable file. Never discard the frozen draft on the strength of its path.
  async function preserveConflictCopy(doc: OpenDocument) {
    const conflict = doc.conflict;
    if (!conflict) return;
    const path = conflict.copyPath;
    let stored: string | undefined;
    try {
      stored = (await adapter.read(path)).content;
    } catch (error) {
      // A transient read failure must not create a new copy on each autosave.
      workspace.value = await adapter.refresh();
      if (fileRegistry.value?.at(path)) throw error;
    }
    const entry = fileRegistry.value?.at(path);
    const opened = entry && documentIndex.byId.value.get(entry.id);
    if (stored === doc.content && (!opened || opened.content === doc.content)) return;

    const copyPath = conflictCopyPath(doc.path);
    const draft = doc.content;
    await adapter.create(copyPath, draft);
    doc.conflict = { ...conflict, copyPath };
    workspace.value = await adapter.refresh();
    if ((await adapter.read(copyPath)).content !== doc.content)
      throw new Error('冲突副本已再次变化，已保留当前草稿，请重试。');
  }

  async function flush(): Promise<boolean> {
    await fileMutations.flush();
    return flushDocuments();
  }

  async function flushDocuments(): Promise<boolean> {
    await fileOps.awaitCreationChain();
    try {
      await assistantBridge.suggestionPersistence.value?.flush();
    } catch (error) {
      report(error);
      return false;
    }
    clearTimeout(saveTimer);
    const saved = await serial(async () => {
      const tablesSaved = await dataTables.persistAll();
      for (const doc of documents.value) {
        await saveInternal(doc);
        await saveTableLayout(doc);
      }
      // A later tab may itself have just saved edits to the conflict copy.
      try {
        for (const doc of documents.value)
          if (doc.conflict) await preserveConflictCopy(doc);
      } catch (error) {
        report(error);
        return false;
      }
      return (
        tablesSaved &&
        documents.value.every((doc) => (!dirty(doc) || !!doc.conflict) && !layoutPending(doc))
      );
    });
    await journal.flush();
    return saved;
  }

  async function close(id: string) {
    if (tabsLayout.isSoleMainBlankTab(id)) {
      activeId.value = id;
      return;
    }
    if (isTableTab(id) && !(await flush())) {
      report('数据表尚有未保存的修改，请先处理保存错误。');
      return;
    }
    const pane = tabsLayout.panes.value.find((pane) => pane.tabs.includes(id));
    const nextTab = () => {
      const candidate = tabsLayout.panes.value
        .find((item) => item.id === pane?.id)
        ?.tabs.find((tabId) => tabId !== id && tabIds.value.includes(tabId));
      return candidate ?? tabIds.value.find((tabId) => tabId !== id) ?? '';
    };
    if (tabsLayout.isUtilityTab(id)) {
      tabIds.value = tabIds.value.filter((tabId) => tabId !== id);
      tabsLayout.removeTabAlias(id);
      tabsLayout.removeTabNavigation(id);
      if (activeId.value === id) activeId.value = nextTab();
      tabsLayout.ensureMainWindowHasTab();
      return;
    }
    if (!(await flush())) {
      report('此文档尚有未保存的修改或建议，请先处理保存错误。');
      return;
    }
    try {
      await hooks.beforeCloseDocument?.(tabsLayout.tabTarget(id));
    } catch (error) {
      report(error);
      return;
    }
    const target = tabsLayout.tabTarget(id);
    const doc = documentIndex.byId.value.get(target);
    if (doc?.conflict) {
      try {
        // The close hook runs after flush and can change or remove the copy.
        await serial(() => preserveConflictCopy(doc));
      } catch (error) {
        report(error);
        return;
      }
    }
    if (doc && ((dirty(doc) && !doc.conflict) || layoutPending(doc))) {
      report('此文档尚未保存，请先另存副本或解决保存错误。');
      return;
    }
    tabIds.value = tabIds.value.filter((tabId) => tabId !== id);
    tabsLayout.removeTabAlias(id);
    tabsLayout.removeTabNavigation(id);
    if (!tabIds.value.some((tabId) => tabsLayout.tabTarget(tabId) === target))
      documents.value = documents.value.filter((d) => d.id !== target);
    if (activeId.value === id) activeId.value = nextTab();
    tabsLayout.ensureMainWindowHasTab();
  }

  async function resolveConflict(doc: OpenDocument, openCopy: boolean) {
    await serial(async () => {
      if (!doc.conflict) return;
      const latest = await adapter.read(doc.path);
      if (openCopy) workspace.value = await adapter.refresh();
      await preserveConflictCopy(doc);
      if (openCopy) {
        const file = fileRegistry.value?.at(doc.conflict.copyPath);
        if (!file) throw new Error('无法打开冲突副本，已保留当前草稿。');
        await openInternal(file);
        tabsLayout.ensureTabNavigation(file.id, file.id);
        tabsLayout.touchNavigation();
        if (documentIndex.byId.value.get(file.id)?.content !== doc.content ||
            (await adapter.read(file.path)).content !== doc.content)
          throw new Error('冲突副本已变化，已保留当前草稿，请重试。');
      }
      doc.base = latest;
      doc.content = latest.content;
      doc.conflict = undefined;
      doc.missing = false;
      doc.error = undefined;
    }).catch(report);
  }

  async function applyConflictResolution(doc: OpenDocument, mergedContent: string): Promise<boolean> {
    try {
      const saved = await serial(async () => {
        if (!doc.conflict) return false;
        const expectedHash = doc.conflict.disk.hash;
        const previousDisk = doc.conflict.disk.content;
        doc.saving = true;
        try {
          await preserveConflictCopy(doc);
          const result = await adapter.write(doc.path, mergedContent, expectedHash);
          if (result.status === 'saved') {
            invalidate(doc.id);
            // The external write may have raced the conditional save. If
            // preservation now fails, keep the draft and the new disk hash.
            try {
              await preserveConflictCopy(doc);
            } catch (error) {
              doc.conflict.disk = result.snapshot;
              throw new Error(`合并已写入原文件，但无法确认冲突副本，已保留当前草稿：${String(error)}`);
            }
            doc.base = result.snapshot;
            doc.content = result.snapshot.content;
            doc.conflict = undefined;
            doc.missing = false;
            doc.error = undefined;
            activity('冲突已合并保存', doc.path, 'save', {
              before: previousDisk,
              after: result.snapshot.content,
            });
            return true;
          }
          if (result.status === 'conflict') {
            doc.conflict = { ...doc.conflict, disk: result.snapshot };
            report('磁盘文件在合并期间再次发生变化，已更新外部版本，请重新确认合并结果。');
            return false;
          }
          await preserveConflictCopy(doc);
          doc.missing = true;
          doc.conflict = undefined;
          doc.content = mergedContent;
          doc.error = '文件已在外部删除，请另存副本';
          return false;
        } finally {
          doc.saving = false;
        }
      });
      await journal.flush();
      return saved;
    } catch (error) {
      report(error);
      return false;
    }
  }

  function clearSaveTimer() {
    clearTimeout(saveTimer);
  }

  return {
    dataTableFileId,
    openDataTable,
    createDataTable,
    renameDataTable,
    hydrateDocumentLayout,
    saveTableLayout,
    readOpenDocument,
    openInternal,
    prefetchFile,
    hasMarkdownFileHandler,
    openFile,
    openFileInNewTab,
    openAttachment,
    openAttachmentInNewTab,
    openFilesInNewTabsAt,
    openPageTab,
    openGraphTab,
    openDirectory,
    openPluginDetail,
    openPluginsTab,
    marketplaceNavigation,
    marketplaceBreadcrumb,
    setMarketplaceBreadcrumb,
    navigateMarketplaceBreadcrumb,
    readGraphDocument,
    edit,
    editDocument,
    receiveDocument,
    editTableLayout,
    flush,
    flushDocuments,
    close,
    resolveConflict,
    applyConflictResolution,
    clearSaveTimer,
  };
}
