<script setup lang="ts">
import { t } from '../../../i18n/i18n';
import { isElement, isHTMLElement, ownerWindow } from '../../../primitives/dom-realm';
import { MOTION_DURATION, reducedMotion } from '../../../primitives/motion';
import type { WorkspacePane } from '@tano.page/protocol';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowLeft, ArrowRight, CalendarDays, FilePlus2, GitFork, Plus, Puzzle } from 'lucide-vue-next';
import ButtonVisibilityGroup from './toolbar/ButtonVisibilityGroup.vue';
import { isNoopPaneDrop, layoutGeometry, mapLayout, newPane, panePreviewRects } from '../layout/pane-layout';
import type { LayoutRect } from '../layout/pane-layout';
import { appearanceText } from '../../../appearance/frontmatter-text';
import { documentTabLabel } from '../tabs/tab-label';
import { getActivePinia } from 'pinia';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';
import { useWorkbenchStore, type WorkspacePanesStorePort } from '../../../shell/contracts/workbench-store';
import { ASSISTANT_TAB_ID } from '../../../stores/ports/workspace-assistant-port';
import { useWindowContext } from '../windows/context';

const props = withDefaults(defineProps<{ compact?: boolean; tabsEnabled?: boolean; loading?: boolean; covered?: boolean }>(), {
  tabsEnabled: true,
});
const store = useWorkbenchStore<WorkspacePanesStorePort>();
const contributions = getActivePinia() ? useWorkbenchContributions() : undefined;
const pluginIconComponent = computed(() => contributions?.service('plugins')?.iconComponent ?? Puzzle);
const workspaceIconComponent = computed(() => contributions?.get('regions', 'workspace-icon')?.component);
const resourceIconComponent = computed(() => contributions?.get('regions', 'resource-icon')?.component);
const windowContext = useWindowContext();
const loadingPane = newPane();
const windowState = computed(() => store.windowLayouts?.[windowContext.id]);
// An auxiliary window can mount before its layout is registered, or remain
// mounted briefly after that layout is removed. Never mount another window's
// editors in that interval: their shared pane refs would overwrite each other.
const windowLayout = computed(() => windowState.value?.layout
  ?? (windowContext.id === 'main' ? store.layout : loadingPane));
const windowActivePaneId = computed(() => windowState.value?.activePaneId
  ?? (windowContext.id === 'main' ? store.activePaneId : loadingPane.id));
const documentForTab = (id: string) => typeof store.documentForTab === 'function'
  ? store.documentForTab(id)
  : store.documents.find(doc => doc.id === id);
const showTabs = computed(() => props.tabsEnabled);
// Retain saved layouts and drafts, but expose only the active page without tabs.
const singlePane = computed(() => props.compact || !showTabs.value);
const host = ref<HTMLElement>();
const contentWidth = ref<number>();
let resizeObserver: ResizeObserver | undefined;
onMounted(() => {
  hasMounted = true;
  if (!host.value) return;
  const Observer = ownerWindow(host.value).ResizeObserver;
  if (!Observer) return;
  resizeObserver = new Observer(([entry]) => {
    clearLayoutMotion();
    contentWidth.value = entry.contentRect.width;
  });
  resizeObserver.observe(host.value);
});
const committed = computed(() => layoutGeometry(windowLayout.value));
const detachLayout = computed(() => {
  if (singlePane.value || !store.detachingTabId) return windowLayout.value;
  return mapLayout(windowLayout.value, pane =>
    pane.tabs.length === 1 && pane.tabs[0] === store.detachingTabId ? null : pane) ?? windowLayout.value;
});
const detachGeometry = computed(() => layoutGeometry(detachLayout.value));
const activePaneDrop = computed(() => {
  const drop = store.paneDrop;
  if (singlePane.value || !drop) return undefined;
  const tabId = store.paneDropTabId;
  if (tabId && isNoopPaneDrop(detachLayout.value, tabId, drop)) return undefined;
  return drop;
});
const previewCollapsedPaneId = computed(() => {
  const drop = activePaneDrop.value;
  const tabId = store.paneDropTabId;
  if (!drop || !tabId || detachGeometry.value.panes.length <= 1) return '';
  const source = detachGeometry.value.panes.find(({ pane }) => pane.tabs.includes(tabId))?.pane;
  if (!source || source.id === drop.paneId || source.tabs.length !== 1) return '';
  return source.id;
});
const geometry = computed(() => {
  if (singlePane.value || !previewCollapsedPaneId.value) return detachGeometry.value;
  const remaining = mapLayout(detachLayout.value, pane =>
    pane.id === previewCollapsedPaneId.value ? null : pane);
  // The last pane of a window stays visible until the transfer is acknowledged.
  return remaining ? layoutGeometry(remaining) : detachGeometry.value;
});
const hitVisible = computed(() => props.loading
  ? [{ pane: loadingPane, rect: { left: 0, top: 0, width: 1, height: 1 } }]
  : singlePane.value
  ? detachGeometry.value.panes.filter(({ pane }) => pane.id === windowActivePaneId.value)
    .map(item => ({ ...item, rect: { left: 0, top: 0, width: 1, height: 1 } }))
  : detachGeometry.value.panes);
