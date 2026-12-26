<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n';
import { computed, inject, nextTick, onBeforeUnmount, provide, ref, watch, type ComputedRef, type Ref } from 'vue';
import { captureList } from '@tano.page/editor/motion';
import { DROP_PLACEHOLDER_PREFIX, flattenFileTree, indexFileTree, isDropPlaceholderId, withFileTreeDropPreview } from '../file-tree-model';
import { warmFileDragIcon } from '../file-drag-image';
import { indexFolderHomes, type FolderHomeFileName } from '../folder-home';
import { treeRowHeight, useFileTreeViewport } from '../file-tree-viewport';
import { isDragWheelGliding } from '@tano.page/workbench/platform/drag-wheel-scroll';
import {
  ChevronRight,
  ChevronDown,
} from 'lucide-vue-next';
import {
  isDataTableFilePath,
  isMarkdown,
  parentPath,
  type FileEntry,
} from '@tano.page/protocol';
import FileTreeRename from './FileTreeRename.vue';
import DocumentFileIcon from '../../documents/components/DocumentFileIcon.vue';
import ResourceIcon from './ResourceIcon.vue';
import { FILE_ICON_SIZES } from '@tano.page/workbench/file-icons/registry';
import LoadingSkeleton from '@tano.page/workbench/components/LoadingSkeleton.vue';

const props = withDefaults(
  defineProps<{
    entries: FileEntry[];
    folderHomeFileName?: FolderHomeFileName;
    revealedHomeId?: string;
    loading?: boolean;
    documentIcons?: Readonly<Record<string, string>>;
    loadDocumentIcon?: (file: FileEntry, signal: AbortSignal) => Promise<string>;
    parent?: string;
    depth?: number;
    selectedIds?: ReadonlySet<string>;
    contextSelected?: string;
    draggedId?: string;
    dropTarget?: string | null;
    /** Placeholder entries previewing where the dragged rows will land. */
    dropPreview?: readonly FileEntry[];
    canDrag?: (file: FileEntry) => boolean;
    renamingId?: string;
    renameEntry?: (file: FileEntry, name: string) => Promise<void>;
    initialCollapsed?: readonly string[];
  }>(),
  {
    parent: '',
    folderHomeFileName: 'README.md',
    depth: 0,
    selectedIds: () => new Set<string>(),
    contextSelected: '',
    draggedId: '',
    dropTarget: null,
    dropPreview: () => [],
  },
);
const emit = defineEmits<{
  open: [file: FileEntry];
  prefetch: [file: FileEntry];
  select: [file: FileEntry, event: MouseEvent];
  context: [file: FileEntry, event: MouseEvent | KeyboardEvent];
  contextBlank: [parent: string, event: MouseEvent];
  dragStart: [file: FileEntry, event: DragEvent];
  dragEnd: [];
  dragOver: [folder: string, event: DragEvent];
  dragLeave: [folder: string, event: DragEvent];
  drop: [folder: string, event: DragEvent];
  renameFinished: [file: FileEntry];
}>();
const hoverExpandDelay = 650;
let hoverExpandTimer: ReturnType<typeof setTimeout> | undefined;
let hoverExpandPath: string | null = null;
const largeTree = computed(() => props.entries.length > 500);
const treeElement = ref<HTMLElement>();
const virtual = computed(() => !props.loading && props.depth === 0 && largeTree.value);
interface FileTreeIndexScope {
  homes: ComputedRef<Map<string, FileEntry>>;
  hiddenHomeIds: ComputedRef<Set<string>>;
  folders: ComputedRef<Map<string, FileEntry[]>>;
  collapsed: Ref<Set<string>>;
  expanded: Ref<Set<string>>;
}
const treeIndexKey = Symbol.for('tano-file-tree-index');
const parentIndex = props.depth > 0 ? inject<FileTreeIndexScope | undefined>(treeIndexKey, undefined) : undefined;
const collapsed = parentIndex?.collapsed ?? ref(new Set<string>(props.initialCollapsed ?? []));
const expanded = parentIndex?.expanded ?? ref(new Set<string>());
const seededCollapsed = new Set<string>(props.initialCollapsed ?? []);
if (!parentIndex) {
  watch(
    () => props.initialCollapsed,
    (paths) => {
      if (!paths?.length) return;
      for (const path of paths) {
        if (!seededCollapsed.has(path)) {
          seededCollapsed.add(path);
          collapsed.value.add(path);
        }
      }
    },
  );
}
const isCollapsed = (path: string) =>
  largeTree.value ? !expanded.value.has(path) : collapsed.value.has(path);
