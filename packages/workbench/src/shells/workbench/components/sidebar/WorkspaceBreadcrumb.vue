<script setup lang="ts">
import { useWindowContext } from '../../windows/context';
const { window, document } = useWindowContext();

import { isKeyboardEvent } from '../../../../primitives/dom-realm';
import { vSurfaceMotion } from '../../../../primitives/surface-motion';
import { t } from '../../../../i18n/i18n';
import LoadingSkeleton from '../LoadingSkeleton.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch, type Component, type ObjectDirective } from 'vue';
import { getActivePinia } from 'pinia';
import { Check, ChevronRight, Ellipsis } from 'lucide-vue-next';
import { indexFolderHomes, type FolderHomeFileName } from '../../../../shell/contracts/workspace-settings';
import { basename, isMarkdown, isDataTableFilePath, isWorkspaceInternalPath, parentPath, type FileEntry } from '@tano.page/protocol';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import { FILE_ICON_SIZES } from '../../../../file-icons/registry';
import type { WorkbenchButterflyPerch } from '../../../../shell/contributions/types';
import type { BreadcrumbContextTarget } from '../../navigation/breadcrumb-context';

const NOOP_PERCH_DIRECTIVE: ObjectDirective<HTMLElement, WorkbenchButterflyPerch | undefined> = {};
const contributions = getActivePinia() ? useWorkbenchContributions() : undefined;
const vButterflyPerch = contributions?.service('assistant')?.createPerchDirective() ?? NOOP_PERCH_DIRECTIVE;
const workspaceIconComponent = computed(() => contributions?.get('regions', 'workspace-icon')?.component);
const resourceIconComponent = computed(() => contributions?.get('regions', 'resource-icon')?.component);
const documentFileIconComponent = computed(() => contributions?.get('regions', 'document-file-icon')?.component);

const props = defineProps<{
  loading?: boolean;
  workspaceId?: string;
  workspaceName: string;
  workspaceIcon?: string;
  workspaceMode?: 'demo' | 'web' | 'local' | 'ssh';
  hideWorkspace?: boolean;
  entries: FileEntry[];
  folderHomeFileName?: FolderHomeFileName;
  documentIcons?: Readonly<Record<string, string>>;
  loadDocumentIcon?: (file: FileEntry, signal: AbortSignal) => Promise<string>;
  path?: string;
  directory?: boolean;
  pages?: { id: string; label: string; icon?: Component; current?: boolean; disabled?: boolean }[];
  demoLabel?: string | null;
  readOnly?: boolean;
  perch?: WorkbenchButterflyPerch;
}>();
const emit = defineEmits<{
  open: [file: FileEntry];
  openDirectory: [path: string];
  navigate: [id: string];
  contextMenu: [target: BreadcrumbContextTarget, event: MouseEvent | KeyboardEvent];
}>();
const menuId = useId();
const root = ref<HTMLElement>();
const menu = ref<HTMLElement>();
const opened = ref(false);
const menuMode = ref<'directory' | 'collapsed'>('directory');
const anchorKey = ref('');
const folder = ref('');
const position = ref({ left: '0px', top: '0px' });
let trigger: HTMLButtonElement | undefined;
const currentFile = computed(() => props.entries.find(entry => entry.kind === 'file' && entry.path === props.path));
const homes = computed(() => indexFolderHomes(props.entries, props.folderHomeFileName));
const logicalPath = computed(() => props.path ?? '');
const parts = computed(() => {
  const names = logicalPath.value.split('/').filter(Boolean);
  if (!props.directory && props.path && homes.value.get(parentPath(props.path))?.path === props.path) names.pop();
  return names.map((name, index, all) => {
    const path = all.slice(0, index + 1).join('/');
    return { name, path, current: index === all.length - 1, directory: !!props.directory || index < all.length - 1 || homes.value.has(path), home: homes.value.get(path) };
  });
});

type BreadcrumbPart = typeof parts.value[number];
type BreadcrumbPage = NonNullable<typeof props.pages>[number];
type CollapsibleItem =
  | { key: string; measureKey: string; kind: 'workspace'; label: string }
  | { key: string; measureKey: string; kind: 'page'; label: string; page: BreadcrumbPage }
  | { key: string; measureKey: string; kind: 'part'; label: string; part: BreadcrumbPart };

const collapsibleItems = computed<CollapsibleItem[]>(() => {
  if (props.loading) return [];
  const items: CollapsibleItem[] = [];
  const pageList = props.pages ?? [];
  const partList = parts.value;
  if (partList.length > 0) {
    if (!props.hideWorkspace) {
      items.push({
        key: 'workspace',
        measureKey: `workspace:${props.workspaceName}:${props.demoLabel ?? ''}`,
        kind: 'workspace',
        label: props.workspaceName,
      });
    }
    for (const page of pageList) {
      items.push({
        key: `page:${page.id}`,
        measureKey: `page:${page.id}:${page.label}`,
        kind: 'page',
        label: page.label,
        page,
      });
    }
    for (const part of partList.slice(0, -1)) {
      items.push({
        key: `part:${part.path}`,
        measureKey: `part:${part.path}:${part.name}:${part.home?.id ?? ''}`,
        kind: 'part',
        label: part.name,
        part,
      });
    }
  } else if (pageList.length > 0) {
    if (!props.hideWorkspace) {
      items.push({
        key: 'workspace',
        measureKey: `workspace:${props.workspaceName}:${props.demoLabel ?? ''}`,
        kind: 'workspace',
        label: props.workspaceName,
      });
    }
    for (const page of pageList.slice(0, -1)) {
      items.push({
        key: `page:${page.id}`,
        measureKey: `page:${page.id}:${page.label}`,
        kind: 'page',
        label: page.label,
        page,
      });
    }
  }
  return items;
});