const visible = computed(() => props.loading
  ? [{ pane: loadingPane, rect: { left: 0, top: 0, width: 1, height: 1 } }]
  : singlePane.value
  ? geometry.value.panes.filter(({ pane }) => pane.id === windowActivePaneId.value)
    .map(item => ({ ...item, rect: { left: 0, top: 0, width: 1, height: 1 } }))
  : geometry.value.panes);
const preview = computed(() => {
  const drop = activePaneDrop.value;
  if (singlePane.value || !drop || drop.side === 'center') return;
  const target = visible.value.find(({ pane }) => pane.id === drop.paneId);
  return target ? panePreviewRects(target.rect, drop.side) : undefined;
});
const PREVIEW_PANE_ID = '__tano_split_preview__';
const previewTab = computed(() => {
  const tabId = preview.value ? store.paneDropTabId : undefined;
  return tabId ? store.tabs?.find((tab) => tab.id === tabId) : undefined;
});
const previewPane = computed<WorkspacePane | undefined>(() =>
  previewTab.value
    ? {
        kind: 'pane',
        id: PREVIEW_PANE_ID,
        tabs: [previewTab.value.id],
        activeId: previewTab.value.id,
      }
    : undefined,
);
const previewLiveContent = computed(() => {
  const tab = previewTab.value;
  return !!tab && !tab.pluginView && tab.id !== ASSISTANT_TAB_ID && !tab.id.startsWith('assistant');
});
const previewTabLabel = computed(() =>
  previewTab.value ? documentTabLabel(previewTab.value) : '',
);
const previewTabIcon = computed(() => {
  const tab = previewTab.value;
  if (!tab) return '';
  return tab.dataTable ? tab.dataTable.icon ?? '' : appearanceText(tab.document?.content ?? '', 'icon');
});
const previewNavigationItems = computed(() => [
  { id: 'back', label: t('后退') },
  { id: 'forward', label: t('前进') },
]);
function previewAdjustedPane(pane: WorkspacePane): WorkspacePane {
  const drop = activePaneDrop.value;
  const tabId = drop ? store.paneDropTabId : undefined;
  if (
    !drop ||
    !tabId ||
    (drop.side === 'center' && drop.paneId === pane.id) ||
    !pane.tabs.includes(tabId) ||
    pane.tabs.length <= 1
  ) {
    return pane;
  }
  const remaining = pane.tabs.filter((id) => id !== tabId);
  const nextActive = remaining.includes(pane.activeId) ? pane.activeId : remaining.at(-1) ?? '';
  return { ...pane, tabs: remaining, activeId: nextActive };
}
function tabbarDisplayRect(item: { pane: WorkspacePane; rect: LayoutRect; previewCollapsed?: boolean }) {
  if (
    !item.previewCollapsed &&
    preview.value &&
    previewTab.value &&
    item.pane.id === activePaneDrop.value?.paneId &&
    preview.value.content.top === 0
  ) {
    return preview.value.content;
  }
  return item.rect;
}
// Top tab strips use the full workspace width; the sidebar only narrows content.
const tabbarPanes = computed(() => [
  ...visible.value.map(item => ({
    ...item, hidden: false, previewCollapsed: false,
  })),
  // Keep departing editors mounted to flush drafts and restore on failure, and keep
  // a preview-collapsed sole-tab drag source mounted without display:none so WebView2's
  // native drag lifecycle stays intact. No hidden or collapsed geometry participates in
  // hit tests or visible dividers.
  ...(!singlePane.value || props.loading ? committed.value.panes.filter(item =>
    !visible.value.some(({ pane }) => pane.id === item.pane.id) && (!props.loading || item.pane.tabs.length))
    .map(item => {
      const previewCollapsed = item.pane.id === previewCollapsedPaneId.value;
      return { ...item, hidden: !previewCollapsed, previewCollapsed };
    }) : []),
]);
const displayed = computed(() => tabbarPanes.value.map(item => {
  const effectivePane = item.hidden || item.previewCollapsed ? item.pane : previewAdjustedPane(item.pane);
  return {
    ...item,
    pane: effectivePane,
    topTabbar: item.rect.top === 0,
    rect: !item.previewCollapsed && preview.value && item.pane.id === activePaneDrop.value?.paneId ? preview.value.content : item.rect,
  };
}));
const visibleActivePaneId = computed(() => visible.value.some(({ pane }) => pane.id === windowActivePaneId.value)
  ? windowActivePaneId.value : visible.value[0]?.pane.id);
