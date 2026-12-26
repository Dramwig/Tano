<script setup lang="ts">
import { useWindowContext } from '../../windows/context';
const { window, document } = useWindowContext();

import { isElement, isMouseEvent, isNode } from '../../../../primitives/dom-realm';
import { vSurfaceMotion } from '../../../../primitives/surface-motion';
import ShortcutHint from '../../../../primitives/ShortcutHint.vue';
import { t } from '../../../../i18n/i18n';
import { useWorkbenchStore, type WorkspaceViewSwitcherStorePort } from '../../../../shell/contracts/workbench-store';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import { sidebarNavigation } from '../../navigation/placement';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch, type Component } from 'vue';
import { applyOverlayToWorkspaceViews } from '../../navigation/overlay-mapping';
import { Check, Ellipsis, FolderOpen, Puzzle } from 'lucide-vue-next';
import { vUiNode } from '../../../../ui-tree/vue';

const VIEW_VISIBILITY_PREFERENCE_KEY = 'tano.preference.sidebarHiddenViewTabs';
const VISIBILITY_CHANGED_EVENT = 'tano:button-visibility-changed';

const store = useWorkbenchStore<WorkspaceViewSwitcherStorePort>();
const contributions = useWorkbenchContributions();
const props = defineProps<{
  active: boolean;
  modelValue: string;
  extraViews?: readonly { id: string; label: string; icon: Component }[];
  canHideSidebar?: boolean;
  hideSidebarShortcut?: string;
}>();
const emit = defineEmits<{
  open: [];
  'update:modelValue': [value: string];
  'hide-sidebar': [];
}>();