const collapsedCount = ref(0);
const collapsedItems = computed(() =>
  collapsibleItems.value.slice(0, Math.min(collapsedCount.value, collapsibleItems.value.length)),
);
const collapsedKeys = computed(() => new Set(collapsedItems.value.map(item => item.key)));
const lastCollapsed = computed(() => collapsedItems.value.at(-1));
const collapsedTooltip = computed(() => collapsedItems.value.map(item => item.label).join(' / '));
const lastPageKey = computed(() => props.pages?.length ? `page:${props.pages[props.pages.length - 1]!.id}` : undefined);

const measuredWidths = new Map<string, number>();
let ellipsisWidth = 24;
let separatorWidth = 14;
let resizeObserver: ResizeObserver | undefined;
let measureRaf: number | undefined;
let rafPending = false;
const observedElements = new Set<Element>();

function elementWidth(el: Element): number {
  const rectWidth = el.getBoundingClientRect().width;
  if (rectWidth > 0) return rectWidth;
  return (el as HTMLElement).offsetWidth || 0;
}

function naturalElementWidth(el: HTMLElement): number {
  let width = elementWidth(el);
  const label = Array.from(el.children).filter(child => child.tagName === 'SPAN').at(-1) as HTMLElement | undefined;
  if (label && label.scrollWidth > label.clientWidth) {
    width += label.scrollWidth - label.clientWidth;
  }
  const maxWidth = Number.parseFloat(window.getComputedStyle(el).maxWidth);
  if (Number.isFinite(maxWidth) && maxWidth > 0) {
    width = Math.min(width, maxWidth);
  }
  return Math.ceil(width);
}

function getAvailableWidth(): number {
  const nav = root.value;
  if (!nav) return 0;
  const parent = nav.parentElement;
  if (!parent) return nav.clientWidth || elementWidth(nav);

  const parentStyle = window.getComputedStyle(parent);
  const parentWidth = parent.clientWidth || elementWidth(parent);
  if (parentWidth <= 0) return nav.clientWidth || elementWidth(nav);

  const padLeft = Number.parseFloat(parentStyle.paddingLeft) || 0;
  const padRight = Number.parseFloat(parentStyle.paddingRight) || 0;
  let available = parentWidth - padLeft - padRight;

  const navStyle = window.getComputedStyle(nav);
  if (parentStyle.display.includes('flex')) {
    const gap = Number.parseFloat(parentStyle.columnGap || parentStyle.gap) || 0;
    let siblingCount = 0;
    for (const child of Array.from(parent.children)) {
      if (child === nav) continue;
      const childStyle = window.getComputedStyle(child);
      if (childStyle.display === 'none' || childStyle.position === 'absolute' || childStyle.position === 'fixed') continue;
      available -= elementWidth(child);
      siblingCount += 1;
    }
    available -= gap * siblingCount;
  }

  const maxWidth = Number.parseFloat(navStyle.maxWidth);
  if (Number.isFinite(maxWidth) && maxWidth > 0) {
    available = Math.min(available, maxWidth);
  }
  return Math.max(0, Math.floor(available));
}

function updateCollapse() {
  const nav = root.value;
  const items = collapsibleItems.value;
  if (!nav || !items.length) {
    collapsedCount.value = 0;
    return;
  }

  const navStyle = window.getComputedStyle(nav);
  const navGap = Number.parseFloat(navStyle.columnGap || navStyle.gap) || 0;
  const triggerByKey = new Map<string, HTMLElement>();
  const sepByKey = new Map<string, HTMLElement>();
  let tailWidth = 0;
  let tailChildCount = 0;

  for (const child of Array.from(nav.children)) {
    const el = child as HTMLElement;
    const style = window.getComputedStyle(el);
    if (style.display === 'none') continue;
    if (el.dataset.breadcrumbEllipsis !== undefined) {
      const w = naturalElementWidth(el);
      if (w > 0) ellipsisWidth = w;
      continue;
    }
    if (el.dataset.breadcrumbEllipsisSep !== undefined) {
      const w = naturalElementWidth(el);
      if (w > 0) separatorWidth = w;
      continue;
    }
    const key = el.dataset.breadcrumbKey;
    if (key) {
      triggerByKey.set(key, el);
      continue;
    }
    const sepKey = el.dataset.breadcrumbSep;
    if (sepKey) {
      sepByKey.set(sepKey, el);
      const w = naturalElementWidth(el);
      if (w > 0) separatorWidth = w;
      continue;
    }
    tailWidth += naturalElementWidth(el);
    tailChildCount += 1;
  }

  for (const item of items) {
    const triggerEl = triggerByKey.get(item.key);
    if (!triggerEl) continue;
    const sepEl = sepByKey.get(item.key);
    const width = naturalElementWidth(triggerEl) + (sepEl ? naturalElementWidth(sepEl) : 0);
    if (width > 0) {
      const childCount = sepEl ? 2 : 1;
      measuredWidths.set(item.measureKey, width + childCount * navGap);
    }
  }

  if (collapsedCount.value > 0 && items.some(item => !measuredWidths.has(item.measureKey))) {
    collapsedCount.value = 0;
    void nextTick(() => updateCollapse());
    return;
  }

  const available = getAvailableWidth();
  if (available <= 0) {
    collapsedCount.value = 0;
    return;
  }

  const widths = items.map(item => measuredWidths.get(item.measureKey) ?? 0);
  if (widths.every(width => width === 0)) {
    collapsedCount.value = 0;
    return;
  }

  const tailTotal = tailWidth + Math.max(0, tailChildCount - 1) * navGap;
  const sumAll = widths.reduce((total, width) => total + width, 0);
  if (sumAll + tailTotal <= available) {
    collapsedCount.value = 0;
    return;
  }

  const ellipsisGroupWidth = ellipsisWidth + separatorWidth + 2 * navGap;
  let remaining = sumAll;
  let nextCollapsed = items.length;
  for (let i = 0; i < items.length; i++) {
    remaining -= widths[i]!;
    if (ellipsisGroupWidth + remaining + tailTotal <= available) {
      nextCollapsed = i + 1;
      break;
    }
  }
  collapsedCount.value = nextCollapsed;
}