const homes = parentIndex?.homes ?? computed(() => indexFolderHomes(props.entries, props.folderHomeFileName));
const hiddenHomeIds = parentIndex?.hiddenHomeIds ?? computed(() => new Set([...homes.value.values()].map(file => file.id).filter(id => id !== props.revealedHomeId)));
const baseFolders = parentIndex ? undefined : computed(() =>
  indexFileTree(props.entries.filter(file => !hiddenHomeIds.value.has(file.id))));
const folders = parentIndex?.folders ?? computed(() => props.draggedId
  ? withFileTreeDropPreview(baseFolders!.value, props.dropPreview)
  : baseFolders!.value);
if (!parentIndex) provide(treeIndexKey, { homes, hiddenHomeIds, folders, collapsed, expanded });
const homeFor = (file: FileEntry) => file.kind === 'directory' ? homes.value.get(file.path) : undefined;
const isSelected = (file: FileEntry) => props.selectedIds.has(file.id) ||
  (!!homeFor(file) && hiddenHomeIds.value.has(homeFor(file)!.id) && props.selectedIds.has(homeFor(file)!.id));
const rows = computed(() => props.loading ? [] : virtual.value
  ? flattenFileTree(folders.value, props.parent, props.depth, isCollapsed)
  : (folders.value.get(props.parent) ?? []).map((file, index, children) =>
      ({ file, depth: props.depth, position: index + 1, siblings: children.length })));
// One motion scope per tree: nested folders report structure changes to the
// root, which FLIPs moved rows, rises new rows in and ghosts removed rows out.
type TreeMotionTrigger = (mode?: 'fold' | 'slot', mutate?: () => void) => void;
const treeMotionKey = Symbol.for('tano-file-tree-motion');
const parentTreeMotion = inject<TreeMotionTrigger | undefined>(treeMotionKey, undefined);
let pendingTreeMotion: (() => void) | undefined;
function beginRootTreeMotion(mode: 'fold' | 'slot' = 'fold', mutate?: () => void) {
  const root = treeElement.value;
  if (pendingTreeMotion || !root?.querySelector('.tree-row[data-entry-id]')) {
    mutate?.();
    return;
  }
  const play = captureList(
    root,
    '.tree-row[data-entry-id], .tree-row[data-tree-motion-id]',
    row => row.dataset.entryId ?? row.dataset.treeMotionId,
    {
      maxEnter: 24, strip: ['data-entry-id', 'data-tree-motion-id'],
      fold: mode === 'fold', foldExitDelay: 0, slot: mode === 'slot',
    },
  );
  mutate?.();
  pendingTreeMotion = play;
  void nextTick(() => { const run = pendingTreeMotion; pendingTreeMotion = undefined; run?.(); });
}
const beginTreeMotion = parentTreeMotion ?? beginRootTreeMotion;
if (!parentTreeMotion) provide(treeMotionKey, beginRootTreeMotion);
watch(() => rows.value.map(row => row.file.id).join('\n'), (next, previous) => {
  const old = previous ?? '';
  const slotChange = !!props.draggedId || old.includes(DROP_PLACEHOLDER_PREFIX) || next.includes(DROP_PLACEHOLDER_PREFIX);
  // An empty list is the initial load, unless a drag slot is opening in an empty folder.
  if (!old && !slotChange) return;
  beginTreeMotion(slotChange ? 'slot' : 'fold');
}, { flush: 'pre' });
const { windowRows, focused, reveal, focus } = useFileTreeViewport(treeElement, virtual, rows,
  () => [props.renamingId, props.draggedId, props.contextSelected]);