const rectStyle = (rect: LayoutRect) => ({ left: `${rect.left * 100}%`, top: `${rect.top * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` });
const tabbarStyle = (rect: LayoutRect) => ({
  left: contentWidth.value === undefined ? `${rect.left * 100}%` : `${rect.left * contentWidth.value}px`,
  ...(rect.left + rect.width >= 1 - 1e-6 ? { right: '0' } : {
    width: contentWidth.value === undefined ? `${rect.width * 100}%` : `${rect.width * contentWidth.value}px`,
  }),
});
function focusPaneFromPointer(event: PointerEvent, paneId: string) {
  const target = event.target;
  if (isHTMLElement(target) && target.closest('.tano-scrollbar')) return;
  if (isHTMLElement(target) && target.classList.contains('document-layout')) {
    const rect = target.getBoundingClientRect();
    const scrollbarWidth = target.offsetWidth - target.clientWidth;
    // Native scrollbar drags must keep the current DOM and active pane stable.
    // WebView2 can otherwise cancel the drag when focusPane synchronously updates
    // the pane tree on the initial pointerdown.
    if (scrollbarWidth > 0 && event.clientX >= rect.right - scrollbarWidth) return;
  }
  focusPaneFromEvent(event, paneId);
}
function focusPaneFromEvent(event: Event, paneId: string) {
  // Tab controls focus their pane on click. Preparing a drag keeps the current page active.
  // Shared history controls act on the already focused pane.
  if (isElement(event.target) && event.target.closest('.desktop-tab-navigation, .desktop-tab-strip')) return;
  store.focusPane(paneId);
}
type Divider = ReturnType<typeof layoutGeometry>['dividers'][number];
let resizing: { divider: Divider; pointer: number; target: HTMLElement; bounds: DOMRect } | undefined;
const isResizing = ref(false);
const resizingDividerId = ref<string | null>(null);
const resizingAxis = ref<'horizontal' | 'vertical' | null>(null);
const layoutAnimating = ref(false);
const enteringPaneIds = ref<Set<string>>(new Set());
let hasMounted = false;
let knownPaneIds = new Set<string>();
let layoutMotionTimer: ReturnType<typeof setTimeout> | undefined;
let enterMotionTimer: ReturnType<typeof setTimeout> | undefined;

function clearLayoutMotion() {
  clearTimeout(layoutMotionTimer);
  clearTimeout(enterMotionTimer);
  layoutMotionTimer = undefined;
  enterMotionTimer = undefined;
  layoutAnimating.value = false;
  if (enteringPaneIds.value.size) enteringPaneIds.value = new Set();
}

const layoutMotionSignature = computed(() => {
  if (props.loading || singlePane.value) return '';
  const paneSig = displayed.value
    .filter((item) => !item.hidden && !item.previewCollapsed)
    .map(
      ({ pane, rect }) =>
        `${pane.id}:${rect.left.toFixed(4)},${rect.top.toFixed(4)},${rect.width.toFixed(4)},${rect.height.toFixed(4)}`,
    )
    .join('|');
  const divSig = geometry.value.dividers
    .map(
      (divider) =>
        `${divider.id}:${divider.rect.left.toFixed(4)},${divider.rect.top.toFixed(4)},${divider.ratio.toFixed(4)}`,
    )
    .join('|');
  return `${paneSig}#${divSig}`;
});

watch(
  layoutMotionSignature,
  (nextSig, prevSig) => {
    const currentCommittedIds = new Set(committed.value.panes.map((item) => item.pane.id));
    if (!hasMounted || !prevSig || !nextSig || nextSig === prevSig) {
      knownPaneIds = currentCommittedIds;
      return;
    }
    if (isResizing.value || reducedMotion()) {
      clearLayoutMotion();
      knownPaneIds = currentCommittedIds;
      return;
    }
    const added = [...currentCommittedIds].filter((id) => !knownPaneIds.has(id));
    knownPaneIds = currentCommittedIds;
    layoutAnimating.value = true;
    clearTimeout(layoutMotionTimer);
    layoutMotionTimer = setTimeout(() => {
      layoutAnimating.value = false;
    }, MOTION_DURATION.smooth + 40);
    if (added.length) {
      enteringPaneIds.value = new Set(added);
      clearTimeout(enterMotionTimer);
      enterMotionTimer = setTimeout(() => {
        enteringPaneIds.value = new Set();
      }, MOTION_DURATION.smooth);
    }
  },
  { flush: 'sync', immediate: true },
);

function startResize(event: PointerEvent, divider: Divider) {
  if (event.button !== 0 || !host.value) return;
  const target = event.currentTarget as HTMLElement;
  clearLayoutMotion();
  resizing = { divider, pointer: event.pointerId, target, bounds: host.value.getBoundingClientRect() };
  isResizing.value = true;
  resizingDividerId.value = divider.id;
  resizingAxis.value = divider.axis;
  target.setPointerCapture(event.pointerId);
  event.preventDefault();
}
function moveResize(event: PointerEvent) {
  if (!resizing || resizing.pointer !== event.pointerId) return;
  const { divider, bounds } = resizing;
  const horizontal = divider.axis === 'horizontal';
  const size = horizontal ? bounds.width * divider.parent.width : bounds.height * divider.parent.height;
  const offset = horizontal ? event.clientX - bounds.left - bounds.width * divider.parent.left
    : event.clientY - bounds.top - bounds.height * divider.parent.top;
  const minimum = Math.min(.4, (horizontal ? 180 : 100) / size);
  store.resizeSplit(divider.id, Math.max(minimum, Math.min(1 - minimum, offset / size)));
}
function endResize() {
  const current = resizing;
  resizing = undefined;
  isResizing.value = false;
  resizingDividerId.value = null;
  resizingAxis.value = null;
  if (current?.target.hasPointerCapture(current.pointer)) current.target.releasePointerCapture(current.pointer);
}
function resizeKey(event: KeyboardEvent, divider: Divider) {
  const keys = divider.axis === 'horizontal' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
  if (!keys.includes(event.key) && event.key !== 'Home') return;
  event.preventDefault();
  store.resizeSplit(divider.id, event.key === 'Home' ? .5 : divider.ratio + (event.key === keys[0] ? -.05 : .05));
}
onBeforeUnmount(() => { clearLayoutMotion(); endResize(); resizeObserver?.disconnect(); });
</script>

