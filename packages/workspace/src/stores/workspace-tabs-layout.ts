import { computed, ref, shallowRef, watch, type Ref } from 'vue';
import { parsePluginCatalogDetailTabId } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import {
  dataTableName,
  FileRegistry,
  isMarkdown,
  type FileEntry,
  type Workspace,
  type WorkspaceLayout,
} from '@tano.page/protocol';
import { CALENDAR_TAB_ID } from './workspace-types';
import { isTableTab, tableFileId, tableTabId, type WorkspaceDataTableHost } from '@tano.page/workbench/stores/ports/workspace-data-table-port';
import { GRAPH_TAB_ID } from '../documents/document-graph';
import type { useDocumentIndex } from '../documents/document-index';
import { documentDirty as dirty, type OpenDocument } from '../documents/document-session';
import { recordHelpCompleted } from '@tano.page/workbench/help/help-checklist';
import { t } from '@tano.page/workbench/i18n';
import { dockLayout, layoutPanes, reconcileLayout, type PaneDrop } from '@tano.page/workbench/shell-workbench';
import type { WorkbenchViewTab } from '@tano.page/workbench/runtime';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { useTabNavigation } from '@tano.page/workbench/shell-workbench';
import {
  closeWindowLayout,
  moveTabToNewWindow,
  moveWindowTab,
  newWindowLayout,
  type WindowLayouts,
} from '@tano.page/workbench/shell-workbench';
import {
  PLUGINS_TAB_ID,
  type InstalledObjectPlugin,
  type PluginWorkbenchView,
} from '@tano.page/workbench/stores/ports/workspace-plugins-port';
import type { DocumentTab } from './workspace-types';

export interface WorkspaceTabsLayoutDeps {
  workspace: Ref<Workspace | null>;
  fileRegistry: Ref<FileRegistry | null>;
  documents: Ref<OpenDocument[]>;
  documentIndex: ReturnType<typeof useDocumentIndex>;
  dataTables: WorkspaceDataTableHost;
  installedPlugins: Ref<InstalledObjectPlugin[]>;
  pluginViews: Ref<PluginWorkbenchView[]>;
  isPluginPreviewTab: (tabId: string) => boolean;
  findPluginCatalogManifest: (tabId: string) => InstalledObjectPlugin['manifest'] | undefined;
  pluginCatalogDetailTabIds: () => string[];
  isCatalogSourceEnabled?: (sourceId: string) => boolean;
  activePluginSidebar: Ref<string>;
  workspaceLoading: Ref<{
    files: boolean;
    session: boolean;
    settings: boolean;
    tables: boolean;
    plugins: boolean;
    objects: boolean;
    relations: boolean;
    capabilities: boolean;
  }>;
  restoringDocuments: Ref<Record<string, string>>;
  tabIds: Ref<string[]>;
  tabAliases: Ref<Map<string, string>>;
  activeId: Ref<string>;
  busy: Ref<boolean>;
  displayPath: (file: Pick<FileEntry, 'id' | 'path'>) => string;
  layoutPending: (doc: OpenDocument) => boolean;
  flush: () => Promise<boolean>;
  close: (id: string) => Promise<void>;
  openAttachment: (
    file: FileEntry,
    options?: { newTab?: boolean; historyIndex?: number },
  ) => Promise<void>;
  openPageTab: (
    id: string,
    options?: { newTab?: boolean; historyIndex?: number; target?: string; current?: () => boolean },
  ) => Promise<boolean>;
  openFile: (file: FileEntry, options?: { historyIndex?: number }) => Promise<void>;
}