const tabStop = computed(() => rows.value.some(row => row.file.id === focused.value) ? focused.value : rows.value[0]?.file.id);
function getVisibleIds(): string[] {
  return virtual.value ? rows.value.map(row => row.file.id).filter(id => !isDropPlaceholderId(id))
    : [...(treeElement.value?.querySelectorAll<HTMLElement>('.tree-row[data-entry-id]:not(.tree-row-placeholder)') ?? [])].map(row => row.dataset.entryId!);
}
async function revealEntry(id: string) {
  const file = props.entries.find(entry => entry.id === id);
  if (!file) return;
  for (let path = parentPath(file.path); path; path = parentPath(path)) {
    expanded.value.add(path);
    collapsed.value.delete(path);
  }
  await nextTick();
  if (props.depth !== 0) return;
  if (virtual.value) await focus(file.id);
  else {
    const row = [...(treeElement.value?.querySelectorAll<HTMLElement>('.tree-row') ?? [])].find(row => row.dataset.entryId === id);
    row?.focus();
    row?.scrollIntoView?.({ block: 'nearest' });
  }
}
defineExpose({ getVisibleIds, revealEntry });
watch(() => props.revealedHomeId, async id => {
  const file = props.entries.find(file => file.id === id);
  if (!file) return;
  for (let path = parentPath(file.path); path; path = parentPath(path)) {
    expanded.value.add(path);
    collapsed.value.delete(path);
  }
  await nextTick();
  if (props.depth !== 0) return;
  if (virtual.value) await focus(file.id);
  else {
    const row = [...(treeElement.value?.querySelectorAll<HTMLElement>('.tree-row') ?? [])].find(row => row.dataset.entryId === id);
    row?.focus();
    row?.scrollIntoView?.({ block: 'nearest' });
  }
}, { immediate: true });
watch(() => props.renamingId, async id => {
  if (!id) return;
  const file = props.entries.find(file => file.id === id);
  for (let path = file && parentPath(file.path); path; path = parentPath(path)) {
    expanded.value.add(path);
    collapsed.value.delete(path);
  }
  await nextTick();
  if (virtual.value && props.renamingId === id) reveal(id);
}, { flush: 'post' });