function readHiddenViews(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(VIEW_VISIBILITY_PREFERENCE_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

const hiddenViews = ref<string[]>(readHiddenViews());

function persistHiddenViews(next: string[]) {
  hiddenViews.value = next;
  try {
    window.localStorage.setItem(VIEW_VISIBILITY_PREFERENCE_KEY, JSON.stringify(next));
  } catch {
    // Keep the preference for this session when device storage is unavailable.
  }
  window.dispatchEvent(
    new CustomEvent(VISIBILITY_CHANGED_EVENT, {
      detail: { key: VIEW_VISIBILITY_PREFERENCE_KEY, hidden: next },
    }),
  );
}

const allViews = computed(() => {
  const base = [
    { id: 'repository', label: t('文件'), icon: FolderOpen },
    ...sidebarNavigation(contributions).flatMap(item =>
      item.workspaceIcon && item.available !== false
        ? [{ id: item.id, label: item.label, icon: item.workspaceIcon, open: item.open }]
        : [],
    ),
    ...(contributions.get('navigation', 'plugin-views') ? store.pluginViews : [])
      .filter(view => view.location === 'sidebar').map(view => ({
        id: `plugin-sidebar:${view.key}`,
        label: view.label,
        icon: contributions.service('plugins')?.iconComponent ?? Puzzle,
        pluginId: view.pluginId,
      })),
    ...(props.extraViews ?? []),
  ];
  const snapshot = store.overlaySnapshot;
  return applyOverlayToWorkspaceViews(base, snapshot?.hiddenSidebarItems, snapshot?.sidebarOrder);
});

const views = computed(() => {
  if (!hiddenViews.value.length) return allViews.value;
  const hiddenSet = new Set(hiddenViews.value);
  const visible = allViews.value.filter(view => !hiddenSet.has(view.id));
  return visible.length ? visible : allViews.value.slice(0, 1);
});

const visibleViewIds = computed(() => new Set(views.value.map(view => view.id)));
const hasHiddenViews = computed(() => views.value.length < allViews.value.length);

function isViewVisible(id: string): boolean {
  return visibleViewIds.value.has(id);
}

function canHideView(id: string): boolean {
  return isViewVisible(id) && views.value.length > 1;
}

type View = (typeof allViews.value)[number];
// Views stay on one row of icon tabs. When the sidebar is narrower than the row needs,
// trailing tabs automatically collapse into the overflow menu (VS Code activity-bar style)
// and reappear as the sidebar widens.
const FALLBACK_MAX_TABS = 6;
const TAB_ICON_WIDTH = 28;
const TAB_GAP = 2;
const TAB_STEP = TAB_ICON_WIDTH + TAB_GAP;

function estimateActiveTabWidth(label: string): number {
  let textWidth = 0;
  for (const ch of label) {
    textWidth += ch.charCodeAt(0) > 0x2e7f ? 13 : 7.5;
  }
  // Icon slot (28px) + label margin-left (6px) + text width + breathing room (4px)
  return Math.ceil(TAB_ICON_WIDTH + 10 + textWidth);
}

const availableWidth = ref(0);
const selected = computed(() => {
  const current = views.value.find(view => view.id === props.modelValue);
  if (current) return current;
  if (allViews.value.some(view => view.id === props.modelValue)) return undefined;
  return views.value[0];
});

const visibleTabCount = computed(() => {
  const total = views.value.length;
  if (total <= 1) return total;
  const width = availableWidth.value;
  if (width <= 0) {
    return total <= FALLBACK_MAX_TABS ? total : FALLBACK_MAX_TABS - 1;
  }
  const activeWidth = selected.value ? estimateActiveTabWidth(selected.value.label) : TAB_ICON_WIDTH;
  const fullRowWidth = activeWidth + (total - 1) * TAB_STEP;
  if (fullRowWidth <= width) return total;
  // When overflowing, the trailing overflow button occupies either one icon slot (if active tab
  // is visible) or the active tab width (if active tab is in overflow); in both cases the row
  // takes `activeWidth + leadingCount * TAB_STEP`.
  const leading = Math.floor((width - activeWidth) / TAB_STEP);
  return Math.max(1, Math.min(total - 1, leading));
});

const layout = computed(() => {
  const all = views.value;
  const count = visibleTabCount.value;
  if (count >= all.length) {
    return { tabs: all, overflow: [] as View[] };
  }
  const activeIndex = selected.value ? all.findIndex(view => view.id === selected.value?.id) : -1;
  if (activeIndex < count) {
    return { tabs: all.slice(0, count), overflow: all.slice(count) };
  }
  // VS Code activity-bar behavior: an active tab chosen from the overflow menu
  // occupies the last visible slot while the displaced tab moves to the top of
  // the overflow menu, and the trailing "..." trigger always remains "...".
  return {
    tabs: [...all.slice(0, Math.max(0, count - 1)), all[activeIndex]],
    overflow: [...all.slice(Math.max(0, count - 1), activeIndex), ...all.slice(activeIndex + 1)],
  };
});

const tabs = computed(() => layout.value.tabs);
const overflow = computed(() => layout.value.overflow);
const pluginId = (view: View) => ('pluginId' in view ? String(view.pluginId) : undefined);

const menuId = useId();
const contextMenuId = useId();
const tablist = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const menuElement = ref<HTMLElement>();
const contextMenuElement = ref<HTMLElement>();
const position = ref<{ left: number; top: number; width: number; maxHeight: number }>();
const contextMenu = ref<{
  x: number;
  y: number;
  target?: { id: string; label: string };
} | null>(null);
let contextReturnFocus: HTMLElement | null = null;
let widthObserver: ResizeObserver | undefined;

function measureAvailableWidth() {
  const el = tablist.value;
  if (!el) return;
  const width = el.clientWidth || el.getBoundingClientRect().width;
  if (width > 0) availableWidth.value = width;
}
function close(restoreFocus = false) {
  position.value = undefined;
  if (restoreFocus) trigger.value?.focus({ preventScroll: true });
}
function closeContextMenu(restoreFocus = false) {
  if (!contextMenu.value) return;
  contextMenu.value = null;
  if (restoreFocus) {
    void nextTick(() => {
      const target = contextReturnFocus?.isConnected
        ? contextReturnFocus
        : (tablist.value?.querySelector<HTMLButtonElement>('[aria-selected="true"], button') ?? tablist.value);
      target?.focus({ preventScroll: true });
    });
  }
}
async function open() {
  if (!trigger.value) return;
  closeContextMenu();
  emit('open');
  const rect = trigger.value.getBoundingClientRect();
  const width = Math.min(240, window.innerWidth - 16);
  const top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 48));
  position.value = {
    left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
    top,
    width,
    maxHeight: Math.min(360, window.innerHeight - top - 8),
  };
  await nextTick();
  menuElement.value
    ?.querySelector<HTMLButtonElement>('[aria-checked="true"], button')
    ?.focus({ preventScroll: true });
}
function openContextMenu(
  event: MouseEvent | KeyboardEvent,
  target?: { id: string; label: string },
  returnFocusTarget?: HTMLElement | null,
) {
  event.preventDefault();
  close();
  emit('open');
  const eventTarget = isElement(event.target) ? event.target : null;
  const focusedButton = eventTarget?.closest<HTMLElement>('button') ?? null;
  contextReturnFocus = returnFocusTarget ?? focusedButton ?? tablist.value ?? null;
  const anchorRect = (focusedButton ?? tablist.value)?.getBoundingClientRect();
  const x = isMouseEvent(event) ? event.clientX : (anchorRect?.left ?? 8);
  const y = isMouseEvent(event) ? event.clientY : (anchorRect?.bottom ?? 8);
  contextMenu.value = {
    x: Math.max(8, x),
    y: Math.max(8, y),
    target,
  };
  void nextTick(() => {
    const element = contextMenuElement.value;
    if (!element || !contextMenu.value) return;
    contextMenu.value = {
      ...contextMenu.value,
      x: Math.max(8, Math.min(x, window.innerWidth - element.offsetWidth - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - element.offsetHeight - 8)),
    };
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  });
}
function onTablistContextMenu(event: MouseEvent) {
  const tabButton = isElement(event.target)
    ? event.target.closest<HTMLButtonElement>('button[data-view-id]')
    : null;
  const viewId = tabButton?.dataset.viewId;
  const targetView = viewId ? allViews.value.find(view => view.id === viewId) : undefined;
  openContextMenu(
    event,
    targetView ? { id: targetView.id, label: targetView.label } : undefined,
    tabButton ?? (isElement(event.target) ? event.target.closest<HTMLButtonElement>('button') : null),
  );
}
function toggle() {
  if (position.value) close();
  else void open();
}
function select(id: string, fromMenu = false) {
  if (fromMenu) close(true);
  const item = views.value.find(view => view.id === id);
  if (item && 'open' in item && typeof item.open === 'function') {
    item.open();
    return;
  }
  if (id !== props.modelValue) emit('update:modelValue', id);
}
function hideView(id: string) {
  if (!canHideView(id)) return;
  const nextHidden = hiddenViews.value.includes(id)
    ? hiddenViews.value
    : [...hiddenViews.value, id];
  persistHiddenViews(nextHidden);
  if (props.modelValue === id) {
    const fallback = views.value[0];
    if (fallback) select(fallback.id);
  }
  closeContextMenu(true);
}
function toggleViewVisibility(id: string) {
  if (isViewVisible(id)) {
    hideView(id);
    return;
  }
  const visibleNow = visibleViewIds.value;
  const nextHidden = hiddenViews.value.filter(value => value !== id && !visibleNow.has(value));
  persistHiddenViews(nextHidden);
  closeContextMenu(true);
}
function showAllViews() {
  persistHiddenViews([]);
  closeContextMenu(true);
}
function hideSidebar() {
  closeContextMenu(false);
  emit('hide-sidebar');
}
/** Roving focus across the tab row: arrows move, Enter/Space activate (manual activation). */
function tabKeydown(event: KeyboardEvent) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    const focusedButton = isElement(event.target)
      ? event.target.closest<HTMLButtonElement>('button')
      : null;
    const viewId = focusedButton?.dataset.viewId;
    const targetView = viewId ? allViews.value.find(view => view.id === viewId) : undefined;
    openContextMenu(
      event,
      targetView ? { id: targetView.id, label: targetView.label } : undefined,
      focusedButton,
    );
    return;
  }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const buttons = [...(tablist.value?.querySelectorAll<HTMLButtonElement>(':scope > button') ?? [])];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const next =
    event.key === 'Home' ? 0
      : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
function menuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
  } else if (event.key === 'Tab') {
    close(true);
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...(menuElement.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home' ? 0
        : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
}
function contextMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeContextMenu(true);
  } else if (event.key === 'Tab') {
    closeContextMenu(true);
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...(contextMenuElement.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home' ? 0
        : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
}
function outsidePointer(event: Event) {
  if (!isNode(event.target) || (!trigger.value?.contains(event.target) && !menuElement.value?.contains(event.target))) {
    close();
  }
  if (!isNode(event.target) || !contextMenuElement.value?.contains(event.target)) {
    closeContextMenu();
  }
}
function outsideClick(event: Event) {
  if (!isNode(event.target) || (!trigger.value?.contains(event.target) && !menuElement.value?.contains(event.target))) {
    close();
  }
}
function outsideContext(event: Event) {
  if (!isNode(event.target) || (!trigger.value?.contains(event.target) && !menuElement.value?.contains(event.target))) {
    close();
  }
  if (
    !isNode(event.target) ||
    (!tablist.value?.contains(event.target) && !contextMenuElement.value?.contains(event.target))
  ) {
    closeContextMenu();
  }
}
function outsideScroll(event: Event) {
  if (!isNode(event.target) || (!trigger.value?.contains(event.target) && !menuElement.value?.contains(event.target))) {
    close();
  }
  if (!isNode(event.target) || !contextMenuElement.value?.contains(event.target)) {
    closeContextMenu();
  }
}
function dismiss() {
  close();
  closeContextMenu();
}
function syncHiddenPreference(event: StorageEvent) {
  if (event.key === VIEW_VISIBILITY_PREFERENCE_KEY || event.key === null) {
    hiddenViews.value = readHiddenViews();
  }
}
function syncLocalHiddenPreference(event: Event) {
  const { key, hidden } = (event as CustomEvent<{ key: string; hidden: string[] }>).detail;
  if (key === VIEW_VISIBILITY_PREFERENCE_KEY) {
    hiddenViews.value = [...hidden];
  }
}
watch(() => props.active, (active) => {
  if (!active) dismiss();
  else void nextTick(measureAvailableWidth);
});
watch(() => props.modelValue, dismiss);
watch(() => overflow.value.length, (count) => {
  if (count === 0) close();
});
onMounted(() => {
  measureAvailableWidth();
  if (typeof ResizeObserver !== 'undefined' && tablist.value) {
    widthObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? tablist.value?.clientWidth ?? 0;
      if (width > 0) availableWidth.value = width;
    });
    widthObserver.observe(tablist.value);
  }
  window.addEventListener('pointerdown', outsidePointer, true);
  window.addEventListener('click', outsideClick, true);
  window.addEventListener('contextmenu', outsideContext, true);
  window.addEventListener('scroll', outsideScroll, true);
  window.addEventListener('resize', dismiss);
  window.addEventListener('storage', syncHiddenPreference);
  window.addEventListener(VISIBILITY_CHANGED_EVENT, syncLocalHiddenPreference);
});
onBeforeUnmount(() => {
  widthObserver?.disconnect();
  widthObserver = undefined;
  window.removeEventListener('pointerdown', outsidePointer, true);
  window.removeEventListener('click', outsideClick, true);
  window.removeEventListener('contextmenu', outsideContext, true);
  window.removeEventListener('scroll', outsideScroll, true);
  window.removeEventListener('resize', dismiss);
  window.removeEventListener('storage', syncHiddenPreference);
  window.removeEventListener(VISIBILITY_CHANGED_EVENT, syncLocalHiddenPreference);
});
</script>