export function createWorkspaceTabsLayout(deps: WorkspaceTabsLayoutDeps) {
  const contributions = useWorkbenchContributions();

  function isUnavailableTab(tabId: string) {
    return !!(contributions.unavailableTabOwner({ tabId }) || contributions.unavailableFileOwner({ tabId }));
  }
  const {
    workspace,
    fileRegistry,
    documents,
    documentIndex,
    dataTables,
    installedPlugins,
    pluginViews,
    isPluginPreviewTab: checkPluginPreviewTab,
    findPluginCatalogManifest,
    pluginCatalogDetailTabIds,
    isCatalogSourceEnabled,
    activePluginSidebar,
    workspaceLoading,
    restoringDocuments,
    tabIds,
    tabAliases,
    activeId,
    busy,
    displayPath,
    layoutPending,
    flush,
    close,
    openAttachment,
    openPageTab,
    openFile,
  } = deps;

  const views = shallowRef<ReadonlyMap<string, WorkbenchViewTab>>(new Map());
  const withdrawnViews = shallowRef<ReadonlyMap<string, WorkbenchViewTab>>(new Map());
  const isDirectoryTab = (id: string) => id.startsWith('directory:');
  function directoryForTab(id: string) {
    if (!isDirectoryTab(id)) return undefined;
    if (id === 'directory:/') return { path: '', name: workspace.value?.name ?? '', missing: false };
    const entry = workspace.value?.files.find(
      (file) => file.id === id.slice('directory:'.length) && file.kind === 'directory',
    );
    return {
      path: entry?.path ?? '',
      name: entry?.name ?? '文件夹不可用',
      missing: entry?.kind !== 'directory',
    };
  }
  const pluginDetailManifest = (id: string) =>
    id.startsWith('plugin:')
      ? (installedPlugins.value.find((item) => `plugin:${item.manifest.id}` === id)?.manifest ??
        findPluginCatalogManifest(id))
      : undefined;
  const attachmentForTab = (id: string) =>
    id.startsWith('attachment:') ? fileRegistry.value?.get(id.slice('attachment:'.length)) : undefined;
  const isNavigationPage = (id: string) =>
    (isDirectoryTab(id) && !directoryForTab(id)?.missing) ||
    !!pluginDetailManifest(id) ||
    id === GRAPH_TAB_ID ||
    id === PLUGINS_TAB_ID ||
    isTableTab(id) ||
    id.startsWith('attachment:') ||
    checkPluginPreviewTab(id);
  const isBuiltinTab = (id: string) =>
    isDirectoryTab(id) ||
    id.startsWith('blank:') ||
    id.startsWith('attachment:') ||
    !!pluginDetailManifest(id) ||
    id === GRAPH_TAB_ID ||
    id === PLUGINS_TAB_ID ||
    id === CALENDAR_TAB_ID ||
    isTableTab(id);
  function resolveDynamicViewTab(id: string): WorkbenchViewTab | undefined {
    const view = contributions.resolveTabView({ tabId: id });
    if (!view) return undefined;
    const meta = view.resolveTab?.(id) ?? view.tab;
    if (!meta) return undefined;
    return { id, ...meta };
  }
  const isUtilityTab = (id: string) =>
    isBuiltinTab(id) ||
    views.value.has(id) ||
    withdrawnViews.value.has(id) ||
    pluginViews.value.some((view) => view.key === id && view.location === 'tab') ||
    !!contributions.resolveTabView({ tabId: id });

  let activationRevision = 0;
  const recentOpened = ref<Record<string, number>>({});
  const pendingBlankFocusId = ref('');

  function recentOpenedStorageKey(workspaceId: string) {
    return `tano.recentOpened.${workspaceId}`;
  }

  function loadRecentOpened(workspaceId: string | undefined) {
    if (!workspaceId || typeof localStorage === 'undefined') {
      recentOpened.value = {};
      return;
    }
    try {
      const raw = localStorage.getItem(recentOpenedStorageKey(workspaceId));
      if (!raw) {
        recentOpened.value = {};
        return;
      }
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        recentOpened.value = {};
        return;
      }
      const cleaned: Record<string, number> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
          cleaned[key] = value;
        }
      }
      recentOpened.value = cleaned;
    } catch {
      recentOpened.value = {};
    }
  }

  function persistRecentOpened(workspaceId: string, map: Record<string, number>) {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(recentOpenedStorageKey(workspaceId), JSON.stringify(map));
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  }

  function recordRecentOpened(tabId: string) {
    const wsId = workspace.value?.id;
    if (!wsId || !tabId) return;
    const target = tabTarget(tabId);
    let fileId = '';
    if (isTableTab(target)) {
      fileId = tableFileId(target);
    } else if (!isUtilityTab(target)) {
      fileId = target;
    }
    if (!fileId) return;
    const next: Record<string, number> = { ...recentOpened.value, [fileId]: Date.now() };
    const entries = Object.entries(next);
    if (entries.length > 50) {
      entries.sort((a, b) => b[1] - a[1]);
      recentOpened.value = Object.fromEntries(entries.slice(0, 50));
    } else {
      recentOpened.value = next;
    }
    persistRecentOpened(wsId, recentOpened.value);
  }

  watch(
    () => workspace.value?.id,
    (wsId) => {
      loadRecentOpened(wsId);
      pendingBlankFocusId.value = '';
    },
    { immediate: true, flush: 'sync' },
  );

  watch(
    activeId,
    (id) => {
      activationRevision++;
      if (id) recordRecentOpened(id);
    },
    { flush: 'sync' },
  );

  const tabTarget = (id: string) => tabAliases.value.get(id) ?? id;
  function tabDetachBlockedMessage(id: string) {
    const target = tabTarget(id);
    const view = views.value.get(target) ?? withdrawnViews.value.get(target) ?? resolveDynamicViewTab(target);
    return view?.detachable === false ? view.detachBlockedMessage ?? t('此标签页不支持拆分窗口。') : undefined;
  }
  function newTabAlias(target: string) {
    const id = isTableTab(target)
      ? `${target}:${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
      : `tab:${crypto.randomUUID()}`;
    tabAliases.value = new Map(tabAliases.value).set(id, target);
    return id;
  }
  function removeTabAlias(id: string) {
    if (!tabAliases.value.has(id)) return;
    const next = new Map(tabAliases.value);
    next.delete(id);
    tabAliases.value = next;
  }

  function registerViews(definitions: readonly WorkbenchViewTab[], { preserveOpen = false } = {}) {
    const next = new Map<string, WorkbenchViewTab>();
    for (const { id, label, icon, scope, detachable, detachBlockedMessage } of definitions) {
      if (!/^view:[a-z][a-z0-9-]*$/.test(id) || isBuiltinTab(id) || next.has(id) || !label.trim())
        throw new Error(t('无效或重复的扩展视图：{0}', [id]));
      next.set(id, { id, label, icon, scope, detachable, detachBlockedMessage });
    }
    const withdrawn = new Map<string, WorkbenchViewTab>();
    for (const id of tabIds.value) {
      const previous = views.value.get(id) ?? withdrawnViews.value.get(id);
      if (previous && !next.has(id)) withdrawn.set(id, previous);
    }
    if (!preserveOpen && withdrawn.size) throw new Error('请先关闭扩展标签页，再移除视图');
    withdrawnViews.value = withdrawn;
    views.value = next;
  }

  // Split & multi-window pane layouts
  const windowLayouts = ref<WindowLayouts>({ main: newWindowLayout() });
  const layout = computed({
    get: () => windowLayouts.value.main.layout,
    set: (value: WorkspaceLayout) => {
      windowLayouts.value.main.layout = value;
    },
  });
  const panes = computed(() =>
    Object.values(windowLayouts.value).flatMap((state) => layoutPanes(state.layout)),
  );
  const activePaneId = ref(layout.value.id);
  watch(
    activePaneId,
    (id) => {
      const owner = Object.values(windowLayouts.value).find((state) =>
        layoutPanes(state.layout).some((pane) => pane.id === id),
      );
      if (owner) owner.activePaneId = id;
    },
    { flush: 'sync' },
  );
  const paneDrop = ref<PaneDrop>();
  const paneDropTabId = ref('');
  // Presentation only: keep the real tab/session until its new window is ready.
  const detachingTabId = ref('');
  let changingLayout = false;

  watch(
    () => [...tabIds.value],
    (ids, previous) => {
      if (changingLayout) return;
      const owner =
        Object.entries(windowLayouts.value).find(([, state]) =>
          layoutPanes(state.layout).some((pane) => pane.id === activePaneId.value),
        )?.[0] ?? 'main';
      const owned = new Set(panes.value.flatMap((pane) => pane.tabs));
      const additions = ids.filter((id) => !owned.has(id));
      const next: WindowLayouts = {};
      for (const [id, state] of Object.entries(windowLayouts.value)) {
        const priorTabs = layoutPanes(state.layout).flatMap((pane) => pane.tabs);
        const remaining = ids.filter(
          (tab) => priorTabs.includes(tab) || (id === owner && additions.includes(tab)),
        );
        if (id !== 'main' && !remaining.length) continue;
        const updated = reconcileLayout(
          state.layout,
          remaining,
          previous.filter((tab) => priorTabs.includes(tab)),
          state.activePaneId,
        );
        next[id] = {
          layout: updated,
          activePaneId: layoutPanes(updated).some((pane) => pane.id === state.activePaneId)
            ? state.activePaneId
            : layoutPanes(updated)[0].id,
        };
      }
      windowLayouts.value = next;
      if (!panes.value.some((pane) => pane.id === activePaneId.value))
        activePaneId.value = panes.value[0].id;
    },
    { flush: 'sync' },
  );

  watch(
    activeId,
    (id) => {
      const pane = panes.value.find((pane) => pane.tabs.includes(id));
      if (pane) {
        pane.activeId = id;
        activePaneId.value = pane.id;
        const owner = Object.values(windowLayouts.value).find((state) =>
          layoutPanes(state.layout).some((item) => item.id === pane.id),
        );
        if (owner) owner.activePaneId = pane.id;
      }
    },
    { flush: 'sync' },
  );

  function focusPane(id: string) {
    const pane = panes.value.find((pane) => pane.id === id);
    if (!pane) return;
    activePaneId.value = pane.id;
    const owner = Object.values(windowLayouts.value).find((state) =>
      layoutPanes(state.layout).some((item) => item.id === id),
    );
    if (owner) owner.activePaneId = id;
    activeId.value = pane.activeId;
  }

  function applyWindowLayouts(next: WindowLayouts, selected: string) {
    changingLayout = true;
    try {
      windowLayouts.value = next;
      tabIds.value = panes.value.flatMap((pane) => pane.tabs);
      const pane = panes.value.find((pane) => pane.tabs.includes(selected));
      if (pane) {
        activeId.value = selected;
        focusPane(pane.id);
      }
    } finally {
      changingLayout = false;
    }
  }

  function dockTab(id: string, drop: PaneDrop) {
    const owner = Object.entries(windowLayouts.value).find(([, state]) =>
      layoutPanes(state.layout).some((pane) => pane.id === drop.paneId),
    )?.[0];
    const source = Object.entries(windowLayouts.value).find(([, state]) =>
      layoutPanes(state.layout).some((pane) => pane.tabs.includes(id)),
    )?.[0];
    if (owner && owner !== 'main' && owner !== source && tabDetachBlockedMessage(id)) {
      paneDrop.value = undefined;
      return;
    }
    if (owner && (owner !== 'main' || source !== 'main')) {
      applyWindowLayouts(moveWindowTab(windowLayouts.value, id, owner, drop), id);
      paneDrop.value = undefined;
      return;
    }
    const before = layout.value;
    const priorActive = activeId.value;
    const origin = panes.value.find((pane) => pane.tabs.includes(id));
    const next = dockLayout(layout.value, id, drop);
    paneDrop.value = undefined;
    if (next === layout.value) return;
    changingLayout = true;
    layout.value = next;
    tabIds.value = panes.value.flatMap((pane) => pane.tabs);
    const pane = panes.value.find((pane) => pane.tabs.includes(id))!;
    activePaneId.value = pane.id;
    activeId.value = id;
    changingLayout = false;
    const applied = JSON.stringify(layout.value);
    if (layoutPanes(before).length < panes.value.length) recordHelpCompleted('split-view');
    // A receiving window can undo a move if the source fails to close. Never
    // overwrite layout changes made by the user while that acknowledgement ran.
    return () => {
      if (JSON.stringify(layout.value) !== applied) {
        if (origin && panes.value.some((pane) => pane.id === origin.id))
          dockTab(id, { paneId: origin.id, side: 'center', index: origin.tabs.indexOf(id) });
        return;
      }
      changingLayout = true;
      layout.value = before;
      tabIds.value = panes.value.flatMap((pane) => pane.tabs);
      activeId.value = priorActive;
      activePaneId.value =
        panes.value.find((pane) => pane.tabs.includes(priorActive))?.id ?? panes.value[0].id;
      changingLayout = false;
    };
  }

  function resizeSplit(id: string, ratio: number) {
    if (!Number.isFinite(ratio)) return;
    function resize(node: WorkspaceLayout): void {
      if (node.kind !== 'split') return;
      if (node.id === id) node.ratio = Math.max(0.1, Math.min(0.9, ratio));
      else {
        resize(node.first);
        resize(node.second);
      }
    }
    for (const state of Object.values(windowLayouts.value)) resize(state.layout);
  }

  function moveTabToWindow(id: string, targetId: string, drop: PaneDrop) {
    if (targetId !== 'main' && tabDetachBlockedMessage(id)) return;
    applyWindowLayouts(moveWindowTab(windowLayouts.value, id, targetId, drop), id);
    if (targetId !== 'main') ensureMainWindowHasTab({ focus: false });
  }

  function moveTabToAuxiliaryWindow(id: string, windowId: string) {
    if (tabDetachBlockedMessage(id)) return;
    applyWindowLayouts(moveTabToNewWindow(windowLayouts.value, id, windowId), id);
    ensureMainWindowHasTab({ focus: false });
  }

  async function closeAuxiliaryWindow(id: string) {
    if (id === 'main') return false;
    const state = windowLayouts.value[id];
    if (!state) return true;
    if (!(await flush())) return false;
    for (const tab of layoutPanes(state.layout).flatMap((pane) => pane.tabs)) {
      await close(tab);
      if (tabIds.value.includes(tab)) return false;
    }
    windowLayouts.value = closeWindowLayout(windowLayouts.value, id);
    return true;
  }

  // Tab navigation history
  const {
    ensure: ensureTabNavigation,
    reset: resetTabNavigation,
    record: recordTabNavigation,
    remove: removeTabNavigation,
    touch: touchNavigation,
    canNavigate: canNavigateHistory,
    navigate: navigateHistory,
    canGoBack,
    canGoForward,
  } = useTabNavigation({
    activeId: () => activeId.value,
    busy: () => busy.value,
    available: (id) => {
      if (id.startsWith('attachment:')) return !!attachmentForTab(id);
      if (checkPluginPreviewTab(id))
        return pluginViews.value.some((view) => view.key === id);
      const file = fileRegistry.value?.get(id);
      return (
        isNavigationPage(id) ||
        pluginViews.value.some((view) => view.key === id && view.location === 'tab') ||
        tabIds.value.includes(id) ||
        !!(file && file.kind === 'file' && isMarkdown(file.path))
      );
    },
    focusPane: (id) => {
      if (!panes.value.some((pane) => pane.id === id)) return false;
      focusPane(id);
      return true;
    },
    open: async (id, historyIndex) => {
      const attachment = attachmentForTab(id);
      if (attachment) await openAttachment(attachment, { historyIndex });
      else if (
        isNavigationPage(id) ||
        pluginViews.value.some((view) => view.key === id && view.location === 'tab')
      )
        await openPageTab(id, { historyIndex });
      else {
        const file = fileRegistry.value?.get(id);
        if (file) await openFile(file, { historyIndex });
      }
    },
  });
  watch(() => workspace.value?.id, resetTabNavigation, { flush: 'sync' });

  // Prune tabs whose backing plugin/workspace view disappeared
  watch(installedPlugins, (items, previous) => {
    if (workspaceLoading.value.plugins) return;
    const removed = new Set(
      previous
        .filter((item) => !items.some((next) => next.manifest.id === item.manifest.id))
        .map((item) => `plugin:${item.manifest.id}`),
    );
    for (const id of removed) {
      removeTabNavigation(id);
    }
    tabIds.value = tabIds.value.filter((id) => !removed.has(tabTarget(id)));
    if (removed.has(tabTarget(activeId.value))) activeId.value = tabIds.value[0] ?? '';
    ensureMainWindowHasTab();
  });
  const isEnabledRemoteCatalogTab = (id: string) => {
    const remote = parsePluginCatalogDetailTabId(id);
    return Boolean(remote && isCatalogSourceEnabled?.(remote.sourceId));
  };
  watch(pluginViews, (definitions) => {
    if (workspaceLoading.value.plugins) return;
    const keys = new Set([
      ...definitions.filter((view) => view.location === 'tab').map((view) => view.key),
      ...installedPlugins.value.map((item) => `plugin:${item.manifest.id}`),
      ...pluginCatalogDetailTabIds(),
    ]);
    const remaining = tabIds.value.filter(
      (id) => !id.startsWith('plugin:') || keys.has(id) || isEnabledRemoteCatalogTab(id),
    );
    if (remaining.length !== tabIds.value.length) {
      for (const id of tabIds.value) if (!remaining.includes(id)) removeTabNavigation(id);
      tabIds.value = remaining;
    }
    if (
      activeId.value.startsWith('plugin:') &&
      !keys.has(activeId.value) &&
      !isEnabledRemoteCatalogTab(activeId.value)
    )
      activeId.value = tabIds.value[0] ?? '';
    ensureMainWindowHasTab();
    if (!definitions.some((view) => view.location === 'sidebar' && view.key === activePluginSidebar.value))
      activePluginSidebar.value = '';
  });
  const active = computed(() => documentIndex.byId.value.get(tabTarget(activeId.value)));
  const tabs = computed<DocumentTab[]>(() =>
    tabIds.value.map((id) => {
      const targetId = tabTarget(id);
      const document = documentIndex.byId.value.get(targetId);
      const pendingPath = restoringDocuments.value[targetId];
      const attachmentPreview = id.startsWith('attachment:');
      const attachment = attachmentForTab(id);
      const table = dataTables.records.value.find(
        (record) => tableTabId(record.fileId) === targetId,
      );
      const tableFile = isTableTab(targetId)
        ? fileRegistry.value?.get(tableFileId(targetId))
        : undefined;
      const tablePath = tableFile ? displayPath(tableFile) : table?.path;
      const directory = directoryForTab(targetId);
      return {
        id,
        pluginDetail: pluginDetailManifest(targetId),
        directory,
        path: directory
          ? directory.path
          : document
            ? displayPath(document)
            : (pendingPath ??
              (attachment
                ? displayPath(attachment)
                : tableFile
                  ? displayPath(tableFile)
                  : (tablePath ?? (attachmentPreview ? '附件不可用' : '')))),
        blank: id.startsWith('blank:'),
        graph: id === GRAPH_TAB_ID,
        plugins: id === PLUGINS_TAB_ID,
        calendar: id === CALENDAR_TAB_ID,
        view: views.value.get(id) ?? withdrawnViews.value.get(id) ?? resolveDynamicViewTab(id),
        pluginView: pluginViews.value.find((view) => view.key === id && view.location === 'tab'),
        document,
        file: tableFile ?? attachment ?? fileRegistry.value?.get(targetId),
        attachmentPreview,
        attachment,
        ...(isTableTab(targetId)
          ? {
              dataTable: {
                name: tablePath ? dataTableName(tablePath) : '数据表不可用',
                dirty: !!table && dataTables.dirty(table),
                icon: table?.draft.icon,
              },
            }
          : {}),
      };
    }),
  );

  function activateTab(id: string, replaceId?: string, doc?: OpenDocument) {
    if (tabIds.value.includes(id)) {
      const sourcePane = panes.value.find((pane) => pane.tabs.includes(id));
      const targetPane = panes.value.find((pane) => pane.tabs.includes(replaceId ?? ''));
      if (sourcePane && targetPane && sourcePane.id !== targetPane.id) {
        activeId.value = id;
        return;
      }
      const sourceIndex = tabIds.value.indexOf(id);
      const targetIndex = replaceId ? tabIds.value.indexOf(replaceId) : -1;
      if (sourceIndex >= 0 && targetIndex >= 0 && sourceIndex !== targetIndex) {
        const reordered = [...tabIds.value];
        if (replaceId?.startsWith('blank:')) {
          reordered[targetIndex] = id;
          reordered.splice(sourceIndex, 1);
        } else {
          [reordered[targetIndex], reordered[sourceIndex]] = [
            reordered[sourceIndex],
            reordered[targetIndex],
          ];
        }
        const byId = new Map(documents.value.map((entry) => [entry.id, entry]));
        const ordered = reordered
          .map(tabTarget)
          .filter((tabId, index, all) => all.indexOf(tabId) === index)
          .map((tabId) => byId.get(tabId))
          .filter((entry): entry is OpenDocument => !!entry);
        documents.value = [...ordered, ...documents.value.filter((entry) => !ordered.includes(entry))];
        tabIds.value = reordered;
      }
    } else {
      const replaceIndex = replaceId ? tabIds.value.indexOf(replaceId) : -1;
      if (replaceIndex >= 0) {
        const oldDocumentIndex = documents.value.findIndex((entry) => entry.id === replaceId);
        const oldDocument = documents.value[oldDocumentIndex];
        if (
          oldDocument &&
          (dirty(oldDocument) ||
            layoutPending(oldDocument) ||
            oldDocument.conflict ||
            oldDocument.missing)
        )
          throw new Error('当前文档仍有未保存的修改或冲突，标签页未被替换。');
        if (doc) {
          const insertIndex = tabIds.value
            .slice(0, replaceIndex)
            .filter((tabId) => !isUtilityTab(tabId)).length;
          if (oldDocumentIndex >= 0) documents.value.splice(oldDocumentIndex, 1, doc);
          else documents.value.splice(insertIndex, 0, doc);
        } else if (oldDocumentIndex >= 0) documents.value.splice(oldDocumentIndex, 1);
        tabIds.value.splice(replaceIndex, 1, id);
      } else {
        if (doc) documents.value.push(doc);
        tabIds.value.push(id);
      }
    }
    activeId.value = id;
  }

  function moveDocument(id: string, targetId: string, side: 'before' | 'after') {
    if (id === targetId) return;
    if (!tabIds.value.includes(id) || !tabIds.value.includes(targetId)) return;
    const reordered = tabIds.value.filter((tabId) => tabId !== id);
    const targetIndex = reordered.indexOf(targetId);
    reordered.splice(targetIndex + (side === 'after' ? 1 : 0), 0, id);
    if (reordered.every((tabId, index) => tabId === tabIds.value[index])) return;
    const byId = new Map(documents.value.map((doc) => [doc.id, doc]));
    const ordered = reordered
      .map(tabTarget)
      .filter((tabId, index, all) => all.indexOf(tabId) === index)
      .map((tabId) => byId.get(tabId))
      .filter((doc): doc is OpenDocument => !!doc);
    documents.value = [...ordered, ...documents.value.filter((doc) => !ordered.includes(doc))];
    tabIds.value = reordered;
  }

  function placeTab(id: string, index: number) {
    if (!tabIds.value.includes(id)) return;
    const reordered = tabIds.value.filter((tabId) => tabId !== id);
    reordered.splice(Math.max(0, Math.min(index, reordered.length)), 0, id);
    if (reordered.every((tabId, position) => tabId === tabIds.value[position])) return;
    const byId = new Map(documents.value.map((doc) => [doc.id, doc]));
    const ordered = reordered
      .map(tabTarget)
      .filter((tabId, idx, all) => all.indexOf(tabId) === idx)
      .map((tabId) => byId.get(tabId))
      .filter((doc): doc is OpenDocument => !!doc);
    documents.value = [...ordered, ...documents.value.filter((doc) => !ordered.includes(doc))];
    tabIds.value = reordered;
  }

  function mainWindowTabIds() {
    return layoutPanes(windowLayouts.value.main.layout).flatMap((pane) => pane.tabs);
  }

  function isSoleMainBlankTab(id: string) {
    if (!id.startsWith('blank:')) return false;
    const mainTabs = mainWindowTabIds();
    return mainTabs.length === 1 && mainTabs[0] === id;
  }

  function createBlankTabInternal(autoFocus: boolean) {
    if (!workspace.value) return;
    const id = `blank:${crypto.randomUUID()}`;
    if (autoFocus) pendingBlankFocusId.value = id;
    tabIds.value.push(id);
    activeId.value = id;
    ensureTabNavigation(id, id);
    touchNavigation();
    return id;
  }

  function ensureMainWindowHasTab(options?: { focus?: boolean; autoFocus?: boolean }) {
    if (!workspace.value) return;
    if (mainWindowTabIds().length > 0) return;
    const focus = options?.focus ?? true;
    const previousActiveId = activeId.value;
    const previousActivePaneId = activePaneId.value;
    const mainPaneId = windowLayouts.value.main.activePaneId;
    if (activePaneId.value !== mainPaneId) activePaneId.value = mainPaneId;
    const id = createBlankTabInternal(options?.autoFocus ?? focus);
    if (!focus && id && previousActiveId && tabIds.value.includes(previousActiveId)) {
      activePaneId.value = previousActivePaneId;
      activeId.value = previousActiveId;
    }
    return id;
  }

  function consumeBlankTabFocus(tabId?: string) {
    if (!pendingBlankFocusId.value) return false;
    if (tabId && pendingBlankFocusId.value !== tabId) return false;
    pendingBlankFocusId.value = '';
    return true;
  }

  function createBlankTab() {
    return createBlankTabInternal(true);
  }

  function openCalendarTab() {
    if (!workspace.value) return;
    if (!tabIds.value.includes(CALENDAR_TAB_ID)) tabIds.value.push(CALENDAR_TAB_ID);
    activeId.value = CALENDAR_TAB_ID;
    ensureTabNavigation(CALENDAR_TAB_ID);
    touchNavigation();
  }

  function openViewTab(id: string) {
    if (!views.value.has(id)) throw new Error(t('扩展视图未注册：{0}', [id]));
    if (!workspace.value && views.value.get(id)?.scope !== 'account') return;
    if (!tabIds.value.includes(id)) {
      if (tabDetachBlockedMessage(id)) focusPane(windowLayouts.value.main.activePaneId);
      tabIds.value.push(id);
    }
    activeId.value = id;
    ensureTabNavigation(id);
    touchNavigation();
  }

  function openResourceTab(uri: string) {
    const resolvedResource = contributions.resolveResource(uri);
    const resolvedView = contributions.resolveTabView({ tabId: uri });
    if (!resolvedResource && !resolvedView) throw new Error(t('扩展视图未注册：{0}', [uri]));
    const meta = resolvedView?.resolveTab?.(uri) ?? resolvedView?.tab;
    if (!workspace.value && meta?.scope !== 'account') return;
    if (!tabIds.value.includes(uri)) {
      if (tabDetachBlockedMessage(uri)) focusPane(windowLayouts.value.main.activePaneId);
      tabIds.value.push(uri);
    }
    activeId.value = uri;
    ensureTabNavigation(uri);
    touchNavigation();
  }

  return {
    views,
    pluginDetailManifest,
    attachmentForTab,
    isNavigationPage,
    isUtilityTab,
    isUnavailableTab,
    tabDetachBlockedMessage,
    registerViews,
    tabIds,
    tabAliases,
    activeId,
    getActivationRevision: () => activationRevision,
    tabTarget,
    newTabAlias,
    removeTabAlias,
    windowLayouts,
    layout,
    panes,
    activePaneId,
    paneDrop,
    paneDropTabId,
    detachingTabId,
    focusPane,
    dockTab,
    resizeSplit,
    moveTabToWindow,
    moveTabToAuxiliaryWindow,
    closeAuxiliaryWindow,
    ensureTabNavigation,
    resetTabNavigation,
    recordTabNavigation,
    removeTabNavigation,
    touchNavigation,
    canNavigateHistory,
    navigateHistory,
    canGoBack,
    canGoForward,
    active,
    tabs,
    activateTab,
    moveDocument,
    placeTab,
    mainWindowTabIds,
    isSoleMainBlankTab,
    ensureMainWindowHasTab,
    recentOpened,
    consumeBlankTabFocus,
    createBlankTab,
    openCalendarTab,
    openViewTab,
    openResourceTab,
  };
}