function scheduleCollapseUpdate() {
  if (typeof window.requestAnimationFrame !== 'function') {
    updateCollapse();
    return;
  }
  if (rafPending) return;
  rafPending = true;
  measureRaf = window.requestAnimationFrame(() => {
    rafPending = false;
    measureRaf = undefined;
    updateCollapse();
  });
}

function syncResizeObserver() {
  const Observer = (window as Window & typeof globalThis).ResizeObserver;
  if (typeof Observer !== 'function' || !root.value) return;
  const observer = resizeObserver ?? (resizeObserver = new Observer(() => scheduleCollapseUpdate()));
  const targets = new Set<Element>([root.value]);
  const parent = root.value.parentElement;
  if (parent) {
    targets.add(parent);
    for (const child of Array.from(parent.children)) targets.add(child);
  }
  for (const el of observedElements) {
    if (!targets.has(el)) {
      observer.unobserve(el);
      observedElements.delete(el);
    }
  }
  for (const el of targets) {
    if (!observedElements.has(el)) {
      observer.observe(el);
      observedElements.add(el);
    }
  }
}
const workspaceSplit = computed(() => homes.value.has('') && parts.value.length > 0);
function isSplitPart(part: BreadcrumbPart) {
  return !!part.home && !part.current;
}
function activateWorkspace(event: MouseEvent | KeyboardEvent) {
  if (!props.workspaceId) return;
  if (workspaceSplit.value) {
    close();
    emit('openDirectory', '');
    return;
  }
  show(event, 'workspace', '');
}
function activatePart(part: typeof parts.value[number], event?: MouseEvent | KeyboardEvent) {
  if (part.directory) {
    if (!isSplitPart(part) && event) {
      show(event, part.path, part.path);
      return;
    }
    close();
    emit('openDirectory', part.path);
    return;
  }
  close();
  if (currentFile.value) emit('open', currentFile.value);
}
function isContextKey(event: KeyboardEvent) {
  return !event.isComposing && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'));
}
function openWorkspaceContext(event: MouseEvent | KeyboardEvent) {
  if (!props.workspaceId) return;
  event.preventDefault();
  event.stopPropagation();
  close();
  emit('contextMenu', { kind: 'workspace', current: !!props.directory && !props.path }, event);
}
function openPartContext(part: typeof parts.value[number], event: MouseEvent | KeyboardEvent) {
  if (part.directory) {
    const entry = props.entries.find(item => item.kind === 'directory' && item.path === part.path);
    event.preventDefault();
    event.stopPropagation();
    close();
    emit('contextMenu', { kind: 'directory', path: part.path, file: entry, current: part.current }, event);
    return;
  }
  if (!currentFile.value) return;
  event.preventDefault();
  event.stopPropagation();
  close();
  emit('contextMenu', { kind: 'file', file: currentFile.value, current: part.current }, event);
}
function openMenuEntryContext(entry: FileEntry, event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  close();
  emit(
    'contextMenu',
    entry.kind === 'directory'
      ? { kind: 'directory', path: entry.path, file: entry, current: !!props.directory && entry.path === props.path }
      : { kind: 'file', file: entry, current: !props.directory && entry.path === props.path },
    event,
  );
}
function workspaceKeydown(event: KeyboardEvent) {
  if (isContextKey(event)) openWorkspaceContext(event);
}
function partKeydown(part: typeof parts.value[number], event: KeyboardEvent) {
  if (isContextKey(event)) openPartContext(part, event);
}
const children = computed(() => props.entries
  .filter(entry => !isWorkspaceInternalPath(entry.path) && parentPath(entry.path) === folder.value)
  .sort((a, b) => a.kind !== b.kind ? (a.kind === 'directory' ? -1 : 1)
    : a.name.localeCompare(b.name, 'zh-CN', { numeric: true })));
const folderLabel = computed(() => folder.value ? basename(folder.value) : props.workspaceName);
const fileLabel = (entry: FileEntry) => entry.kind === 'file' && (isMarkdown(entry.path) || isDataTableFilePath(entry.path))
  ? entry.name.replace(/(\.table\.json|\.(md|markdown))$/i, '') : entry.name;