<template>
  <div
    ref="tablist"
    v-ui-node="{ id: 'sidebar:nav', parent: 'sidebar', kind: 'section', label: t('侧栏分区导航'), defaultAction: false }"
    class="workspace-view-tabs"
    role="tablist"
    :aria-label="t('侧边栏视图')"
    @contextmenu.prevent="onTablistContextMenu"
    @keydown="tabKeydown"
  >
    <button
      v-for="(item, index) in tabs"
      :key="item.id"
      :data-view-id="item.id"
      v-ui-node="{
        id: `sidebar:nav:${item.id}`,
        parent: 'sidebar:nav',
        kind: 'nav_item',
        label: item.label,
        state: { active: item.id === selected?.id, sectionId: item.id },
        defaultAction: item.id !== selected?.id,
      }"
      type="button"
      role="tab"
      class="workspace-view-tab"
      :aria-selected="item.id === selected?.id"
      :tabindex="selected ? (item.id === selected.id ? 0 : -1) : (index === 0 ? 0 : -1)"
      :aria-label="item.label"
      :data-tooltip="item.id === selected?.id ? undefined : item.label"
      @click="select(item.id)"
    >
      <component :is="item.icon" :id="pluginId(item)" :size="16" :stroke-width="1.7" aria-hidden="true" />
      <span aria-hidden="true"><span>{{ item.label }}</span></span>
    </button>
    <button
      v-if="overflow.length"
      ref="trigger"
      type="button"
      role="tab"
      class="workspace-view-tab"
      :aria-selected="false"
      tabindex="-1"
      :aria-label="t('更多')"
      :data-tooltip="t('更多')"
      aria-haspopup="menu"
      :aria-expanded="!!position"
      :aria-controls="menuId"
      @click="toggle"
      @keydown.down.prevent="open"
    >
      <Ellipsis :size="16" :stroke-width="1.7" aria-hidden="true" />
      <span aria-hidden="true"><span /></span>
    </button>
  </div>
  <Teleport :to="document.body">
    <div v-surface-motion="'WorkspaceViewSwitcher:0'"
      v-if="position"
      :id="menuId"
      ref="menuElement"
      class="dropdown compact-action-menu workspace-view-menu" data-surface-role="popover"
      role="menu"
      :aria-label="t('侧边栏视图')"
      :style="{
        left: `${position.left}px`,
        top: `${position.top}px`,
        width: `${position.width}px`,
        maxHeight: `${position.maxHeight}px`,
      }"
      @keydown="menuKeydown"
    >
      <button v-for="item in overflow" :key="item.id" type="button" role="menuitemradio"
        :aria-checked="item.id === modelValue" @click="select(item.id, true)"
        @contextmenu.stop.prevent="openContextMenu($event, { id: item.id, label: item.label }, trigger)">
        <component :is="item.icon" :id="pluginId(item)" :size="15" aria-hidden="true" />
        <span class="workspace-view-menu-label">{{ item.label }}</span>
        <Check v-if="item.id === modelValue" :size="14" aria-hidden="true" />
      </button>
    </div>
  </Teleport>
  <Teleport :to="document.body">
    <div v-surface-motion="'WorkspaceViewSwitcher:1'"
      v-if="contextMenu"
      :id="contextMenuId"
      ref="contextMenuElement"
      class="dropdown compact-action-menu workspace-view-context-menu" data-surface-role="popover"
      role="menu"
      :aria-label="t('侧边栏视图显示设置')"
      :style="{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }"
      @contextmenu.stop.prevent
      @keydown.stop="contextMenuKeydown"
    >
      <template v-if="contextMenu.target">
        <button
          type="button"
          role="menuitem"
          :disabled="!canHideView(contextMenu.target.id)"
          :data-tooltip="!canHideView(contextMenu.target.id) ? t('至少保留一个视图') : undefined"
          @click="hideView(contextMenu.target.id)"
        >
          <span class="workspace-view-context-check" aria-hidden="true" />
          <span class="workspace-view-context-label">{{ t('隐藏“{0}”', [contextMenu.target.label]) }}</span>
        </button>
        <div class="menu-divider" role="separator" />
      </template>
      <button
        v-for="item in allViews"
        :key="item.id"
        type="button"
        role="menuitemcheckbox"
        :aria-checked="isViewVisible(item.id)"
        :disabled="isViewVisible(item.id) && !canHideView(item.id)"
        :data-tooltip="isViewVisible(item.id) && !canHideView(item.id) ? t('至少保留一个视图') : undefined"
        @click="toggleViewVisibility(item.id)"
      >
        <span class="workspace-view-context-check" aria-hidden="true">
          <Check v-if="isViewVisible(item.id)" :size="14" />
        </span>
        <span class="workspace-view-context-label">{{ item.label }}</span>
      </button>
      <template v-if="hasHiddenViews || canHideSidebar">
        <div class="menu-divider" role="separator" />
        <button
          v-if="hasHiddenViews"
          type="button"
          role="menuitem"
          @click="showAllViews"
        >
          <span class="workspace-view-context-check" aria-hidden="true" />
          <span class="workspace-view-context-label">{{ t('显示全部视图') }}</span>
        </button>
        <button
          v-if="canHideSidebar"
          type="button"
          role="menuitem"
          @click="hideSidebar"
        >
          <span class="workspace-view-context-check" aria-hidden="true" />
          <span class="workspace-view-context-label">{{ t('收起侧栏') }}</span>
          <kbd v-if="hideSidebarShortcut" class="menu-shortcut" aria-hidden="true">
            <ShortcutHint :label="hideSidebarShortcut" />
          </kbd>
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
:deep(.plugin-icon) { width: 16px; height: 16px; }
.workspace-view-tabs {
  display: flex;
  align-items: center;
  flex: 1 1 0;
  gap: 2px;
  min-width: 0;
  min-height: 32px;
  margin-left: -4px;
  overflow: hidden;
}
.workspace-view-tab {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  min-width: 28px;
  height: 28px;
  padding: 0 6px;
  border-radius: 7px;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color 160ms ease, color 160ms ease;
}
.workspace-view-tab > svg,
.workspace-view-tab > :deep(.plugin-icon) {
  flex-shrink: 0;
}
/* The active tab reveals its label so the current view is always named, while inactive tabs stay icon-only. */
.workspace-view-tab > span {
  display: grid;
  grid-template-columns: 0fr;
  overflow: hidden;
  margin-left: 0;
  opacity: 0;
  transition:
    grid-template-columns var(--motion-spring) var(--ease-spring-smooth),
    margin-left var(--motion-spring) var(--ease-spring-smooth),
    opacity var(--motion-base) var(--ease-standard);
}
/* Clip (no ellipsis) so the label slides out cleanly while the column animates open. */
.workspace-view-tab > span > span {
  min-width: 0;
  overflow: hidden;
}
.workspace-view-tab:hover,
.workspace-view-tab[aria-expanded='true'] {
  background: var(--hover);
  color: var(--text);
}
.workspace-view-tab[aria-selected='true'] {
  background: var(--hover);
  color: var(--text);
}
.workspace-view-tab[aria-selected='true'] > span {
  grid-template-columns: 1fr;
  margin-left: 6px;
  opacity: 1;
}
.workspace-view-tab:focus-visible {
  outline: 2px solid var(--text-secondary);
  outline-offset: -2px;
}
.workspace-view-menu {
  position: fixed;
  z-index: 100;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.workspace-view-menu button {
  min-height: 32px;
  padding: 6px 7px;
}
.workspace-view-menu button > svg {
  flex-shrink: 0;
}
.workspace-view-menu button[aria-checked='true'] {
  color: var(--green);
}
.workspace-view-menu-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.workspace-view-context-menu {
  position: fixed;
  z-index: 100;
  min-width: 184px;
  width: max-content;
  max-width: min(260px, calc(100vw - 16px));
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.workspace-view-context-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
}
.workspace-view-context-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .workspace-view-tab > span { transition: none; }
}
</style>