function rowKeydown(file: FileEntry, event: KeyboardEvent) {
  keyboardContext(file, event);
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (!virtual.value) {
    if (event.key === 'ArrowRight' && file.kind === 'directory') {
      event.preventDefault();
      if (isCollapsed(file.path)) toggle(file.path);
      else (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>('ul .tree-row')?.focus();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (file.kind === 'directory' && !isCollapsed(file.path)) toggle(file.path);
      else treeElement.value?.parentElement?.querySelector<HTMLElement>(':scope > .tree-row')?.focus();
    }
    return;
  }
  const index = rows.value.findIndex(row => row.file.id === file.id);
  let target: string | undefined;
  if (event.key === 'ArrowDown') target = rows.value[index + 1]?.file.id;
  else if (event.key === 'ArrowUp') target = rows.value[index - 1]?.file.id;
  else if (event.key === 'Home') target = rows.value[0]?.file.id;
  else if (event.key === 'End') target = rows.value.at(-1)?.file.id;
  else if (event.key === 'ArrowRight' && file.kind === 'directory') {
    if (isCollapsed(file.path)) toggle(file.path);
    else target = folders.value.get(file.path)?.[0]?.id;
  } else if (event.key === 'ArrowLeft') {
    if (file.kind === 'directory' && !isCollapsed(file.path)) toggle(file.path);
    else target = rows.value.find(row => row.file.path === parentPath(file.path))?.file.id;
  } else return;
  event.preventDefault();
  if (target) void focus(target);
}
function finishRename(file: FileEntry) {
  // Keep the row alive across removal of the editor, even if it was offscreen.
  // FileTreeRename restores focus for Enter/Escape; blur must keep the new target.
  if (virtual.value) focused.value = file.id;
  emit('renameFinished', file);
}
function toggle(path: string) {
  beginTreeMotion('fold', () => {
    const toggled = largeTree.value ? expanded.value : collapsed.value;
    if (toggled.has(path)) toggled.delete(path);
    else toggled.add(path);
  });
}
function cancelHoverExpand(path?: string) {
  if (path && hoverExpandPath !== path) return;
  if (hoverExpandTimer) clearTimeout(hoverExpandTimer);
  hoverExpandTimer = undefined;
  hoverExpandPath = null;
}
function treeDragOver(event: DragEvent) {
  cancelHoverExpand();
  emit('dragOver', props.parent, event);
}
function rowDragOver(file: FileEntry, event: DragEvent) {
  const folder = file.kind === 'directory' ? file.path : props.parent;
  emit('dragOver', folder, event);
  if (isDragWheelGliding(treeElement.value?.ownerDocument)) {
    cancelHoverExpand();
    return;
  }
  if (file.kind !== 'directory' || !props.draggedId || !isCollapsed(file.path)) return;
  if (hoverExpandPath === file.path) return;
  cancelHoverExpand();
  hoverExpandPath = file.path;
  hoverExpandTimer = setTimeout(() => {
    hoverExpandTimer = undefined;
    hoverExpandPath = null;
    if (props.draggedId && isCollapsed(file.path)) toggle(file.path);
  }, hoverExpandDelay);
}
function rowDragLeave(file: FileEntry, event: DragEvent) {
  const target = event.currentTarget as HTMLElement | null;
  if (target?.contains(event.relatedTarget as Node | null)) return;
  if (file.kind === 'directory') cancelHoverExpand(file.path);
  emit('dragLeave', file.kind === 'directory' ? file.path : props.parent, event);
}
function rowDrop(file: FileEntry, event: DragEvent) {
  if (file.kind === 'directory') cancelHoverExpand(file.path);
  emit('drop', file.kind === 'directory' ? file.path : props.parent, event);
}
let dragScrollFrame = 0;
let dragScrollVelocity = 0;
let dragScroller: HTMLElement | null = null;
function stopDragScroll() {
  if (dragScrollFrame) cancelAnimationFrame(dragScrollFrame);
  dragScrollFrame = 0;
  dragScrollVelocity = 0;
}
function stepDragScroll() {
  if (!dragScroller || !dragScrollVelocity || !props.draggedId || isDragWheelGliding(dragScroller.ownerDocument)) {
    stopDragScroll();
    return;
  }
  dragScroller.scrollTop += dragScrollVelocity;
  dragScrollFrame = requestAnimationFrame(stepDragScroll);
}
watch(
  () => props.depth === 0 && !!props.draggedId,
  (active, _, onCleanup) => {
    if (!active) {
      if (props.depth === 0) cancelHoverExpand();
      stopDragScroll();
      return;
    }
    const scroller = treeElement.value?.closest<HTMLElement>('.tree-scroll') ?? null;
    if (!scroller) return;
    dragScroller = scroller;
    const edge = 36;
    const onOver = (event: DragEvent) => {
      if (isDragWheelGliding(scroller.ownerDocument)) {
        stopDragScroll();
        return;
      }
      const rect = scroller.getBoundingClientRect();
      if (event.clientY < rect.top || event.clientY > rect.bottom) {
        stopDragScroll();
        return;
      }
      if (event.clientY < rect.top + edge) {
        dragScrollVelocity = -Math.ceil(((rect.top + edge - event.clientY) / edge) * 9);
      } else if (event.clientY > rect.bottom - edge) {
        dragScrollVelocity = Math.ceil(((event.clientY - (rect.bottom - edge)) / edge) * 9);
      } else {
        stopDragScroll();
        return;
      }
      if (!dragScrollFrame) dragScrollFrame = requestAnimationFrame(stepDragScroll);
    };
    const onLeave = (event: DragEvent) => {
      if (!scroller.contains(event.relatedTarget as Node | null)) stopDragScroll();
    };
    scroller.addEventListener('dragover', onOver, true);
    scroller.addEventListener('dragleave', onLeave, true);
    onCleanup(() => {
      scroller.removeEventListener('dragover', onOver, true);
      scroller.removeEventListener('dragleave', onLeave, true);
      stopDragScroll();
      dragScroller = null;
    });
  },
);
watch(
  () => props.draggedId,
  (draggedId) => {
    if (!draggedId) cancelHoverExpand();
  },
);
let touchHold: { pointer: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined;
let touchFileId: string | undefined;
let heldFileId: string | undefined;
function cancelTouchHold() {
  if (touchHold) clearTimeout(touchHold.timer);
  touchHold = undefined;
  window.removeEventListener('scroll', cancelTouchHold, true);
}
function startTouchHold(file: FileEntry, event: PointerEvent) {
  cancelTouchHold();
  heldFileId = undefined;
  touchFileId = event.pointerType === 'touch' ? file.id : undefined;
  if (!touchFileId || !event.isPrimary || event.button !== 0 || file.id === props.renamingId) return;
  const target = event.currentTarget as HTMLElement;
  const { clientX: x, clientY: y, pointerId: pointer } = event;
  touchHold = { pointer, x, y, timer: setTimeout(() => {
    if (!target.isConnected || file.id === props.renamingId || !props.entries.some(entry => entry.id === file.id)) {
      cancelTouchHold();
      return;
    }
    // Dispatch on the row so menu positioning and focus restoration keep their
    // normal context-menu target on both Android and iOS.
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
  }, 550) };
  window.addEventListener('scroll', cancelTouchHold, true);
}
function moveTouchHold(event: PointerEvent) {
  if (touchHold && (event.pointerId !== touchHold.pointer ||
      Math.hypot(event.clientX - touchHold.x, event.clientY - touchHold.y) > 10)) cancelTouchHold();
}
function contextEntry(file: FileEntry, event: MouseEvent) {
  cancelTouchHold();
  if (heldFileId === file.id) return; // Some WebViews also emit their own long-press event.
  if (touchFileId === file.id) heldFileId = file.id;
  emit('context', file, event);
}
onBeforeUnmount(() => { cancelHoverExpand(); cancelTouchHold(); stopDragScroll(); });
function keyboardContext(file: FileEntry, event: KeyboardEvent) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  emit('context', file, event);
}
function suppressHeldClick(file: FileEntry, event: MouseEvent) {
  if (heldFileId === file.id && event.detail !== 0) {
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return false;
}
function clickEntry(file: FileEntry, event: MouseEvent) {
  if (suppressHeldClick(file, event)) return;
  if (file.id === props.renamingId) return;
  emit('select', file, event);
  if (event.shiftKey || event.ctrlKey || event.metaKey) {
    return;
  }
  if (file.kind === 'directory' && !homeFor(file)) toggle(file.path);
  else emit('open', file);
}
function clickIcon(file: FileEntry, event: MouseEvent) {
  if (file.kind !== 'directory') return;
  event.stopPropagation();
  if (suppressHeldClick(file, event) || file.id === props.renamingId) return;
  emit('select', file, event);
  if (!event.shiftKey && !event.ctrlKey && !event.metaKey) toggle(file.path);
}
</script>

<template>
  <ul
    ref="treeElement"
    class="file-tree"
    :class="{ 'file-tree-virtual': virtual }"
    :style="virtual ? { height: `${(rows.length + ($slots.after ? 1 : 0)) * treeRowHeight}px` } : undefined"
    :role="depth === 0 ? 'tree' : 'group'"
    :aria-label="depth === 0 ? t('文件和文件夹') : undefined"
    @contextmenu.self.stop.prevent="emit('contextBlank', parent, $event)"
    @dragover="treeDragOver"
    @dragleave="emit('dragLeave', parent, $event)"
    @drop="emit('drop', parent, $event)"
  >
    <li v-if="loading" role="none"><LoadingSkeleton variant="tree" :rows="6" :label="t('正在加载…')" /></li>
    <li v-for="{ file, depth: rowDepth, position, siblings, index } in windowRows" :key="file.id"
      :class="{ 'file-tree-virtual-row': virtual }"
      :style="virtual ? { top: `${index * treeRowHeight}px`, height: `${treeRowHeight}px` } : undefined"
      role="none">
      <div
        v-if="isDropPlaceholderId(file.id)"
        class="tree-row tree-row-placeholder"
        aria-hidden="true"
        :style="{ paddingLeft: `${4 + rowDepth * 17}px`, '--tree-depth': rowDepth }"
        :data-entry-id="file.id"
      >
        <span class="tree-icon" aria-hidden="true">
          <ResourceIcon :path="file.path" :name="file.name" :kind="file.kind" :expanded="false" :size="FILE_ICON_SIZES.directory" class="tree-item-icon" />
        </span>
        <span class="tree-label">{{
          file.kind === 'directory' ? file.name : file.name.replace(/(\.table\.json|\.(md|markdown))$/i, '')
        }}</span>
      </div>
      <component
        v-else
        :is="file.id === renamingId ? 'div' : 'button'"
        class="tree-row"
        role="treeitem"
        :class="{
          selected: isSelected(file),
          'tree-row-expandable': file.kind === 'directory' && !homeFor(file),
          'multi-selected': selectedIds.size > 1 && selectedIds.has(file.id),
          'context-target': file.id === contextSelected,
          dragging: file.id === draggedId,
          // An expanded target already shows the slot placeholder inside it.
          'drop-target': file.kind === 'directory' && file.path === dropTarget &&
            !(draggedId && dropPreview.length && !isCollapsed(file.path)),
          attachment:
            file.kind === 'file' && !isMarkdown(file.path) && !isDataTableFilePath(file.path),
        }"
        :draggable="file.id !== renamingId && (canDrag?.(file) ?? false)"
        :style="{ paddingLeft: `${4 + rowDepth * 17}px`, '--tree-depth': rowDepth }"
        :title="file.path"
        :data-entry-id="file.id"
        :aria-selected="isSelected(file)"
        :aria-level="rowDepth + 1"
        :aria-posinset="position"
        :aria-setsize="siblings"
        :tabindex="virtual && file.id !== renamingId ? (file.id === tabStop ? 0 : -1) : undefined"
        :aria-expanded="file.kind === 'directory' ? !isCollapsed(file.path) : undefined"
        @click="clickEntry(file, $event)"
        @mousedown="suppressHeldClick(file, $event)"
        @pointerdown="warmFileDragIcon($event.currentTarget as HTMLElement); startTouchHold(file, $event)"
        @pointermove="moveTouchHold"
        @pointerup="cancelTouchHold"
        @pointercancel="cancelTouchHold"
        @pointerleave="cancelTouchHold"
        @pointerenter="emit('prefetch', homeFor(file) ?? file)"
        @focus="focused = file.id; emit('prefetch', homeFor(file) ?? file)"
        @contextmenu.prevent="contextEntry(file, $event)"
        @keydown="rowKeydown(file, $event)"
        @dragstart="emit('dragStart', file, $event)"
        @dragend="emit('dragEnd')"
        @dragover="rowDragOver(file, $event)"
        @dragleave="rowDragLeave(file, $event)"
        @drop="rowDrop(file, $event)"
      >
        <span
          class="tree-icon"
          :class="{ 'tree-icon-expandable': file.kind === 'directory' }"
          aria-hidden="true"
          @click="clickIcon(file, $event)"
        >
          <DocumentFileIcon
            v-if="homeFor(file)"
            class="tree-item-icon"
            :file="homeFor(file)!" :icon="documentIcons?.[homeFor(file)!.id]" :load="loadDocumentIcon"
            :resource="{ ...file, folderHome: true, expanded: !isCollapsed(file.path) }"
            :size="FILE_ICON_SIZES.directory"
          />
          <DocumentFileIcon
            v-else-if="file.kind === 'file' && (isMarkdown(file.path) || isDataTableFilePath(file.path))"
            :file="file" :icon="documentIcons?.[file.id]" :load="isMarkdown(file.path) ? loadDocumentIcon : undefined"
            :size="FILE_ICON_SIZES.directory"
          />
          <ResourceIcon v-else :path="file.path" :name="file.name" :kind="file.kind" :expanded="!isCollapsed(file.path)" :size="FILE_ICON_SIZES.directory" class="tree-item-icon" />
          <component
            :is="isCollapsed(file.path) ? ChevronRight : ChevronDown"
            v-if="file.kind === 'directory'"
            :size="13"
            class="tree-chevron"
          />
        </span>
        <FileTreeRename
          v-if="file.id === renamingId && renameEntry"
          :file="file"
          :rename="renameEntry"
          @finish="finishRename(file)"
        />
        <span v-else class="tree-label">{{
          file.kind === 'directory' ? file.name : file.name.replace(/(\.table\.json|\.(md|markdown))$/i, '')
        }}</span>
        <span v-if="file.name === 'AGENTS.md'" class="agent-file-dot" />
      </component>
      <FileTree
        v-if="!virtual && file.kind === 'directory' && !isDropPlaceholderId(file.id) && !isCollapsed(file.path)"
        :entries="entries"
        :folder-home-file-name="folderHomeFileName"
        :revealed-home-id="revealedHomeId"
        :document-icons="documentIcons"
        :load-document-icon="loadDocumentIcon"
        :parent="file.path"
        :depth="depth + 1"
        :selected-ids="selectedIds"
        :context-selected="contextSelected"
        :dragged-id="draggedId"
        :drop-target="dropTarget"
        :drop-preview="dropPreview"
        :can-drag="canDrag"
        :renaming-id="renamingId"
        :rename-entry="renameEntry"
        @open="emit('open', $event)"
        @prefetch="emit('prefetch', $event)"
        @select="(entry, event) => emit('select', entry, event)"
        @context="(entry, event) => emit('context', entry, event)"
        @context-blank="(folder, event) => emit('contextBlank', folder, event)"
        @drag-start="(entry, event) => emit('dragStart', entry, event)"
        @drag-end="emit('dragEnd')"
        @drag-over="(folder, event) => emit('dragOver', folder, event)"
        @drag-leave="(folder, event) => emit('dragLeave', folder, event)"
        @drop="(folder, event) => emit('drop', folder, event)"
        @rename-finished="emit('renameFinished', $event)"
      />
    </li>
    <li
      v-if="depth === 0 && $slots.after"
      role="none"
      :class="{ 'file-tree-virtual-row': virtual }"
      :style="virtual ? { top: `${rows.length * treeRowHeight}px`, height: `${treeRowHeight}px` } : undefined"
    >
      <slot name="after" />
    </li>
  </ul>
</template>

<style>
.file-tree-virtual { position: relative; overflow-anchor: none; }
.file-tree-virtual-row { position: absolute; left: 0; right: 0; display: flow-root; }
</style>