function close(restoreFocus = false) {
  opened.value = false;
  if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
}
function placeMenu() {
  if (!opened.value || !trigger || !menu.value) return;
  const anchor = trigger.getBoundingClientRect();
  const bounds = menu.value.getBoundingClientRect();
  const edge = 8;
  position.value = {
    left: `${Math.max(edge, Math.min(anchor.left, window.innerWidth - bounds.width - edge))}px`,
    top: `${Math.max(edge, Math.min(anchor.bottom + 6, window.innerHeight - bounds.height - edge))}px`,
  };
  menu.value.dataset.surfaceSide = parseFloat(position.value.top) < anchor.top ? 'up' : 'down';
}
function rows() {
  return [...(menu.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
}
async function focusEntry(path?: string, last = false) {
  await nextTick();
  if (!opened.value) return;
  placeMenu();
  const items = rows();
  const selected = path ? items.find(item => item.dataset.path === path) : undefined;
  (selected ?? (last ? items.at(-1) : items[0]) ?? menu.value)?.focus({ preventScroll: true });
  selected?.scrollIntoView?.({ block: 'nearest' });
}
function show(event: MouseEvent | KeyboardEvent, key: string, directory: string) {
  if (opened.value && menuMode.value === 'directory' && anchorKey.value === key && event.type === 'click') {
    close(true);
    return;
  }
  trigger = event.currentTarget as HTMLButtonElement;
  menuMode.value = 'directory';
  anchorKey.value = key;
  folder.value = directory;
  opened.value = true;
  void focusEntry(props.path, isKeyboardEvent(event) && event.key === 'ArrowUp');
}
function showCollapsed(event: MouseEvent | KeyboardEvent) {
  if (opened.value && menuMode.value === 'collapsed' && event.type === 'click') {
    close(true);
    return;
  }
  trigger = event.currentTarget as HTMLButtonElement;
  menuMode.value = 'collapsed';
  anchorKey.value = 'collapsed';
  opened.value = true;
  void focusEntry(undefined, isKeyboardEvent(event) && event.key === 'ArrowUp');
}
function activateCollapsedItem(item: CollapsibleItem) {
  if (item.kind === 'workspace') {
    if (!props.workspaceId) return;
    if (homes.value.has('')) {
      close(true);
      emit('openDirectory', '');
    } else {
      menuMode.value = 'directory';
      folder.value = '';
      void focusEntry(props.path);
    }
  } else if (item.kind === 'part') {
    if (item.part.directory && !item.part.home) {
      menuMode.value = 'directory';
      folder.value = item.part.path;
      void focusEntry(props.path);
    } else {
      close(true);
      activatePart(item.part);
    }
  } else if (!item.page.disabled) {
    close(true);
    emit('navigate', item.page.id);
  }
}
function openCollapsedItemContext(item: CollapsibleItem, event: MouseEvent) {
  if (item.kind === 'workspace') {
    openWorkspaceContext(event);
  } else if (item.kind === 'part') {
    openPartContext(item.part, event);
  } else {
    event.preventDefault();
    event.stopPropagation();
  }
}
function choose(entry: FileEntry) {
  if (entry.kind === 'directory') {
    const home = homes.value.get(entry.path);
    if (home && home.path !== props.path) {
      close(true);
      emit('openDirectory', entry.path);
    } else {
      folder.value = entry.path;
      void focusEntry(props.path);
    }
    return;
  }
  close(true);
  emit('open', entry);
}
function goBack() {
  if (!folder.value) return;
  const previous = folder.value;
  folder.value = parentPath(previous);
  void focusEntry(previous);
}
function menuKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  event.stopPropagation();
  if (event.key === 'Escape') {
    event.preventDefault();
    close(true);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    if (menuMode.value === 'collapsed') close(true);
    else if (folder.value) goBack();
    else close(true);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
    if (menuMode.value === 'collapsed') {
      const key = (document.activeElement as HTMLElement)?.dataset.collapsedKey;
      const item = collapsedItems.value.find(entry => entry.key === key);
      if (item?.kind === 'workspace' && props.workspaceId) {
        menuMode.value = 'directory';
        folder.value = '';
        void focusEntry(props.path);
      } else if (item?.kind === 'part' && item.part.directory) {
        menuMode.value = 'directory';
        folder.value = item.part.path;
        void focusEntry(props.path);
      }
      return;
    }
    const path = (document.activeElement as HTMLElement)?.dataset.path;
    const entry = children.value.find(item => item.path === path && item.kind === 'directory');
    if (entry) {
      folder.value = entry.path;
      void focusEntry(props.path);
    }
  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const items = rows();
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[index]?.focus();
  } else if (event.key === 'Tab') {
    // Return to the trigger before the browser advances focus out of the menu.
    close(true);
  }
}
function outside(event: Event) {
  if (!root.value?.contains(event.target as Node) && !menu.value?.contains(event.target as Node)) close();
}
function onScroll(event: Event) {
  if (!menu.value?.contains(event.target as Node)) placeMenu();
}
function onResize() {
  placeMenu();
  scheduleCollapseUpdate();
}
watch(() => [props.workspaceId, props.path, logicalPath.value], () => close());
watch(collapsedItems, (items) => {
  if (opened.value && menuMode.value === 'collapsed' && !items.length) close();
});
watch(
  () => [
    props.loading,
    props.workspaceName,
    props.demoLabel,
    props.hideWorkspace,
    props.path,
    props.directory,
    props.pages,
    collapsibleItems.value.map(item => item.measureKey).join('|'),
  ],
  () => {
    collapsedCount.value = 0;
    void nextTick(() => {
      syncResizeObserver();
      updateCollapse();
    });
  },
  { flush: 'post' },
);
watch(children, async () => {
  if (!opened.value || menuMode.value !== 'directory') return;
  if (folder.value && !props.entries.some(entry => entry.kind === 'directory' && entry.path === folder.value)) {
    close(true);
    return;
  }
  await nextTick();
  placeMenu();
  if (document.activeElement === document.body) void focusEntry();
});
onMounted(() => {
  window.addEventListener('pointerdown', outside, true);
  window.addEventListener('focusin', outside);
  window.addEventListener('resize', onResize);
  window.addEventListener('scroll', onScroll, true);
  syncResizeObserver();
  void nextTick(() => updateCollapse());
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('focusin', outside);
  window.removeEventListener('resize', onResize);
  window.removeEventListener('scroll', onScroll, true);
  if (measureRaf !== undefined) window.cancelAnimationFrame(measureRaf);
  rafPending = false;
  measureRaf = undefined;
  resizeObserver?.disconnect();
  observedElements.clear();
});

</script>

<template>
  <nav ref="root" class="breadcrumb" :aria-label="t('当前位置')">
    <LoadingSkeleton v-if="loading" class="breadcrumb-loading" :rows="1" />
    <template v-else-if="collapsedItems.length">
      <button
        type="button"
        class="breadcrumb-trigger breadcrumb-ellipsis"
        data-breadcrumb-ellipsis
        :data-tooltip="collapsedTooltip"
        :aria-label="t('已折叠的路径')"
        aria-haspopup="menu"
        :aria-expanded="opened && menuMode === 'collapsed'"
        :aria-controls="opened && menuMode === 'collapsed' ? menuId : undefined"
        @click="showCollapsed($event)"
        @keydown.down.prevent.stop="showCollapsed($event)"
        @keydown.up.prevent.stop="showCollapsed($event)"
        @keydown.esc.stop.prevent="close(true)"
      >
        <Ellipsis :size="14" :stroke-width="1.6" aria-hidden="true" />
      </button>
      <button
        v-if="lastCollapsed?.kind === 'workspace'"
        type="button"
        class="breadcrumb-separator breadcrumb-menu-trigger"
        data-breadcrumb-ellipsis-sep
        :disabled="!workspaceId"
        :aria-label="t('浏览目录：{0}', [workspaceName])"
        aria-haspopup="menu"
        :aria-expanded="opened && menuMode === 'directory' && anchorKey === 'workspace'"
        :aria-controls="opened && menuMode === 'directory' && anchorKey === 'workspace' ? menuId : undefined"
        @click="show($event, 'workspace', '')"
        @keydown.down.prevent.stop="show($event, 'workspace', '')"
        @keydown.up.prevent.stop="show($event, 'workspace', '')"
        @keydown.esc.stop.prevent="close(true)"
      >
        <ChevronRight :size="12" aria-hidden="true" />
      </button>
      <button
        v-else-if="lastCollapsed?.kind === 'part'"
        type="button"
        class="breadcrumb-separator breadcrumb-menu-trigger"
        data-breadcrumb-ellipsis-sep
        :aria-label="t('浏览目录：{0}', [lastCollapsed.part.path])"
        aria-haspopup="menu"
        :aria-expanded="opened && menuMode === 'directory' && anchorKey === lastCollapsed.part.path"
        :aria-controls="opened && menuMode === 'directory' && anchorKey === lastCollapsed.part.path ? menuId : undefined"
        @click="show($event, lastCollapsed.part.path, lastCollapsed.part.path)"
        @keydown.down.prevent.stop="show($event, lastCollapsed.part.path, lastCollapsed.part.path)"
        @keydown.up.prevent.stop="show($event, lastCollapsed.part.path, lastCollapsed.part.path)"
        @keydown.esc.stop.prevent="close(true)"
      >
        <ChevronRight :size="12" aria-hidden="true" />
      </button>
      <ChevronRight v-else :size="12" class="breadcrumb-separator" data-breadcrumb-ellipsis-sep aria-hidden="true" />
    </template>
    <button v-if="!loading && !hideWorkspace && !collapsedKeys.has('workspace')" type="button" class="breadcrumb-trigger breadcrumb-workspace"
      :class="{ 'demo-badge breadcrumb-demo-badge': demoLabel, 'is-sole': !parts.length && !pages?.length }"
      :data-breadcrumb-key="collapsibleItems.some(item => item.key === 'workspace') ? 'workspace' : undefined"
      :disabled="!workspaceId" :data-tooltip="demoLabel ? t('浏览器演示 · 数据仅保存在本浏览器') : workspaceName"
      :aria-label="workspaceSplit ? t('打开文件夹：{0}', [workspaceName]) : t('浏览目录：{0}', [workspaceName])"
      :aria-current="directory && !path ? 'page' : undefined"
      :aria-haspopup="workspaceSplit ? undefined : 'menu'"
      :aria-expanded="!workspaceSplit ? (opened && menuMode === 'directory' && anchorKey === 'workspace') : undefined"
      :aria-controls="!workspaceSplit && opened && menuMode === 'directory' && anchorKey === 'workspace' ? menuId : undefined"
      @click="activateWorkspace($event)"
      @contextmenu="openWorkspaceContext"
      @keydown="workspaceKeydown"
      @keydown.down.prevent.stop="!workspaceSplit && show($event, 'workspace', '')"
      @keydown.up.prevent.stop="!workspaceSplit && show($event, 'workspace', '')"
      @keydown.esc.stop.prevent="close(true)">
      <span class="breadcrumb-workspace-label">{{ workspaceName }}</span>
    </button>
    <template v-if="!loading && !hideWorkspace && !collapsedKeys.has('workspace')">
      <button v-if="workspaceSplit" type="button" class="breadcrumb-separator breadcrumb-menu-trigger"
        :data-breadcrumb-sep="collapsibleItems.some(item => item.key === 'workspace') ? 'workspace' : undefined"
        :disabled="!workspaceId" :aria-label="t('浏览目录：{0}', [workspaceName])" aria-haspopup="menu"
        :aria-expanded="opened && menuMode === 'directory' && anchorKey === 'workspace'" :aria-controls="opened && menuMode === 'directory' && anchorKey === 'workspace' ? menuId : undefined"
        @click="show($event, 'workspace', '')" @keydown.down.prevent.stop="show($event, 'workspace', '')"
        @keydown.up.prevent.stop="show($event, 'workspace', '')" @keydown.esc.stop.prevent="close(true)">
        <ChevronRight :size="12" aria-hidden="true" />
      </button>
      <span v-else class="breadcrumb-separator breadcrumb-separator-static"
        :class="{ 'is-expanded': opened && menuMode === 'directory' && anchorKey === 'workspace' }"
        :data-breadcrumb-sep="collapsibleItems.some(item => item.key === 'workspace') ? 'workspace' : undefined"
        aria-hidden="true">
        <ChevronRight :size="12" />
      </span>
    </template>
    <slot />
    <template v-for="(page, index) in pages" :key="page.id">
      <template v-if="!collapsedKeys.has(`page:${page.id}`)">
        <ChevronRight v-if="index > 0 && !collapsedKeys.has(`page:${pages![index - 1]!.id}`)" :size="12" class="breadcrumb-separator"
          :data-breadcrumb-sep="collapsibleItems.some(item => item.key === `page:${pages![index - 1]!.id}`) ? `page:${pages![index - 1]!.id}` : undefined"
          aria-hidden="true" />
        <component :is="page.current ? 'span' : 'button'" class="breadcrumb-trigger breadcrumb-page"
          :class="{ 'breadcrumb-current': page.current }" :type="page.current ? undefined : 'button'"
          :data-breadcrumb-key="collapsibleItems.some(item => item.key === `page:${page.id}`) ? `page:${page.id}` : undefined"
          :aria-current="page.current ? 'page' : undefined" :disabled="page.current ? undefined : page.disabled"
          :title="page.label" @click="!page.current && !page.disabled && emit('navigate', page.id)">
          <span>{{ page.label }}</span>
        </component>
      </template>
    </template>
    <template v-for="(part, index) in parts" :key="part.path">
      <template v-if="!collapsedKeys.has(`part:${part.path}`)">
        <ChevronRight v-if="index === 0 && lastPageKey && !collapsedKeys.has(lastPageKey)" :size="12" class="breadcrumb-separator"
          :data-breadcrumb-sep="collapsibleItems.some(item => item.key === lastPageKey) ? lastPageKey : undefined"
          aria-hidden="true" />
        <button type="button" class="breadcrumb-trigger" :class="{ 'breadcrumb-current': part.current }"
          :data-breadcrumb-key="!part.current ? `part:${part.path}` : undefined"
          v-butterfly-perch="part.current ? perch : undefined"
          :data-tooltip="part.home?.path ?? part.path"
          :aria-label="part.directory ? (isSplitPart(part) ? t('打开文件夹：{0}', [part.path]) : t('浏览目录：{0}', [part.path])) : part.name"
          :aria-current="part.current ? 'page' : undefined"
          :aria-haspopup="part.directory && !isSplitPart(part) ? 'menu' : undefined"
          :aria-expanded="part.directory && !isSplitPart(part) ? (opened && menuMode === 'directory' && anchorKey === part.path) : undefined"
          :aria-controls="part.directory && !isSplitPart(part) && opened && menuMode === 'directory' && anchorKey === part.path ? menuId : undefined"
          @click="activatePart(part, $event)"
          @contextmenu="openPartContext(part, $event)"
          @keydown="partKeydown(part, $event)"
          @keydown.down.prevent.stop="part.directory && !isSplitPart(part) && show($event, part.path, part.path)"
          @keydown.up.prevent.stop="part.directory && !isSplitPart(part) && show($event, part.path, part.path)"
          @keydown.esc.stop.prevent="close(true)">
          <span>{{ !part.home && part.current && (isMarkdown(part.path) || isDataTableFilePath(part.path)) ? part.name.replace(/(\.table\.json|\.(md|markdown))$/i, '') : part.name }}</span>
        </button>
        <template v-if="part.directory">
          <button v-if="isSplitPart(part)" type="button" class="breadcrumb-separator breadcrumb-menu-trigger"
            :data-breadcrumb-sep="!part.current ? `part:${part.path}` : undefined"
            :aria-label="t('浏览目录：{0}', [part.path])" aria-haspopup="menu"
            :aria-expanded="opened && menuMode === 'directory' && anchorKey === part.path" :aria-controls="opened && menuMode === 'directory' && anchorKey === part.path ? menuId : undefined"
            @click="show($event, part.path, part.path)" @keydown.down.prevent.stop="show($event, part.path, part.path)"
            @keydown.up.prevent.stop="show($event, part.path, part.path)" @keydown.esc.stop.prevent="close(true)">
            <ChevronRight :size="12" aria-hidden="true" />
          </button>
          <span v-else class="breadcrumb-separator breadcrumb-separator-static"
            :class="{ 'is-expanded': opened && menuMode === 'directory' && anchorKey === part.path }"
            :data-breadcrumb-sep="!part.current ? `part:${part.path}` : undefined"
            aria-hidden="true">
            <ChevronRight :size="12" />
          </span>
        </template>
      </template>
    </template>
    <slot name="status" />
  </nav>
  <Teleport :to="document.body">
    <div v-surface-motion="'WorkspaceBreadcrumb:0'" v-if="opened" :key="`${menuMode}:${anchorKey}`" :id="menuId" ref="menu" class="dropdown compact-action-menu breadcrumb-menu" data-surface-role="popover" :style="position"
      role="menu" :aria-label="menuMode === 'collapsed' ? t('已折叠的路径') : t('浏览目录：{0}', [folderLabel])" tabindex="-1" @contextmenu.stop.prevent @keydown="menuKeydown">
      <div v-if="menuMode === 'collapsed'" class="breadcrumb-menu-list panel-scrollbar">
        <button
          v-for="item in collapsedItems"
          :key="item.key"
          type="button"
          class="breadcrumb-menu-entry"
          role="menuitem"
          :data-collapsed-key="item.key"
          :data-tooltip="item.kind === 'part' ? (item.part.home?.path ?? item.part.path) : item.label"
          :disabled="(item.kind === 'workspace' && !workspaceId) || (item.kind === 'page' && item.page.disabled)"
          @click="activateCollapsedItem(item)"
          @contextmenu="openCollapsedItemContext(item, $event)"
        >
          <span v-if="item.kind === 'workspace'" class="breadcrumb-workspace-icon" aria-hidden="true">
            <component :is="workspaceIconComponent" v-if="workspaceIconComponent" :icon="workspaceIcon" :mode="workspaceMode" :size="FILE_ICON_SIZES.breadcrumb" :stroke-width="1.6" />
          </span>
          <component
            :is="item.page.icon"
            v-else-if="item.kind === 'page' && item.page.icon"
            :size="FILE_ICON_SIZES.breadcrumb"
            :stroke-width="1.6"
            aria-hidden="true"
          />
          <component
            :is="documentFileIconComponent"
            v-else-if="item.kind === 'part' && item.part.home && documentFileIconComponent"
            :file="item.part.home"
            :icon="documentIcons?.[item.part.home.id]"
            :load="loadDocumentIcon"
            :resource="{ path: item.part.path, name: item.part.name, kind: 'directory', folderHome: true, expanded: true }"
            :size="FILE_ICON_SIZES.breadcrumb"
          />
          <component
            :is="resourceIconComponent"
            v-else-if="item.kind === 'part' && resourceIconComponent"
            :path="item.part.path"
            :name="item.part.name"
            :kind="item.part.directory ? 'directory' : 'file'"
            :expanded="true"
            :size="FILE_ICON_SIZES.breadcrumb"
          />
          <span>{{ item.label }}</span>
        </button>
      </div>
      <div v-else class="breadcrumb-menu-list panel-scrollbar">
        <button v-for="entry in children" :key="entry.id" type="button" class="breadcrumb-menu-entry"
          :class="{ 'is-current': entry.path === path }" role="menuitem" :data-path="entry.path"
          :data-tooltip="entry.name" :aria-current="entry.path === path ? 'page' : undefined"
          @click="choose(entry)"
          @contextmenu="openMenuEntryContext(entry, $event)">
          <component
            :is="documentFileIconComponent"
            v-if="entry.kind === 'directory' && homes.get(entry.path) && documentFileIconComponent"
            :file="homes.get(entry.path)!" :icon="documentIcons?.[homes.get(entry.path)!.id]"
            :load="loadDocumentIcon"
            :resource="{ path: entry.path, name: entry.name, kind: 'directory', folderHome: true, expanded: true }"
            :size="FILE_ICON_SIZES.breadcrumb"
          />
          <component
            :is="documentFileIconComponent"
            v-else-if="entry.kind === 'file' && (isMarkdown(entry.path) || isDataTableFilePath(entry.path)) && documentFileIconComponent"
            :file="entry" :icon="documentIcons?.[entry.id]"
            :load="isMarkdown(entry.path) ? loadDocumentIcon : undefined"
            :size="FILE_ICON_SIZES.breadcrumb"
          />
          <component :is="resourceIconComponent" v-else-if="resourceIconComponent" :path="entry.path" :name="entry.name" :kind="entry.kind" :expanded="true" :size="FILE_ICON_SIZES.breadcrumb" />
          <span>{{ fileLabel(entry) }}</span>
          <Check v-if="entry.kind === 'file' && entry.path === path" :size="14" class="breadcrumb-menu-trailing" />
          <ChevronRight v-else-if="entry.kind === 'directory' && (!homes.has(entry.path) || homes.get(entry.path)?.path === path)" :size="12" class="breadcrumb-menu-trailing" aria-hidden="true" />
        </button>
        <p v-if="!children.length" class="breadcrumb-menu-empty">{{ t('此目录为空') }}</p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
@layer components {
/* Breadcrumb labels use a smaller UI face than the file tree. Its visible
   glyphs sit lower in the line box, so it needs its own optical correction. */
.breadcrumb, .breadcrumb-menu { --navigation-icon-offset-y: 1.5px; }
.breadcrumb { gap: 0; }
.breadcrumb-loading { width: 160px; }
.breadcrumb-loading :deep(.tano-skeleton-list) { padding: 0 6px; gap: 0; }
.breadcrumb-loading :deep(.tano-skeleton-bar) { height: 12px; margin: 0; width: 100%; }
.breadcrumb > .breadcrumb-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  min-width: 0;
  margin: 0;
  padding: 4px 5px;
  border-radius: 6px;
  color: inherit;
  font-size: inherit;
  text-align: left;
  transition: background-color var(--motion-quick, 140ms) var(--ease-standard, ease), color var(--motion-quick, 140ms) var(--ease-standard, ease);
}
.breadcrumb > .breadcrumb-current { color: var(--text); flex-shrink: 1; }
.breadcrumb > .breadcrumb-workspace { max-width: 220px; }
.breadcrumb > .breadcrumb-workspace.is-sole { flex-shrink: 1; }
.breadcrumb > .breadcrumb-ellipsis {
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  flex-shrink: 0;
}
.breadcrumb-workspace-icon { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex-shrink: 0; border-radius: 3px; }
.breadcrumb-trigger > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.breadcrumb-trigger > svg, .breadcrumb-separator { flex-shrink: 0; }
.breadcrumb-trigger > .document-file-icon, .breadcrumb-menu-entry > .document-file-icon { flex-shrink: 0; }
.breadcrumb-trigger > svg,
.breadcrumb-trigger > .document-file-icon,
.breadcrumb-workspace-icon,
.breadcrumb > svg.breadcrumb-separator,
.breadcrumb-menu-trigger > svg,
.breadcrumb :deep(.document-status-trigger > svg),
.breadcrumb-menu-entry > svg,
.breadcrumb-menu-entry > .document-file-icon { translate: 0 var(--navigation-icon-offset-y, 0.5px); }
button.breadcrumb-trigger:hover, .breadcrumb-trigger[aria-expanded='true'] { background: var(--hover); }
.breadcrumb-trigger:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; }
.breadcrumb > .breadcrumb-menu-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  width: 14px;
  height: 24px;
  margin: 0;
  padding: 0;
  border-radius: 5px;
  color: inherit;
  transition: background-color var(--motion-quick, 140ms) var(--ease-standard, ease), color var(--motion-quick, 140ms) var(--ease-standard, ease);
}
.breadcrumb-menu-trigger > svg,
.breadcrumb-separator-static > svg {
  transition: transform var(--motion-quick, 140ms) var(--ease-standard, ease);
}
.breadcrumb-menu-trigger:hover, .breadcrumb-menu-trigger[aria-expanded='true'] { background: var(--hover); }
.breadcrumb-menu-trigger:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; }
.breadcrumb-menu-trigger[aria-expanded='true'] > svg,
.breadcrumb-separator-static.is-expanded > svg { transform: rotate(90deg); }
.breadcrumb > .breadcrumb-separator-static {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  width: 14px;
  height: 24px;
  margin: 0;
  padding: 0;
  color: inherit;
  pointer-events: none;
}
.breadcrumb-separator-static > svg { translate: 0 var(--navigation-icon-offset-y, 0.5px); }
.breadcrumb-menu {
  position: fixed;
  z-index: 75;
  display: flex;
  flex-direction: column;
  width: max-content;
  min-width: 184px;
  max-width: min(260px, calc(100vw - 16px));
  max-height: min(380px, calc(100dvh - 16px));
}
.breadcrumb-menu:focus {
  outline: none;
}
.breadcrumb-menu-list {
  min-height: 0;
  margin-right: -4px;
  padding-right: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.breadcrumb-menu-entry > svg, .breadcrumb-menu-entry > .document-file-icon, .breadcrumb-menu-entry > .breadcrumb-workspace-icon { flex-shrink: 0; color: var(--muted); }
.breadcrumb-menu-entry > .breadcrumb-workspace-icon { width: 14px; height: 14px; }
.breadcrumb-menu-entry > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.breadcrumb-menu-trailing { margin-left: auto; }
.breadcrumb-menu-entry.is-current { background: var(--surface); }
.breadcrumb-menu-entry.is-current > .breadcrumb-menu-trailing { color: var(--green); }
.breadcrumb-menu-entry:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; background: var(--hover); }
.breadcrumb-menu-empty { margin: 0; padding: 12px 7px; color: var(--muted); font-size: 12px; text-align: center; }
@media (max-width: 700px) {
  .breadcrumb > .breadcrumb-workspace { max-width: 100px; flex-shrink: 1; }
  .breadcrumb > .breadcrumb-trigger:not(.breadcrumb-workspace):not(.breadcrumb-current):not(.breadcrumb-page):not(.breadcrumb-ellipsis),
  .breadcrumb > .breadcrumb-separator { display: none; }
  .breadcrumb > .breadcrumb-ellipsis + .breadcrumb-separator,
  .breadcrumb > .breadcrumb-separator:has(+ .breadcrumb-current),
  .breadcrumb > .breadcrumb-current + .breadcrumb-separator { display: inline-flex; }
}
}
</style>
