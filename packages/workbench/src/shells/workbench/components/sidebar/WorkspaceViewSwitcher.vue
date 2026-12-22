<script setup lang="ts">
import { useWindowContext } from '../../windows/context';
const { window, document } = useWindowContext();

import { isNode } from '../../../../primitives/dom-realm';
import { vSurfaceMotion } from '../../../../primitives/surface-motion';
import { t } from '../../../../i18n/i18n';
import { useWorkbenchStore, type WorkspaceViewSwitcherStorePort } from '../../../../shell/contracts/workbench-store';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import { sidebarNavigation } from '../../navigation/placement';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch, type Component } from 'vue';
import { applyOverlayToWorkspaceViews } from '../../navigation/overlay-mapping';
import { Check, Ellipsis, FolderOpen, Puzzle } from 'lucide-vue-next';
import { vUiNode } from '../../../../ui-tree/vue';
const store = useWorkbenchStore<WorkspaceViewSwitcherStorePort>();
const contributions = useWorkbenchContributions();
const props = defineProps<{
  active: boolean;
  modelValue: string;
  extraViews?: readonly { id: string; label: string; icon: Component }[];
}>();
const emit = defineEmits<{ open: []; 'update:modelValue': [value: string] }>();
const views = computed(() => {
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
type View = (typeof views.value)[number];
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
const selected = computed(() => views.value.find(view => view.id === props.modelValue) ?? views.value[0]);

const visibleTabCount = computed(() => {
  const total = views.value.length;
  if (total <= 1) return total;
  const width = availableWidth.value;
  if (width <= 0) {
    return total <= FALLBACK_MAX_TABS ? total : FALLBACK_MAX_TABS - 1;
  }
  const activeWidth = estimateActiveTabWidth(selected.value?.label ?? '');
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
  const activeIndex = all.findIndex(view => view.id === selected.value?.id);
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
const tablist = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const menuElement = ref<HTMLElement>();
const position = ref<{ left: number; top: number; width: number; maxHeight: number }>();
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
async function open() {
  if (!trigger.value) return;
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
/** Roving focus across the tab row: arrows move, Enter/Space activate (manual activation). */
function tabKeydown(event: KeyboardEvent) {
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
function outside(event: Event) {
  if (isNode(event.target) && (trigger.value?.contains(event.target) || menuElement.value?.contains(event.target))) return;
  close();
}
function dismiss() {
  close();
}
watch(() => props.active, (active) => {
  if (!active) close();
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
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('click', outside, true);
  window.addEventListener('contextmenu', outside, true);
  window.addEventListener('scroll', outside, true);
  window.addEventListener('resize', dismiss);
});
onBeforeUnmount(() => {
  widthObserver?.disconnect();
  widthObserver = undefined;
  window.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('click', outside, true);
  window.removeEventListener('contextmenu', outside, true);
  window.removeEventListener('scroll', outside, true);
  window.removeEventListener('resize', dismiss);
});
</script>

<template>
  <div
    ref="tablist"
    v-ui-node="{ id: 'sidebar:nav', parent: 'sidebar', kind: 'section', label: t('侧栏分区导航'), defaultAction: false }"
    class="workspace-view-tabs"
    role="tablist"
    :aria-label="t('侧边栏视图')"
    @keydown="tabKeydown"
  >
    <button
      v-for="item in tabs"
      :key="item.id"
      v-ui-node="{
        id: `sidebar:nav:${item.id}`,
        parent: 'sidebar:nav',
        kind: 'nav_item',
        label: item.label,
        state: { active: item.id === selected.id, sectionId: item.id },
        defaultAction: item.id !== selected.id,
      }"
      type="button"
      role="tab"
      class="workspace-view-tab"
      :aria-selected="item.id === selected.id"
      :tabindex="item.id === selected.id ? 0 : -1"
      :aria-label="item.label"
      :data-tooltip="item.id === selected.id ? undefined : item.label"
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
        :aria-checked="item.id === modelValue" @click="select(item.id, true)">
        <component :is="item.icon" :id="pluginId(item)" :size="15" aria-hidden="true" />
        <span class="workspace-view-menu-label">{{ item.label }}</span>
        <Check v-if="item.id === modelValue" :size="14" aria-hidden="true" />
      </button>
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
@media (prefers-reduced-motion: reduce) {
  .workspace-view-tab > span { transition: none; }
}
</style>