<template>
  <div class="workspace-layout" :class="{ 'workspace-layout-animating': layoutAnimating, 'workspace-layout-resizing': isResizing }">
    <div v-if="!singlePane && showTabs && $slots.tabs" class="workspace-pane-tabbars">
      <div v-for="item in tabbarPanes.filter(entry => entry.rect.top === 0)" :key="item.pane.id"
        v-show="!item.hidden" class="workspace-pane-tabbar" :inert="item.hidden"
        :aria-hidden="item.previewCollapsed || undefined"
        :class="{
          'workspace-pane-top-right': !item.previewCollapsed && tabbarDisplayRect(item).left + tabbarDisplayRect(item).width >= 1 - 1e-6,
          'workspace-pane-tabbar-at-start': !item.previewCollapsed && tabbarDisplayRect(item).left <= 1e-6,
          'workspace-pane-tabbar-preview-collapsed': item.previewCollapsed,
        }"
        :style="tabbarStyle(tabbarDisplayRect(item))"
        @pointerdown.capture="focusPaneFromPointer($event, item.pane.id)" @focusin="focusPaneFromEvent($event, item.pane.id)">
        <slot name="tabs" :pane="item.pane" :rect="tabbarDisplayRect(item)" />
      </div>
      <div
        v-if="preview && previewTab && preview.preview.top === 0"
        class="workspace-pane-tabbar workspace-pane-tabbar-preview"
        :class="{
          'workspace-pane-top-right': preview.preview.left + preview.preview.width >= 1 - 1e-6,
          'workspace-pane-tabbar-preview-left': preview.preview.left === 0,
        }"
        :style="tabbarStyle(preview.preview)"
        aria-hidden="true"
        inert
      >
        <div class="workspace-tabbar workspace-tabbar-preview">
          <slot v-if="preview.preview.left === 0" name="preview-tabbar-start" :rect="preview.preview" />
          <ButtonVisibilityGroup
            v-if="preview.preview.left === 0"
            v-slot="{ isVisible }"
            :items="previewNavigationItems"
            preference-key="tano.preference.documentHiddenTools"
            group-class="topbar-navigation desktop-tab-navigation"
            :label="t('标签页导航')"
            :menu-label="t('导航按钮显示设置')"
            :active="false"
          >
            <button
              v-if="isVisible('back')"
              type="button"
              class="icon-button"
              tabindex="-1"
              :disabled="!store.canNavigateHistory?.(-1)"
            >
              <ArrowLeft :size="16" :stroke-width="1.6" />
            </button>
            <button
              v-if="isVisible('forward')"
              type="button"
              class="icon-button"
              tabindex="-1"
              :disabled="!store.canNavigateHistory?.(1)"
            >
              <ArrowRight :size="16" :stroke-width="1.6" />
            </button>
          </ButtonVisibilityGroup>
          <nav
            class="desktop-tab-strip"
            :class="{ 'desktop-tab-strip-inset': preview.preview.left !== 0 }"
            :style="{ '--desktop-tab-count': 1 }"
          >
            <div class="desktop-tab-list">
              <div class="desktop-tab desktop-tab-active">
                <span class="desktop-tab-corners" aria-hidden="true">
                  <span class="desktop-tab-corner-outline-left" />
                  <span class="desktop-tab-corner-outline-right" />
                </span>
                <div class="desktop-tab-switch">
                  <component :is="resourceIconComponent" v-if="previewTab.directory && resourceIconComponent" :path="previewTab.path" kind="directory" class="desktop-tab-icon" :size="15" />
                  <GitFork v-else-if="previewTab.graph" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                  <Puzzle v-else-if="previewTab.plugins" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                  <CalendarDays v-else-if="previewTab.calendar" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                  <component :is="pluginIconComponent" v-else-if="previewTab.pluginDetail" :id="previewTab.pluginDetail.id" :size="15" class="desktop-tab-icon" />
                  <Puzzle v-else-if="previewTab.pluginView" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                  <component :is="previewTab.view.icon" v-else-if="previewTab.view" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                  <span v-else-if="!previewTab.blank && previewTabIcon" class="desktop-tab-icon desktop-tab-document-icon" aria-hidden="true">
                    <component :is="workspaceIconComponent" v-if="workspaceIconComponent" :icon="previewTabIcon" :size="15" />
                  </span>
                  <FilePlus2 v-else-if="previewTab.blank" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                  <component :is="resourceIconComponent" v-else-if="resourceIconComponent" :path="previewTab.path" class="desktop-tab-icon" :size="15" />
                  <span class="desktop-tab-label">{{ previewTabLabel }}</span>
                </div>
              </div>
            </div>
            <span class="desktop-tab-add" aria-hidden="true"><Plus :size="15" :stroke-width="1.75" /></span>
          </nav>
        </div>
      </div>
    </div>
    <div class="workspace-body">
      <div ref="host" class="workspace-panes" :class="{ 'workspace-panes-multiple': !singlePane && (visible.length > 1 || !!preview), 'workspace-panes-resizing': isResizing, 'workspace-panes-resizing-horizontal': resizingAxis === 'horizontal', 'workspace-panes-resizing-vertical': resizingAxis === 'vertical', 'workspace-panes-covered': covered }">
        <!-- Hit regions keep their committed bounds while the visible pane makes
             room for the preview or collapses an emptied drag source, so a stationary
             edge drag cannot oscillate. -->
        <div v-for="{ pane, rect } in hitVisible" :key="`hit:${pane.id}`" class="pane-dock-region"
          :data-dock-pane-id="pane.id" :style="rectStyle(rect)" aria-hidden="true" />
        <section
          v-for="{ pane, rect, hidden, previewCollapsed, topTabbar } in displayed" :key="pane.id" v-show="!hidden" class="workspace-pane" :inert="(hidden || covered) || undefined"
          :aria-hidden="previewCollapsed || undefined"
          :class="{
            'workspace-pane-active': !hidden && !previewCollapsed && pane.id === visibleActivePaneId,
            'workspace-pane-top': rect.top === 0,
            'workspace-pane-external-tabs': !singlePane && showTabs && topTabbar && !!$slots.tabs,
            'workspace-pane-entering': enteringPaneIds.has(pane.id),
            'workspace-pane-preview-collapsed': previewCollapsed,
          }"
          :data-pane-id="pane.id" :style="rectStyle(rect)" :aria-label="showTabs ? t('文档标签组') : t('文档内容')"
          @pointerdown.capture="focusPaneFromPointer($event, pane.id)" @focusin="focusPaneFromEvent($event, pane.id)"
        >
          <!-- The front panel: the page itself, under the pane's content (see .app-shell in styles.css). -->
          <div class="workspace-pane-surface" aria-hidden="true" />
          <slot v-if="!singlePane && showTabs && !topTabbar" name="tabs" :pane="pane" :rect="rect" />
          <slot :pane="pane" :rect="rect" :document="documentForTab(pane.activeId)"
            :tab="store.tabs.find(tab => tab.id === pane.activeId)" :preview="false" />
        </section>
        <div
          v-if="preview && activePaneDrop"
          class="pane-dock-preview"
          :class="[
            `pane-dock-${activePaneDrop.side}`,
            {
              'pane-dock-preview-has-live': previewPane && previewLiveContent,
              'workspace-pane-external-tabs': !singlePane && showTabs && preview.preview.top === 0 && !!$slots.tabs,
            },
          ]"
          :style="rectStyle(preview.preview)"
          aria-hidden="true"
          inert
        >
          <template v-if="previewPane && previewLiveContent && previewTab">
            <div class="workspace-pane-surface" aria-hidden="true" />
            <div v-if="!singlePane && showTabs && preview.preview.top > 0" class="workspace-tabbar workspace-tabbar-preview workspace-tabbar-preview-inline">
              <nav class="desktop-tab-strip desktop-tab-strip-inset" :style="{ '--desktop-tab-count': 1 }">
                <div class="desktop-tab-list">
                  <div class="desktop-tab desktop-tab-active">
                    <span class="desktop-tab-corners" aria-hidden="true">
                      <span class="desktop-tab-corner-outline-left" />
                      <span class="desktop-tab-corner-outline-right" />
                    </span>
                    <div class="desktop-tab-switch">
                      <component :is="resourceIconComponent" v-if="previewTab.directory && resourceIconComponent" :path="previewTab.path" kind="directory" class="desktop-tab-icon" :size="15" />
                      <GitFork v-else-if="previewTab.graph" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                      <Puzzle v-else-if="previewTab.plugins" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                      <CalendarDays v-else-if="previewTab.calendar" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                      <component :is="pluginIconComponent" v-else-if="previewTab.pluginDetail" :id="previewTab.pluginDetail.id" :size="15" class="desktop-tab-icon" />
                      <Puzzle v-else-if="previewTab.pluginView" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                      <component :is="previewTab.view.icon" v-else-if="previewTab.view" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                      <span v-else-if="!previewTab.blank && previewTabIcon" class="desktop-tab-icon desktop-tab-document-icon" aria-hidden="true">
                        <component :is="workspaceIconComponent" v-if="workspaceIconComponent" :icon="previewTabIcon" :size="15" />
                      </span>
                      <FilePlus2 v-else-if="previewTab.blank" class="desktop-tab-icon" :size="15" :stroke-width="1.6" />
                      <component :is="resourceIconComponent" v-else-if="resourceIconComponent" :path="previewTab.path" class="desktop-tab-icon" :size="15" />
                      <span class="desktop-tab-label">{{ previewTabLabel }}</span>
                    </div>
                  </div>
                </div>
                <span class="desktop-tab-add" aria-hidden="true"><Plus :size="15" :stroke-width="1.75" /></span>
              </nav>
            </div>
            <div class="pane-dock-preview-live">
              <slot
                :pane="previewPane"
                :rect="preview.preview"
                :document="documentForTab(previewPane.activeId)"
                :tab="previewTab"
                :preview="true"
              />
            </div>
          </template>
          <span v-else>{{ ({ center: t('合并到标签组'), left: t('向左分屏'), right: t('向右分屏'), top: t('向上分屏'), bottom: t('向下分屏') })[activePaneDrop.side] }}</span>
        </div>
        <template v-if="!singlePane">
          <div v-for="divider in geometry.dividers" :key="divider.id" class="pane-divider"
            :class="[`pane-divider-${divider.axis}`, { 'pane-divider-resizing': resizingDividerId === divider.id }]" :style="rectStyle(divider.rect)"
            role="separator" tabindex="0" :aria-label="divider.axis === 'horizontal' ? t('调整左右分屏大小') : t('调整上下分屏大小')"
            :aria-orientation="divider.axis === 'horizontal' ? 'vertical' : 'horizontal'"
            :aria-valuenow="Math.round(divider.ratio * 100)" :aria-valuemin="10" :aria-valuemax="90"
            @pointerdown="startResize($event, divider)" @pointermove="moveResize" @pointerup="endResize"
            @pointercancel="endResize" @lostpointercapture="endResize" @keydown="resizeKey($event, divider)"
            @dblclick="store.resizeSplit(divider.id, .5)" />
        </template>
        <slot name="overlay" />
      </div>
      <slot name="sidebar" />
    </div>
  </div>
