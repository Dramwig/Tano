<script setup lang="ts">
import '../../../../styles/desktop-tabs.css';
import { computed, inject, nextTick, ref, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import {
  ArrowLeft,
  ArrowRight,
  Bug,
  CalendarDays,
  ExternalLink,
  FilePlus2,
  GitFork,
  LayoutTemplate,
  PanelBottomClose,
  PanelRightClose,
  Plus,
  Puzzle,
  RefreshCw,
  Table2,
  X,
  XCircle,
} from 'lucide-vue-next';
import { vSurfaceMotion } from '../../../../primitives/surface-motion';
import { isHTMLElement } from '../../../../primitives/dom-realm';
import { basename } from '@tano.page/protocol';
import { t } from '../../../../i18n/i18n';
import { documentTabLabel } from '../tab-label';
import { settlingTab } from '../tab-settle';
import { mobile, nativeOs } from '../../../../platform/platform';
import type { DocumentTab } from '../../../../shell/contracts/workbench-session';
import { useWorkbenchStore, type DesktopTabsStorePort } from '../../../../shell/contracts/workbench-store';
import { appearanceText } from '../../../../appearance/frontmatter-text';
import { useWindowContext } from '../../windows/context';
import type { DetachedDropPoint } from '../../windows/position';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import type { WorkbenchCommand } from '../../navigation/command-palette';
import { workbenchPrefsKey, workbenchShellKey } from '../../../../shell/workbench-context';
import { useDesktopTabLayout } from '../../../../composables/tabs/use-desktop-tab-layout';
import { useDesktopTabDrag } from '../../../../composables/tabs/use-desktop-tab-drag';
import { useDesktopTabMenu } from '../../../../composables/tabs/use-desktop-tab-menu';
import { layoutPanes } from '../../layout/pane-layout';
import LoadingSkeleton from '../../components/LoadingSkeleton.vue';
import ButtonVisibilityGroup from '../../components/toolbar/ButtonVisibilityGroup.vue';
import DesktopTabIcon from './DesktopTabIcon.vue';

const props = withDefaults(
  defineProps<{
    loading?: boolean;
    detachable?: boolean;
    paneId?: string;
    showNavigation?: boolean;
    fileDrag?: { workspaceId: string; ids: readonly string[] };
    assistantTab?: { id: string; title: string };
    developerMode?: boolean;
  }>(),
  {
    developerMode: undefined,
  },
);

const emit = defineEmits<{
  'new-tab': [];
  'new-document': [];
  'detach-tab': [id: string, drop?: DetachedDropPoint, settled?: () => void];
  'files-dropped': [];
}>();

const store = useWorkbenchStore<DesktopTabsStorePort>();
const workbenchPrefs = inject(workbenchPrefsKey, null);
const workbenchShell = inject(workbenchShellKey, null);
const canOpenDevtools = computed(
  () => !!nativeOs && !mobile && (props.developerMode ?? workbenchPrefs?.developerMode === true),
);
const activePinia = getActivePinia();
const contributions = activePinia ? useWorkbenchContributions(activePinia) : undefined;
// The inspector window is contributed by the optional `tano.ui-tree-inspector` module.
const canOpenUiTree = computed(
  () => canOpenDevtools.value
    && !!contributions?.get('regions', 'ui-tree-inspector-window')
    && !!workbenchShell?.openUiTreeInspector,
);
const windowContext = useWindowContext();

const navigationItems = [
  { id: 'back', get label() { return t('后退'); } },
  { id: 'forward', get label() { return t('前进'); } },
];

const paneTabs = computed(() =>
  props.loading
    ? []
    : props.paneId
      ? store.tabs.filter((tab) =>
          store.panes.find((pane) => pane.id === props.paneId)?.tabs.includes(tab.id),
        )
      : store.tabs,
);
const paneTabIds = computed(() => paneTabs.value.map((tab) => tab.id));
const mainWindowTabCount = computed(() => {
  const mainLayout = store.windowLayouts?.main?.layout ?? store.layout;
  return mainLayout
    ? layoutPanes(mainLayout).reduce((sum, pane) => sum + pane.tabs.length, 0)
    : store.tabs.length;
});
const isSoleMainBlankTab = (tab: DocumentTab | undefined) =>
  Boolean(tab?.blank && windowContext.id === 'main' && mainWindowTabCount.value <= 1);
const documentIcons = computed(() =>
  Object.fromEntries(
    paneTabs.value.map((tab) => [
      tab.id,
      tab.dataTable ? tab.dataTable.icon ?? '' : appearanceText(tab.document?.content ?? '', 'icon'),
    ]),
  ),
);
const selectedId = computed(() => {
  if (!props.paneId) return store.activeId;
  const pane = store.panes.find((item) => item.id === props.paneId);
  if (!pane) return '';
  const drop = store.paneDrop;
  const dropTabId = store.paneDropTabId;
  if (
    drop &&
    (drop.side !== 'center' || drop.paneId !== pane.id) &&
    dropTabId &&
    pane.activeId === dropTabId &&
    pane.tabs.length > 1 &&
    pane.tabs.includes(dropTabId)
  ) {
    const remaining = pane.tabs.filter((id) => id !== dropTabId);
    return remaining.at(-1) ?? pane.activeId;
  }
  return pane.activeId;
});

const title = (path: string) => basename(path).replace(/\.(md|markdown)$/i, '');
const tabLabel = (tab: DocumentTab) =>
  tab.pluginDetail
    ? tab.pluginDetail.name
    : props.assistantTab?.id === tab.id
      ? props.assistantTab.title
      : documentTabLabel(tab);

function activatePane() {
  if (props.paneId) store.focusPane(props.paneId);
}

function selectTab(id: string) {
  store.activeId = id;
}

function closeTab(id: string) {
  store.close(id);
}

const tabList = ref<HTMLElement>();
const blankTrack = ref<HTMLElement | null>(null);

const layout = useDesktopTabLayout({
  windowContext,
  tabList,
  paneTabs,
  paneTabIds,
  selectedId,
  store,
});

const drag = useDesktopTabDrag({
  props,
  store,
  windowContext,
  tabList,
  blankTrack,
  paneTabs,
  tabLabel,
  activatePane,
  tabLayoutAnimating: layout.tabLayoutAnimating,
  cancelTabMoves: layout.cancelTabMoves,
  onDetachTab: (id, drop, settled) => emit('detach-tab', id, drop, settled),
  onFilesDropped: () => emit('files-dropped'),
});

layout.bindDragState({
  collapsedId: drag.collapsedId,
  snapLayout: drag.snapLayout,
  reservedTabWidth: drag.reservedTabWidth,
  slotMotion: drag.slotMotion,
  onIncomingStripChange: drag.onIncomingStripChange,
});

const menu = useDesktopTabMenu({
  paneId: () => props.paneId,
  canOpenDevtools,
  store,
  windowContext,
  tabList,
  blankTrack,
  paneTabs,
  activatePane,
  closeTab,
  onNewTab: () => emit('new-tab'),
  onDetachTab: (id) => emit('detach-tab', id),
  onRefreshTab: (tabId, paneId) => workbenchShell?.refreshTab?.(tabId, paneId),
  onGlobalRefresh: workbenchShell?.reloadWorkbench
    ? () => workbenchShell.reloadWorkbench!()
    : undefined,
  onOpenUiTree: () => workbenchShell?.openUiTreeInspector?.(),
});

const {
  frozenTabWidths,
  frozenStripWidth,
  tabLayoutAnimating,
  onTabListPointerEnter,
  onTabListPointerLeave,
  onTabWheel,
} = layout;

const {
  nativeTabDrag,
  draggingId,
  nativeOverlay,
  overlayPending,
  outgoingId,
  sourceWidth,
  collapsedId,
  dragPreview,
  previewStyle,
  previewOpacity,
  settlingPreview,
  referenceReveal,
  dropTarget,
  fileSlot,
  fileHintStyle,
  dockSlotIndex,
  snapLayout,
  reservedTabWidth,
  slotMotion,
  draggedFiles,
  startDrag,
  moveDrag,
  endDrag,
  pointerInterrupted,
  startNativeDrag,
  onClick,
  finishDrag,
  hasActiveGesture,
} = drag;

const { contextMenuElement, contextMenu, openContextMenu, closeContextMenu, contextAction } = menu;
const detachBlocked = computed(() => contextMenu.value?.tabId
  ? store.tabDetachBlockedMessage(contextMenu.value.tabId)
  : undefined);

interface NewPageMenuItem {
  id: string;
  label: string;
  icon: Component;
  disabled?: boolean;
  run: () => unknown;
}

const canCreateWorkspaceFile = computed(
  () => Boolean(store.workspace) && !store.workspace?.readOnly && !store.busy && !workbenchShell?.updateLock,
);
const canCreateTemplate = computed(
  () => Boolean(contributions?.service('templates')) && typeof workbenchShell?.createNewEntry === 'function',
);
const canCreateDataTable = computed(
  () => Boolean(contributions?.get('fileHandlers', 'data-tables')) && typeof workbenchShell?.createNewEntry === 'function',
);
const contributedNewPageItems = computed<NewPageMenuItem[]>(() => {
  if (!contributions) return [];
  return contributions
    .entries('commands')
    .filter((entry): entry is WorkbenchCommand & { placement: 'new-tab'; icon?: Component } =>
      entry.placement === 'new-tab' && 'run' in entry && typeof entry.run === 'function',
    )
    .filter((entry) => entry.available !== false)
    .map((entry) => ({
      id: `cmd:${entry.id}`,
      label: entry.label,
      icon: entry.icon ?? Plus,
      run: async () => {
        if (entry.available === false || !contributions.entries('commands').includes(entry)) return;
        await entry.run();
      },
    }));
});
const viewPageIcons: Record<string, Component> = {
  'workbench.calendar': CalendarDays,
  'workbench.graph': GitFork,
  'workbench.plugins': Puzzle,
};
const viewPageItems = computed<NewPageMenuItem[]>(() => {
  const resolved = (workbenchShell?.workbenchCommands as readonly WorkbenchCommand[] | undefined) ?? [];
  const raw = contributions?.entries('commands') ?? [];
  const ids = ['workbench.calendar', 'workbench.graph', 'workbench.plugins'] as const;
  const items: NewPageMenuItem[] = [];
  for (const id of ids) {
    const command =
      resolved.find((entry) => entry.id === id) ??
      raw.find(
        (entry): entry is WorkbenchCommand =>
          entry.id === id && 'run' in entry && typeof entry.run === 'function',
      );
    if (!command || command.available === false) continue;
    items.push({
      id: `view:${id}`,
      label: command.label,
      icon: viewPageIcons[id] ?? Plus,
      run: () => command.run(),
    });
  }
  return items;
});

function openNewPageMenu(event: MouseEvent | KeyboardEvent) {
  if (!store.workspace || store.busy) return;
  openContextMenu(event, null, 'new-page');
}

function onAddTabKeydown(event: KeyboardEvent) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.stopPropagation();
    openNewPageMenu(event);
  }
}

