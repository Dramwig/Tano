<script setup lang="ts">
import { useWindowContext } from '../../windows/context';
const { window, document } = useWindowContext();

import { isKeyboardEvent } from '../../../../primitives/dom-realm';
import { vSurfaceMotion } from '../../../../primitives/surface-motion';
import { t } from '../../../../i18n/i18n';
import LoadingSkeleton from '../LoadingSkeleton.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch, type Component, type ObjectDirective } from 'vue';
import { getActivePinia } from 'pinia';
import { Check, ChevronRight } from 'lucide-vue-next';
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
function activatePart(part: typeof parts.value[number]) {
  close();
  if (part.directory) emit('openDirectory', part.path);
  else if (currentFile.value) emit('open', currentFile.value);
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
  if (opened.value && anchorKey.value === key && event.type === 'click') {
    close(true);
    return;
  }
  trigger = event.currentTarget as HTMLButtonElement;
  anchorKey.value = key;
  folder.value = directory;
  opened.value = true;
  void focusEntry(props.path, isKeyboardEvent(event) && event.key === 'ArrowUp');
}
function choose(entry: FileEntry) {
  close(true);
  if (entry.kind === 'directory') emit('openDirectory', entry.path);
  else emit('open', entry);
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
    if (folder.value) goBack();
    else close(true);
  } else if (event.key === 'ArrowRight') {
    event.preventDefault();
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
watch(() => [props.workspaceId, props.path, logicalPath.value], () => close());
watch(children, async () => {
  if (!opened.value) return;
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
  window.addEventListener('resize', placeMenu);
  window.addEventListener('scroll', onScroll, true);
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('focusin', outside);
  window.removeEventListener('resize', placeMenu);
  window.removeEventListener('scroll', onScroll, true);
});

</script>

<template>
  <nav ref="root" class="breadcrumb" :aria-label="t('当前位置')">
    <LoadingSkeleton v-if="loading" class="breadcrumb-loading" :rows="1" />
    <button v-else-if="!hideWorkspace" type="button" class="breadcrumb-trigger breadcrumb-workspace"
      :class="{ 'demo-badge breadcrumb-demo-badge': demoLabel }"
      :disabled="!workspaceId" :data-tooltip="demoLabel ? t('浏览器演示 · 数据仅保存在本浏览器') : workspaceName"
      :aria-label="t('打开文件夹：{0}', [workspaceName])" :aria-current="directory && !path ? 'page' : undefined"
      @click="close(); emit('openDirectory', '')"
      @contextmenu="openWorkspaceContext"
      @keydown="workspaceKeydown">
      <span class="breadcrumb-workspace-icon" aria-hidden="true"><component :is="workspaceIconComponent" v-if="workspaceIconComponent" :icon="workspaceIcon" :mode="workspaceMode" :size="FILE_ICON_SIZES.breadcrumb" :stroke-width="1.6" /></span>
      <span class="breadcrumb-workspace-label">{{ workspaceName }}</span>
    </button>
      <button v-if="!loading && !hideWorkspace" type="button" class="breadcrumb-separator breadcrumb-menu-trigger"
        :disabled="!workspaceId" :aria-label="t('浏览目录：{0}', [workspaceName])" aria-haspopup="menu"
        :aria-expanded="opened && anchorKey === 'workspace'" :aria-controls="opened && anchorKey === 'workspace' ? menuId : undefined"
        @click="show($event, 'workspace', '')" @keydown.down.prevent.stop="show($event, 'workspace', '')"
        @keydown.up.prevent.stop="show($event, 'workspace', '')" @keydown.esc.stop.prevent="close(true)">
        <ChevronRight :size="12" aria-hidden="true" />
      </button>
    <slot />
    <template v-for="(page, index) in pages" :key="page.id">
      <ChevronRight v-if="index > 0" :size="12" class="breadcrumb-separator" aria-hidden="true" />
      <component :is="page.current ? 'span' : 'button'" class="breadcrumb-trigger breadcrumb-page"
        :class="{ 'breadcrumb-current': page.current }" :type="page.current ? undefined : 'button'"
        :aria-current="page.current ? 'page' : undefined" :disabled="page.current ? undefined : page.disabled"
        :title="page.label" @click="!page.current && !page.disabled && emit('navigate', page.id)">
        <component :is="page.icon" v-if="page.icon" :size="FILE_ICON_SIZES.breadcrumb" :stroke-width="1.6" aria-hidden="true" />
        <span>{{ page.label }}</span>
      </component>
    </template>
    <template v-for="(part, index) in parts" :key="part.path">
      <ChevronRight v-if="index === 0 && pages?.length" :size="12" class="breadcrumb-separator" aria-hidden="true" />
      <button type="button" class="breadcrumb-trigger" :class="{ 'breadcrumb-current': part.current }"
        v-butterfly-perch="part.current ? perch : undefined"
        :data-tooltip="part.home?.path ?? part.path" :aria-label="part.directory ? t('打开文件夹：{0}', [part.path]) : part.name"
        :aria-current="part.current ? 'page' : undefined"
        @click="activatePart(part)"
        @contextmenu="openPartContext(part, $event)"
        @keydown="partKeydown(part, $event)">
        <component
          :is="documentFileIconComponent"
          v-if="part.home && documentFileIconComponent" :file="part.home" :icon="documentIcons?.[part.home.id]" :load="loadDocumentIcon"
          :resource="{ path: part.path, kind: 'directory', folderHome: true, expanded: true }"
          :size="FILE_ICON_SIZES.breadcrumb"
        />
        <component
          :is="documentFileIconComponent"
          v-else-if="part.current && currentFile && (isMarkdown(part.path) || isDataTableFilePath(part.path)) && documentFileIconComponent"
          :key="`${workspaceId}:${currentFile.id}`"
          :file="currentFile" :icon="documentIcons?.[currentFile.id]"
          :load="isMarkdown(part.path) ? loadDocumentIcon : undefined"
          :size="FILE_ICON_SIZES.breadcrumb"
        />
        <component :is="resourceIconComponent" v-else-if="resourceIconComponent" :path="part.path" :kind="part.directory ? 'directory' : 'file'" :expanded="true" :size="FILE_ICON_SIZES.breadcrumb" />
        <span>{{ !part.home && part.current && (isMarkdown(part.path) || isDataTableFilePath(part.path)) ? part.name.replace(/(\.table\.json|\.(md|markdown))$/i, '') : part.name }}</span>
      </button>
      <button v-if="part.directory" type="button" class="breadcrumb-separator breadcrumb-menu-trigger"
        :aria-label="t('浏览目录：{0}', [part.path])" aria-haspopup="menu"
        :aria-expanded="opened && anchorKey === part.path" :aria-controls="opened && anchorKey === part.path ? menuId : undefined"
        @click="show($event, part.path, part.path)" @keydown.down.prevent.stop="show($event, part.path, part.path)"
        @keydown.up.prevent.stop="show($event, part.path, part.path)" @keydown.esc.stop.prevent="close(true)">
        <ChevronRight :size="12" aria-hidden="true" />
      </button>
    </template>
    <slot name="status" />
  </nav>
  <Teleport :to="document.body">
    <div v-surface-motion="'WorkspaceBreadcrumb:0'" v-if="opened" :id="menuId" ref="menu" class="breadcrumb-menu" data-surface-role="popover" :style="position"
      role="menu" :aria-label="t('浏览目录：{0}', [folderLabel])" tabindex="-1" @contextmenu.stop.prevent @keydown="menuKeydown">
      <div class="breadcrumb-menu-list panel-scrollbar">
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
            :size="FILE_ICON_SIZES.directory"
          />
          <component
            :is="documentFileIconComponent"
            v-else-if="entry.kind === 'file' && (isMarkdown(entry.path) || isDataTableFilePath(entry.path)) && documentFileIconComponent"
            :file="entry" :icon="documentIcons?.[entry.id]"
            :load="isMarkdown(entry.path) ? loadDocumentIcon : undefined"
            :size="FILE_ICON_SIZES.directory"
          />
          <component :is="resourceIconComponent" v-else-if="resourceIconComponent" :path="entry.path" :name="entry.name" :kind="entry.kind" :expanded="true" :size="FILE_ICON_SIZES.directory" />
          <span>{{ fileLabel(entry) }}</span>
          <Check v-if="entry.kind === 'file' && entry.path === path" :size="14" class="breadcrumb-menu-trailing" />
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
  min-width: 0;
  margin: 0;
  padding: 4px 5px;
  border-radius: 6px;
  color: inherit;
  font-size: inherit;
  text-align: left;
}
.breadcrumb > .breadcrumb-current { color: var(--text); }
.breadcrumb > .breadcrumb-workspace { max-width: 220px; }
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
}
.breadcrumb-menu-trigger:hover, .breadcrumb-menu-trigger[aria-expanded='true'] { background: var(--hover); }
.breadcrumb-menu-trigger:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; }
.breadcrumb-menu-trigger[aria-expanded='true'] > svg { transform: rotate(90deg); }
.breadcrumb-menu {
  position: fixed;
  z-index: 75;
  display: flex;
  flex-direction: column;
  width: 280px;
  max-width: calc(100vw - 16px);
  max-height: min(380px, calc(100dvh - 16px));
  padding: 5px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
  box-shadow: 0 8px 28px #00000016, 0 2px 6px #00000008;
  color: var(--text);
  font-size: 13px;
}
.breadcrumb-menu-list {
  min-height: 0;
  margin-right: -4px;
  padding-right: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.breadcrumb-menu-entry { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 34px; padding: 7px 9px; border-radius: 7px; text-align: left; }
.breadcrumb-menu-entry > svg, .breadcrumb-menu-entry > .document-file-icon { flex-shrink: 0; color: var(--muted); }
.breadcrumb-menu-entry > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.breadcrumb-menu-trailing { margin-left: auto; }
.breadcrumb-menu-entry.is-current { background: var(--surface); }
.breadcrumb-menu-entry.is-current > .breadcrumb-menu-trailing { color: var(--green); }
.breadcrumb-menu-entry:hover { background: var(--hover); }
.breadcrumb-menu-entry:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; background: var(--hover); }
.breadcrumb-menu-empty { margin: 0; padding: 20px 9px; color: var(--muted); text-align: center; }
@media (max-width: 700px) {
  .breadcrumb > .breadcrumb-workspace { max-width: 100px; flex-shrink: 1; }
  .breadcrumb > .breadcrumb-trigger:not(.breadcrumb-workspace):not(.breadcrumb-current):not(.breadcrumb-page),
  .breadcrumb > .breadcrumb-separator { display: none; }
  .breadcrumb > .breadcrumb-menu-trigger:has(+ .breadcrumb-current),
  .breadcrumb > .breadcrumb-current + .breadcrumb-menu-trigger { display: inline-flex; }
}
}
</style>