</template>

<style scoped>
@layer components {
.workspace-layout { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
.workspace-pane-tabbars { position: relative; flex: 0 0 var(--workbench-tabbar-height); background: var(--workbench-back); }
.workspace-pane-tabbar { position: absolute; top: 0; height: 100%; min-width: 0; }
.workspace-pane-tabbar + .workspace-pane-tabbar::before { content: ''; position: absolute; z-index: 1; top: 0; bottom: 0; left: 0; border-left: 1px solid var(--line); pointer-events: none; }
.workspace-pane-tabbar.workspace-pane-tabbar-at-start::before,
.workspace-pane-tabbar.workspace-pane-tabbar-preview-collapsed::before { display: none; }
.workspace-pane-tabbar-preview-collapsed,
.workspace-pane-preview-collapsed { opacity: 0; pointer-events: none; z-index: -1; }
.workspace-body { display: flex; flex: 1; min-width: 0; min-height: 0; }
.workspace-panes { position: relative; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.workspace-panes-covered > .workspace-pane,
.workspace-panes-covered > .pane-divider { visibility: hidden; pointer-events: none; }
.workspace-pane { --workspace-pane-tabbar-height: var(--workbench-tabbar-height); --inspector-top: calc(var(--workspace-pane-tabbar-height) + var(--topbar-height) + 44px + 16px); position: absolute; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }
.workspace-pane-external-tabs { --workspace-pane-tabbar-height: 0px; }
/* A real element with a real rounded corner, rather than a corner patch painted over the page. */
.workspace-pane-surface { position: absolute; z-index: -1; inset: 0; border-top-left-radius: var(--workspace-pane-surface-radius, 0px); background: var(--workbench-front); pointer-events: none; }
.workspace-panes-multiple .workspace-pane { container-type: size; }
.pane-divider {
  --pane-divider-line: var(--line);
  --resize-rail: color-mix(in srgb, var(--text) 14%, transparent);
  --resize-rail-active: color-mix(in srgb, var(--text) 26%, transparent);
  --resize-pill: color-mix(in srgb, var(--text) 24%, transparent);
  --resize-pill-active: color-mix(in srgb, var(--text) 42%, transparent);
  --resize-pill-ring: color-mix(in srgb, var(--paper) 65%, transparent);
  position: absolute;
  z-index: 12;
  touch-action: none;
}
.pane-divider:focus { outline: none; }
/* Draw each internal boundary once, without adding to pane box dimensions or
   doubling the sidebar's existing border when a preview becomes visible. */
.pane-divider-horizontal {
  width: 11px !important;
  transform: translateX(-50%);
  cursor: col-resize;
  background: linear-gradient(var(--pane-divider-line), var(--pane-divider-line)) center / 1px 100% no-repeat;
}
.pane-divider-vertical {
  height: 11px !important;
  transform: translateY(-50%);
  cursor: row-resize;
  background: linear-gradient(var(--pane-divider-line), var(--pane-divider-line)) center / 100% 1px no-repeat;
}
/* Match both sidebars' fading rail + centered grab pill while preserving the wider drag target. */
.pane-divider::before {
  content: '';
  position: absolute;
  border-radius: 999px;
  opacity: 0;
  pointer-events: none;
  transition:
    opacity var(--motion-quick) var(--ease-standard),
    transform var(--motion-base) var(--ease-spring-smooth),
    width var(--motion-quick) var(--ease-standard),
    height var(--motion-quick) var(--ease-standard);
}
.pane-divider-horizontal::before {
  top: 10px;
  bottom: 10px;
  left: 50%;
  width: 1px;
  transform: translateX(-50%) scaleY(0.96);
  background: linear-gradient(
    to bottom,
    transparent 0%,
    var(--resize-rail) 28px,
    var(--resize-rail) calc(100% - 28px),
    transparent 100%
  );
}
.pane-divider-vertical::before {
  left: 10px;
  right: 10px;
  top: 50%;
  height: 1px;
  transform: translateY(-50%) scaleX(0.96);
  background: linear-gradient(
    to right,
    transparent 0%,
    var(--resize-rail) 28px,
    var(--resize-rail) calc(100% - 28px),
    transparent 100%
  );
}
.pane-divider::after {
  content: '';
  position: absolute;
  top: 50%;
  left: 50%;
  border-radius: 999px;
  background: var(--resize-pill);
  box-shadow: 0 0 0 1px var(--resize-pill-ring);
  opacity: 0;
  pointer-events: none;
  transition:
    opacity var(--motion-quick) var(--ease-standard),
    transform var(--motion-base) var(--ease-spring-smooth),
    width var(--motion-quick) var(--ease-standard),
    height var(--motion-base) var(--ease-spring-smooth),
    background-color var(--motion-quick) var(--ease-standard);
}
.pane-divider-horizontal::after {
  width: 3px;
  height: 32px;
  transform: translate(-50%, -50%) scaleY(0.55);
}
.pane-divider-vertical::after {
  width: 32px;
  height: 3px;
  transform: translate(-50%, -50%) scaleX(0.55);
}
.pane-divider-horizontal:hover::before,
.pane-divider-horizontal:focus-visible::before,
.pane-divider-horizontal.pane-divider-resizing::before {
  opacity: 1;
  transform: translateX(-50%) scaleY(1);
}
.pane-divider-vertical:hover::before,
.pane-divider-vertical:focus-visible::before,
.pane-divider-vertical.pane-divider-resizing::before {
  opacity: 1;
  transform: translateY(-50%) scaleX(1);
}
.pane-divider-horizontal:focus-visible::before,
.pane-divider-horizontal.pane-divider-resizing::before {
  --resize-rail: var(--resize-rail-active);
  width: 2px;
}
.pane-divider-vertical:focus-visible::before,
.pane-divider-vertical.pane-divider-resizing::before {
  --resize-rail: var(--resize-rail-active);
  height: 2px;
}
.pane-divider-horizontal:hover::after {
  opacity: 1;
  transform: translate(-50%, -50%) scaleY(1);
}
.pane-divider-vertical:hover::after {
  opacity: 1;
  transform: translate(-50%, -50%) scaleX(1);
}
.pane-divider-horizontal:focus-visible::after,
.pane-divider-horizontal.pane-divider-resizing::after {
  width: 4px;
  height: 44px;
  background: var(--resize-pill-active);
  opacity: 1;
  transform: translate(-50%, -50%) scaleY(1);
}
.pane-divider-vertical:focus-visible::after,
.pane-divider-vertical.pane-divider-resizing::after {
  width: 44px;
  height: 4px;
  background: var(--resize-pill-active);
  opacity: 1;
  transform: translate(-50%, -50%) scaleX(1);
}
@media (forced-colors: active) {
  .pane-divider:hover::before,
  .pane-divider:focus-visible::before,
  .pane-divider.pane-divider-resizing::before,
  .pane-divider:hover::after,
  .pane-divider:focus-visible::after,
  .pane-divider.pane-divider-resizing::after {
    background: Highlight;
  }
}
.workspace-panes-resizing { user-select: none; }
.workspace-panes-resizing-horizontal,
.workspace-panes-resizing-horizontal * { cursor: col-resize !important; }
.workspace-panes-resizing-vertical,
.workspace-panes-resizing-vertical * { cursor: row-resize !important; }
.workspace-panes-resizing :deep(.document-layout) { pointer-events: none; }
.pane-dock-region { position: absolute; pointer-events: none; }
.pane-dock-preview {
  position: absolute;
  z-index: 20;
  pointer-events: none;
  border-radius: 7px;
  background: color-mix(in srgb, var(--green) 20%, var(--paper));
  display: grid;
  place-items: center;
  overflow: hidden;
  animation: workspace-pane-preview-enter var(--motion-base, 220ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1));
  transition:
    left var(--motion-base, 220ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1)),
    top var(--motion-base, 220ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1)),
    width var(--motion-base, 220ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1)),
    height var(--motion-base, 220ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1));
}
.pane-dock-preview-has-live {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: stretch;
  border-radius: 0;
  background: var(--workbench-front, var(--paper));
  container-type: size;
  --workspace-pane-tabbar-height: var(--workbench-tabbar-height);
}
.pane-dock-preview-has-live:has(> .workspace-tabbar) > .workspace-pane-surface {
  top: var(--workspace-pane-tabbar-height);
}
.pane-dock-preview-has-live.pane-dock-right { border-left: 1px solid var(--line); }
.pane-dock-preview-has-live.pane-dock-left { border-right: 1px solid var(--line); }
.pane-dock-preview-has-live.pane-dock-bottom { border-top: 1px solid var(--line); }
.pane-dock-preview-has-live.pane-dock-top { border-bottom: 1px solid var(--line); }
.pane-dock-preview-live {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  opacity: 0.94;
  pointer-events: none;
}
.pane-dock-preview > span {
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--paper);
  color: var(--green);
  font-size: 12px;
}
.workspace-pane-tabbar-preview {
  pointer-events: none;
  background: var(--workbench-back);
}
.workspace-pane-tabbar-preview::before {
  content: '';
  position: absolute;
  z-index: 1;
  top: 0;
  bottom: 0;
  left: 0;
  border-left: 1px solid var(--line);
  pointer-events: none;
}
.workspace-pane-tabbar.workspace-pane-tabbar-preview-left::before {
  left: auto;
  right: 0;
}
.workspace-tabbar-preview {
  height: 100%;
  background: var(--workbench-back);
}
.workspace-tabbar-preview-inline {
  flex: 0 0 var(--workbench-tabbar-height);
}
.workspace-layout-animating:not(.workspace-layout-resizing) .workspace-pane,
.workspace-layout-animating:not(.workspace-layout-resizing) .pane-divider {
  transition:
    left var(--motion-spring, 320ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1)),
    top var(--motion-spring, 320ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1)),
    width var(--motion-spring, 320ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1)),
    height var(--motion-spring, 320ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1));
}
.workspace-layout-animating:not(.workspace-layout-resizing) .workspace-pane-tabbar {
  transition:
    left var(--motion-spring, 320ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1)),
    width var(--motion-spring, 320ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1));
}
.workspace-pane-entering {
  animation: workspace-pane-enter var(--motion-base, 220ms) var(--ease-spring-smooth, cubic-bezier(0.22, 1, 0.36, 1));
}
@keyframes workspace-pane-enter {
  from { opacity: 0.01; scale: 0.985; }
  to { opacity: 1; scale: 1; }
}
@keyframes workspace-pane-preview-enter {
  from { opacity: 0; scale: 0.97; }
  to { opacity: 1; scale: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .workspace-layout-animating .workspace-pane,
  .workspace-layout-animating .pane-divider,
  .workspace-layout-animating .workspace-pane-tabbar,
  .pane-dock-preview {
    transition: none;
    animation: none;
  }
  .workspace-pane-entering { animation: none; }
}
:global(:root[data-motion='reduced']) .workspace-layout-animating .workspace-pane,
:global(:root[data-motion='reduced']) .workspace-layout-animating .pane-divider,
:global(:root[data-motion='reduced']) .workspace-layout-animating .workspace-pane-tabbar,
:global(:root[data-motion='reduced']) .pane-dock-preview {
  transition: none;
  animation: none;
}
:global(:root[data-motion='reduced']) .workspace-pane-entering { animation: none; }
.workspace-panes-multiple :deep(.editor-scroll) {
  --document-inset-start: clamp(18px, 5cqw, 60px);
  --document-inset-end: clamp(18px, 5cqw, 60px);
  padding: 28px var(--document-inset-end) 50px var(--document-inset-start);
}
.workspace-panes-multiple :deep(.editor-scroll:has(.document-cover)) { padding-top: 0; }
.workspace-panes-multiple :deep(.document-title-input),
.workspace-panes-multiple :deep(.document-title-mirror) { font-size: clamp(24px, 5cqw, 36px); }
.workspace-panes-multiple :deep(.editor-toolbar) { height: auto; min-height: 44px; flex-wrap: wrap; padding: 6px 10px; white-space: nowrap; }
.workspace-panes-multiple :deep(.editor-toolbar > *) { flex-shrink: 0; }
.workspace-panes-multiple :deep(.blank-tab-actions) { white-space: normal; }
.workspace-panes .workspace-pane :deep(.topbar),
.workspace-panes .pane-dock-preview-has-live :deep(.topbar) { padding-inline: 8px; gap: 6px; }
/* Navigation keeps its normal height and alignment in every docking mode.
   Its bottom gutter already separates the rows; do not add a second one. */
@media (pointer: fine) and (min-width: 701px) {
  .workspace-pane,
  .pane-dock-preview-has-live {
    --topbar-height: 36px;
  }
  .workspace-pane:has(.switchable-toolbar),
  .pane-dock-preview-has-live:has(.switchable-toolbar) {
    --inspector-top: calc(var(--workspace-pane-tabbar-height) + var(--topbar-height) + 33px + 16px);
  }
  .workspace-pane :deep(.editor-toolbar.switchable-toolbar),
  .pane-dock-preview-has-live :deep(.editor-toolbar.switchable-toolbar) {
    height: auto;
    min-height: 33px;
    padding-block: 0 3px;
  }
}
.workspace-panes-multiple :deep(.document-dropdown) { max-height: calc(100cqh - 100px); overflow-y: auto; overscroll-behavior: contain; }
.workspace-panes-multiple :deep(.calendar-topbar-controls) { min-width: 0; flex-wrap: wrap; }
.workspace-panes-multiple :deep(.topbar:has(.calendar-topbar-controls)) { height: auto; min-height: var(--topbar-height); flex-wrap: wrap; padding-block: 6px; }
.workspace-panes-multiple :deep(.topbar:has(.calendar-topbar-controls) .topbar-right) { flex-shrink: 1; min-width: 0; flex-wrap: wrap; }
@container (max-width: 560px) {
  .workspace-panes-multiple :deep(.breadcrumb:has(.breadcrumb-current) .breadcrumb-workspace),
  .workspace-panes-multiple :deep(.breadcrumb:has(.breadcrumb-current) .breadcrumb-workspace + svg),
  .workspace-panes-multiple :deep(.breadcrumb:has(.breadcrumb-current) .breadcrumb-demo-badge + svg) { display: none; }
  .workspace-panes-multiple :deep(.topbar-right) { gap: 2px; }
  .workspace-panes-multiple :deep(.topbar-right > .demo-badge),
  .workspace-panes-multiple :deep(.topbar-right > .local-badge) { margin-right: 0; font-size: 10px; }
  .workspace-panes-multiple :deep(.calendar-topbar-period) { display: none; }
}
}
</style>