async function runNewPageAction(run: () => unknown) {
  closeContextMenu();
  activatePane();
  try {
    await run();
  } catch (error) {
    store.report(error);
  }
}

async function onTabKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && hasActiveGesture()) {
    event.preventDefault();
    finishDrag();
    return;
  }
  if (
    !isHTMLElement(event.target) ||
    !event.target.classList.contains('desktop-tab-switch')
  ) {
    return;
  }
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    openContextMenu(event, event.target.closest<HTMLElement>('.desktop-tab')?.dataset.id ?? null);
    return;
  }
  const ids = paneTabs.value.map((tab) => tab.id);
  if (!ids.length) return;
  const current = ids.indexOf(selectedId.value);
  let next = current;
  if (event.key === 'ArrowRight') next = (current + 1) % ids.length;
  else if (event.key === 'ArrowLeft') next = (current - 1 + ids.length) % ids.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = ids.length - 1;
  else return;
  event.preventDefault();
  store.activeId = ids[next];
  await nextTick();
  tabList.value?.querySelector<HTMLElement>('.desktop-tab-active .desktop-tab-switch')?.focus();
}
</script>

<template>
  <ButtonVisibilityGroup
    v-if="showNavigation !== false"
    v-slot="{ isVisible }"
    :items="navigationItems"
    preference-key="tano.preference.documentHiddenTools"
    group-class="topbar-navigation desktop-tab-navigation"
    :label="t('标签页导航')"
    :menu-label="t('导航按钮显示设置')"
    @open="contextMenu = undefined"
  >
    <button
      v-if="isVisible('back')"
      type="button"
      class="icon-button"
      :aria-label="t('后退')"
      :data-tooltip="t('后退')"
      :disabled="!store.canNavigateHistory(-1)"
      @click="store.navigateHistory(-1)"
    >
      <ArrowLeft :size="16" :stroke-width="1.6" />
    </button>
    <button
      v-if="isVisible('forward')"
      type="button"
      class="icon-button"
      :aria-label="t('前进')"
      :data-tooltip="t('前进')"
      :disabled="!store.canNavigateHistory(1)"
      @click="store.navigateHistory(1)"
    >
      <ArrowRight :size="16" :stroke-width="1.6" />
    </button>
  </ButtonVisibilityGroup>
  <nav
    class="desktop-tab-strip"
    :data-tab-pane-id="paneId"
    @click="activatePane"
    :class="{ 'desktop-tab-strip-file-drop': fileSlot, 'desktop-tab-strip-inset': showNavigation === false }"
    :style="{
      '--desktop-tab-count': paneTabs.length - (collapsedId ? 1 : 0),
      '--desktop-tab-source-width': `${sourceWidth}px`,
      '--desktop-tab-reserved-width': `${reservedTabWidth}px`,
      width: frozenStripWidth === undefined ? undefined : `${frozenStripWidth + reservedTabWidth}px`,
    }"
    :aria-label="t('文档标签页')"
    @contextmenu.self.prevent="openContextMenu($event, null)"
    @wheel="onTabWheel"
  >
    <div
      ref="tabList"
      class="desktop-tab-list"
      :class="{
        'desktop-tab-list-dragging': draggingId,
        'desktop-tab-list-snapping': snapLayout,
        'desktop-tab-list-slotting': slotMotion,
        'desktop-tab-list-frozen': frozenStripWidth !== undefined,
        'desktop-tab-list-animating': tabLayoutAnimating,
      }"
      role="tablist"
      :aria-label="t('已打开的文档')"
      @keydown="onTabKeydown"
      @pointermove="moveDrag"
      @pointerenter="onTabListPointerEnter"
      @pointerleave="onTabListPointerLeave"
      @pointerup="endDrag"
      @pointercancel="pointerInterrupted"
      @lostpointercapture="pointerInterrupted"
      @click.capture="onClick"
      @contextmenu.self.prevent="openContextMenu($event, null)"
      @dragstart="!nativeTabDrag && $event.preventDefault()"
    >
      <LoadingSkeleton v-if="loading && !paneTabs.length" class="desktop-tabs-loading" :rows="1" />
      <div
        v-for="(doc, index) in paneTabs"
        :key="doc.id"
        :data-id="doc.id"
        class="desktop-tab"
        :class="{
          'desktop-tab-active': doc.id === selectedId,
          'desktop-tab-dragging': doc.id === draggingId,
          'desktop-tab-settling': doc.id === settlingTab?.id && doc.id !== draggingId,
          'desktop-tab-outgoing': doc.id === outgoingId,
          'desktop-tab-away': doc.id === collapsedId,
          'desktop-tab-drop-before': dockSlotIndex === undefined && dropTarget?.id === doc.id && dropTarget.side === 'before',
          'desktop-tab-drop-after': dockSlotIndex === undefined && dropTarget?.id === doc.id && dropTarget.side === 'after',
          'desktop-tab-dock-before': dockSlotIndex === index,
          'desktop-tab-dock-after': dockSlotIndex === paneTabs.length && index === paneTabs.length - 1,
        }"
        :style="{
          opacity: settlingTab?.id === doc.id ? settlingTab.opacity : referenceReveal?.id === doc.id ? referenceReveal.opacity : undefined,
          flex: frozenTabWidths[doc.id] !== undefined ? `0 0 ${frozenTabWidths[doc.id]}px` : undefined,
          transform: snapLayout ? `translateX(${snapLayout.offsets[doc.id] ?? 0}px)` : undefined,
        }"
        @contextmenu.stop.prevent="openContextMenu($event, doc.id)"
      >
        <button
          class="desktop-tab-switch"
          type="button"
          role="tab"
          :aria-selected="doc.id === selectedId"
          :tabindex="doc.id === selectedId ? 0 : -1"
          :data-tooltip="assistantTab?.id === doc.id ? assistantTab.title : doc.blank || doc.graph || doc.plugins || doc.calendar || doc.view ? tabLabel(doc) : doc.path"
          :draggable="nativeTabDrag"
          @pointerdown="startDrag($event, doc.id)"
          @dragstart.stop="startNativeDrag($event, doc.id)"
          @click="selectTab(doc.id)"
        >
          <DesktopTabIcon :tab="doc" :icon="documentIcons[doc.id]" :assistant="assistantTab?.id === doc.id" />
          <span class="desktop-tab-label">{{ tabLabel(doc) }}</span>
          <span
            v-if="doc.dataTable?.dirty || doc.document && store.dirty(doc.document)"
            class="desktop-tab-dirty"
            :aria-label="t('有未保存的修改')"
          />
        </button>
        <button
          v-if="!isSoleMainBlankTab(doc)"
          class="desktop-tab-close"
          type="button"
          :aria-label="t('关闭 {0}', [tabLabel(doc)])"
          :data-tooltip="t('关闭 {0}', [tabLabel(doc)])"
          @click="closeTab(doc.id)"
        >
          <X :size="13" />
        </button>
        <span v-if="doc.id === selectedId" class="desktop-tab-corners" aria-hidden="true">
          <span class="desktop-tab-corner-outline-left" />
          <span class="desktop-tab-corner-outline-right" />
        </span>
      </div>
      <div
        v-if="snapLayout?.incoming"
        class="desktop-tab-incoming-slot"
        :class="{ 'desktop-tab-dock-empty': !paneTabs.length }"
        :style="{ width: `${snapLayout.width}px`, transform: `translateX(${snapLayout.left}px)` }"
        aria-hidden="true"
      />
    </div>
    <button
      class="desktop-tab-add"
      type="button"
      :aria-label="t('新标签页')"
      :data-tooltip="t('新标签页')"
      aria-haspopup="menu"
      :aria-expanded="contextMenu?.kind === 'new-page'"
      :disabled="!store.workspace || store.busy"
      @click="activatePane(); emit('new-tab')"
      @contextmenu.stop.prevent="openNewPageMenu"
      @keydown="onAddTabKeydown"
    >
      <svg
        class="desktop-tab-add-icon"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M8 4v8M4 8h8" />
      </svg>
    </button>
  </nav>
  <Teleport :to="windowContext.overlays">
    <div
      v-if="fileSlot"
      class="desktop-tab-file-drop-hint"
      :style="fileHintStyle"
      role="status"
    >
      <strong>{{ draggedFiles.length === 1 ? title(draggedFiles[0]!.path) : t('{0} 个文档', [draggedFiles.length]) }}</strong>
      <span>{{ t('在此处作为新标签页打开') }}</span>
    </div>
    <div
      v-if="contextMenu"
      v-surface-motion="'DesktopTabs:0'"
      ref="contextMenuElement"
      class="dropdown compact-action-menu desktop-tab-context-menu" data-surface-role="popover"
      role="menu"
      :aria-label="contextMenu.kind === 'new-page' ? t('新建页面') : contextMenu.tabId ? t('标签页操作') : t('标签栏操作')"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @contextmenu.stop.prevent
    >
      <template v-if="contextMenu.kind === 'new-page'">
        <button
          type="button"
          role="menuitem"
          :disabled="!canCreateWorkspaceFile"
          @click="runNewPageAction(() => emit('new-document'))"
        >
          <FilePlus2 :size="15" />{{ t('新建文档') }}
        </button>
        <button
          v-if="canCreateTemplate"
          type="button"
          role="menuitem"
          :disabled="!canCreateWorkspaceFile"
          @click="runNewPageAction(() => workbenchShell?.createNewEntry?.('template'))"
        >
          <LayoutTemplate :size="15" />{{ t('从模板新建') }}
        </button>
        <button
          v-if="canCreateDataTable"
          type="button"
          role="menuitem"
          :disabled="!canCreateWorkspaceFile"
          @click="runNewPageAction(() => workbenchShell?.createNewEntry?.('table'))"
        >
          <Table2 :size="15" />{{ t('新建数据表') }}
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="!store.workspace || store.busy"
          @click="runNewPageAction(() => emit('new-tab'))"
        >
          <Plus :size="15" />{{ t('新建空白标签页') }}
        </button>
        <template v-if="contributedNewPageItems.length">
          <div class="menu-divider" role="separator" />
          <button
            v-for="item in contributedNewPageItems"
            :key="item.id"
            type="button"
            role="menuitem"
            :disabled="store.busy"
            @click="runNewPageAction(item.run)"
          >
            <component :is="item.icon" :size="15" />{{ item.label }}
          </button>
        </template>
        <template v-if="viewPageItems.length">
          <div class="menu-divider" role="separator" />
          <button
            v-for="item in viewPageItems"
            :key="item.id"
            type="button"
            role="menuitem"
            :disabled="store.busy"
            @click="runNewPageAction(item.run)"
          >
            <component :is="item.icon" :size="15" />{{ item.label }}
          </button>
        </template>
      </template>
      <template v-else-if="contextMenu.tabId">
        <template v-if="contextMenu.tabId === selectedId">
          <button type="button" role="menuitem" @click="contextAction('refresh-tab')">
            <RefreshCw :size="15" />{{ t('刷新标签页') }}
          </button>
          <div class="menu-divider" role="separator" />
        </template>
        <button
          type="button"
          role="menuitem"
          :disabled="isSoleMainBlankTab(paneTabs.find((tab) => tab.id === contextMenu?.tabId))"
          @click="contextAction('close')"
        >
          <X :size="15" />{{ t('关闭标签页') }}
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="paneTabs.length <= 1"
          @click="contextAction('close-others')"
        >
          <XCircle :size="15" />{{ t('关闭其他标签页') }}
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="
            paneTabs.findIndex((tab) => tab.id === contextMenu?.tabId) === paneTabs.length - 1
          "
          @click="contextAction('close-right')"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M9 3v18m3-12 6 6m0-6-6 6" />
          </svg>{{ t('关闭右侧标签页') }}
        </button>
        <template v-if="paneId">
          <div class="menu-divider" role="separator" />
          <button type="button" role="menuitem" @click="contextAction('split-right')"><PanelRightClose :size="15" />{{ t('向右分屏') }}</button>
          <button type="button" role="menuitem" @click="contextAction('split-bottom')"><PanelBottomClose :size="15" />{{ t('向下分屏') }}</button>
        </template>
        <template v-if="detachable">
          <div class="menu-divider" role="separator" />
          <button type="button" role="menuitem" :disabled="!!detachBlocked" :title="detachBlocked"
            :aria-description="detachBlocked" @click="contextAction('detach')">
            <ExternalLink :size="15" />{{ t('在新窗口中打开') }}
          </button>
        </template>
      </template>
      <template v-else>
        <button type="button" role="menuitem" @click="contextAction('new-tab')">
          <Plus :size="15" />{{ t('新建标签页') }}
        </button>
        <div class="menu-divider" role="separator" />
        <button
          type="button"
          role="menuitem"
          :disabled="!paneTabs.length || (paneTabs.length === 1 && isSoleMainBlankTab(paneTabs[0]))"
          @click="contextAction('close-all')"
        >
          <XCircle :size="15" />{{ t('关闭全部标签页') }}
        </button>
        <div class="menu-divider" role="separator" />
        <button type="button" role="menuitem" @click="contextAction('global-refresh')">
          <RefreshCw :size="15" />{{ t('全局刷新') }}
        </button>
        <template v-if="canOpenDevtools">
          <div class="menu-divider" role="separator" />
          <button type="button" role="menuitem" @click="contextAction('open-devtools')">
            <Bug :size="15" />{{ t('打开调试窗口') }}
          </button>
          <button v-if="canOpenUiTree" type="button" role="menuitem" @click="contextAction('open-ui-tree')">
            <GitFork :size="15" />{{ t('打开 UI 树检查器') }}
          </button>
        </template>
      </template>
    </div>
  </Teleport>
  <Teleport :to="windowContext.overlays">
    <div
      v-if="dragPreview"
      class="desktop-tab-drag-preview"
      :class="{ 'desktop-tab-drag-preview-settling': settlingPreview, 'desktop-tab-drag-preview-overlaid': (nativeOverlay || overlayPending) && !settlingPreview }"
      :style="{
        ...previewStyle,
        opacity: previewOpacity,
        filter: referenceReveal ? `blur(${referenceReveal.opacity * 4}px)` : undefined,
        translate: `${dragPreview.left}px ${dragPreview.top}px`,
        width: `${dragPreview.width}px`,
        height: `${dragPreview.height}px`,
      }"
      aria-hidden="true"
    >
      <DesktopTabIcon
        :tab="paneTabs.find(tab => tab.id === dragPreview?.id)"
        :path="dragPreview.path"
        :icon="documentIcons[dragPreview.id]"
        :assistant="assistantTab?.id === dragPreview.id"
      />
      <span class="desktop-tab-label">{{ paneTabs.find(tab => tab.id === dragPreview?.id) ? tabLabel(paneTabs.find(tab => tab.id === dragPreview?.id)!) : title(dragPreview.path) }}</span>
      <span v-if="dragPreview.dirty" class="desktop-tab-dirty" />
    </div>
  </Teleport>
</template>

<style scoped>
.desktop-tabs-loading { width: 160px; flex: 0 0 160px; align-self: center; }
.desktop-tabs-loading :deep(.tano-skeleton-list) { padding: 0 12px; gap: 0; }
.desktop-tabs-loading :deep(.tano-skeleton-bar) { height: 12px; margin: 0; width: 100%; }
</style>
