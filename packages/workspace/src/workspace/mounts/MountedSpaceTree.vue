<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, provide, reactive, ref, toRefs, watch } from 'vue';
import { getActivePinia } from 'pinia';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  Plus,
  Server,
  SquarePen,
} from 'lucide-vue-next';
import type { FileEntry } from '@tano.page/protocol';
import { captureList } from '@tano.page/editor/motion';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t } from '@tano.page/workbench/i18n';
import { mobile } from '@tano.page/workbench/platform';
import { isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { vScrollFade } from '@tano.page/workbench/shell-workbench';
import {
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '@tano.page/workbench/shell/workbench-context';
import { vUiNode } from '@tano.page/workbench/ui-tree';
import FileTree from '../../files/components/FileTree.vue';
import ResourceIcon from '../../files/components/ResourceIcon.vue';
import WorkspaceIcon from '../components/WorkspaceIcon.vue';
import { workspaceInvoke } from '../distro/native';
import {
  ensureRootMounted,
  expandRoot,
  loadMountedSpacePreferences,
  resolveMountedRoots,
  saveMountedSpacePreferences,
  toggleRootExpanded,
  type MountedRootItem,
  type MountedSpacePreferences,
} from './mounted-roots';

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const treeMenus = inject(workbenchTreeMenusKey);
if (!shell || !prefs || !treeMenus) {
  throw new Error('Workbench context is required');
}

const {
  workspace,
  store,
  busy,
  startupPending,
  filesPending,
  createNewDocument,
  createNewEntry,
  createNewWorkspace,
  extensions,
  extensionActions,
} = toRefs(shell);
const { shortcuts } = toRefs(prefs);

const {
  setFileTree,
  draggedEntry,
  dropFolder,
  dropPlaceholders,
  fileDragOver,
  fileDragLeave,
  fileDrop,
  openDirectoryContextMenu,
  openWorkspaceEntryContextMenu,
  treeFiles,
  revealedHomeId,
  treeDocumentIcons,
  loadTreeDocumentIcon,
  selectedEntryIds,
  fileContextMenu,
  canDragEntry,
  treeRename,
  renameTreeEntry,
  openTreeEntry,
  selectFileTreeEntry,
  openFileContextMenu,
  fileDragStart,
  fileDragEnd,
  finishTreeRename,
} = toRefs(treeMenus);

const contributions = useWorkbenchContributions();
const storage = typeof window !== 'undefined' ? window.localStorage : null;
const mountPrefs = ref<MountedSpacePreferences>(loadMountedSpacePreferences(storage));

const ssh = computed(
  () =>
    (getActivePinia() as { _s?: Map<string, unknown> } | undefined)?._s?.get('ssh') as
      | { available?: boolean; openConnectModal?: () => void }
      | undefined,
);

// Read-only cached directory trees so multiple top-level folders stay expanded
// simultaneously, behaving identically to internal folders.
const cachedEntries = reactive<Record<string, FileEntry[]>>({});
const loadingIds = reactive(new Set<string>());

// One shared FLIP + fold motion scope across the entire unified tree:
// expanding/collapsing any mounted top-level folder OR any inner folder
// smoothly glides all sibling roots and rows below it as one physical tree.
const treeMotionKey = Symbol.for('tano-file-tree-motion');
const TREE_MOTION_SELECTOR =
  '.space-mount-row-wrap[data-mount-motion-id], .tree-row[data-mount-motion-id], .tree-row[data-entry-id]';
const rootTreeElement = ref<HTMLElement>();
let pendingTreeMotion: (() => void) | undefined;

function captureUnifiedTreeMotion(mode: 'fold' | 'slot' = 'fold'): (() => void) | undefined {
  const root = rootTreeElement.value;
  if (!root?.querySelector(TREE_MOTION_SELECTOR)) {
    return undefined;
  }
  return captureList(
    root,
    TREE_MOTION_SELECTOR,
    (row) => row.dataset.entryId ?? row.dataset.mountMotionId,
    {
      maxEnter: 40,
      strip: ['data-entry-id', 'data-mount-motion-id'],
      fold: mode === 'fold',
      slot: mode === 'slot',
    },
  );
}

/**
 * Snapshot DOM BEFORE mutating reactive state, then schedule `play()` on
 * `nextTick` AFTER the mutation so Vue's flush promise already exists and
 * `play()` is guaranteed to run strictly after the DOM has updated.
 */
function runWithTreeMotion(mutate: () => void, mode: 'fold' | 'slot' = 'fold') {
  const play = captureUnifiedTreeMotion(mode);
  mutate();
  if (!play) return;
  pendingTreeMotion = play;
  void nextTick(() => {
    const run = pendingTreeMotion;
    pendingTreeMotion = undefined;
    run?.();
  });
}

function beginUnifiedTreeMotion(mode: 'fold' | 'slot' = 'fold', mutate?: () => void) {
  if (pendingTreeMotion) {
    mutate?.();
    return;
  }
  const play = captureUnifiedTreeMotion(mode);
  mutate?.();
  if (!play) return;
  pendingTreeMotion = play;
  void nextTick(() => {
    const run = pendingTreeMotion;
    pendingTreeMotion = undefined;
    run?.();
  });
}
provide(treeMotionKey, beginUnifiedTreeMotion);

function updateMountPrefs(next: MountedSpacePreferences) {
  mountPrefs.value = next;
  saveMountedSpacePreferences(next, storage);
}

watch(
  () => workspace.value?.id,
  (id) => {
    if (!id) return;
    let next = ensureRootMounted(mountPrefs.value, id);
    next = expandRoot(next, id);
    if (next !== mountPrefs.value) updateMountPrefs(next);
  },
  { immediate: true },
);

watch(
  [() => workspace.value?.id, treeFiles],
  ([id, entries]) => {
    if (id && entries.length) {
      cachedEntries[id] = (entries as FileEntry[]).map((entry: FileEntry) => ({
        ...entry,
        id: `cached:${id}:${entry.id}`,
      }));
    }
  },
  { immediate: true },
);

const mountedRoots = computed<MountedRootItem[]>(() =>
  resolveMountedRoots({
    workspace: workspace.value,
    activeIcon: store.value.workspaceSettings?.icon,
    recent: store.value.recent ?? [],
    prefs: mountPrefs.value,
    isDemo: Boolean(store.value.isDemo),
    isWeb: Boolean(store.value.isWeb),
  }),
);

watch(
  mountedRoots,
  (roots) => {
    const missing = roots.map((r) => r.id).filter((id) => !mountPrefs.value.order.includes(id));
    if (missing.length) {
      updateMountPrefs({
        ...mountPrefs.value,
        order: [...mountPrefs.value.order, ...missing],
      });
    }
    for (const root of roots) {
      if (
        !root.active &&
        mountPrefs.value.expanded.includes(root.id) &&
        !cachedEntries[root.id] &&
        !loadingIds.has(root.id) &&
        root.mode === 'local' &&
        isNativeRuntime()
      ) {
        void peekLocalRoot(root);
      }
    }
  },
  { immediate: true },
);

const hasCloudRegion = computed(() => Boolean(extensions.value.regions['workspace-menu']));
const fileTreeComponent = computed(
  () => contributions.get('regions', 'workspace-file-tree')?.component ?? FileTree,
);

function isExpanded(rootId: string): boolean {
  return mountPrefs.value.expanded.includes(rootId);
}

async function peekLocalRoot(root: MountedRootItem, expandAfter = false): Promise<boolean> {
  if (loadingIds.has(root.id)) return false;
  loadingIds.add(root.id);
  try {
    const entries = await workspaceInvoke<FileEntry[]>('peek_workspace_entries', {
      path: root.path,
    });
    const normalized = entries.map((entry) => ({
      ...entry,
      id: `peek:${root.id}:${entry.path}`,
    }));
    // Snapshot collapsed tree BEFORE mutating state, then play on nextTick AFTER
    // Vue commits the expanded rows so foldClip & FLIP run cleanly with zero skeleton flash.
    runWithTreeMotion(() => {
      cachedEntries[root.id] = normalized;
      if (expandAfter) {
        updateMountPrefs(expandRoot(mountPrefs.value, root.id));
      }
    }, 'fold');
    return true;
  } catch {
    return false;
  } finally {
    loadingIds.delete(root.id);
  }
}

async function toggleMountFolder(root: MountedRootItem) {
  if (isExpanded(root.id)) {
    runWithTreeMotion(() => {
      updateMountPrefs(toggleRootExpanded(mountPrefs.value, root.id));
    }, 'fold');
    return;
  }

  if (root.active || cachedEntries[root.id]) {
    runWithTreeMotion(() => {
      updateMountPrefs(expandRoot(mountPrefs.value, root.id));
    }, 'fold');
    return;
  }

  if (root.mode === 'local' && isNativeRuntime()) {
    const peeked = await peekLocalRoot(root, true);
    if (peeked) return;
  }

  if (!busy.value) {
    loadingIds.add(root.id);
    try {
      await store.value.openWorkspace(root.path);
      runWithTreeMotion(() => {
        updateMountPrefs(expandRoot(mountPrefs.value, root.id));
      }, 'fold');
    } finally {
      loadingIds.delete(root.id);
    }
  }
}

async function openFileFromInactiveRoot(root: MountedRootItem, file: FileEntry) {
  if (busy.value || file.kind === 'directory') return;
  loadingIds.add(root.id);
  try {
    await store.value.openWorkspace(root.path);
    const liveFiles: readonly FileEntry[] = store.value.workspace?.files ?? [];
    const target = liveFiles.find((entry) => entry.path === file.path);
    if (target) {
      await store.value.openFile(target);
    }
  } finally {
    loadingIds.delete(root.id);
  }
}

function handleRootContextMenu(root: MountedRootItem, event: MouseEvent) {
  if (root.active) {
    openDirectoryContextMenu.value('', event);
  } else if (root.recentItem) {
    openWorkspaceEntryContextMenu.value(root.recentItem, event);
  }
}

// Optional add-folder popover when SSH is also available
const sourceMenu = ref(false);
const sourceTrigger = ref<HTMLButtonElement>();
const sourcePosition = ref<{ left: string; top: string }>();

function toggleAddMenu() {
  if (!ssh.value?.available || mobile || store.value.isDemo) {
    triggerMountFolder();
    return;
  }
  if (sourceMenu.value) {
    sourceMenu.value = false;
    return;
  }
  const rect = sourceTrigger.value?.getBoundingClientRect();
  if (!rect) return;
  sourcePosition.value = {
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - 216))}px`,
    top: `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 96))}px`,
  };
  sourceMenu.value = true;
}

function sourceOutside(event: PointerEvent) {
  const target = event.target as Element | null;
  if (target?.closest('.workspace-open-menu') || sourceTrigger.value?.contains(target)) return;
  sourceMenu.value = false;
}

watch(sourceMenu, (open) => {
  if (open) window.addEventListener('pointerdown', sourceOutside, true);
  else window.removeEventListener('pointerdown', sourceOutside, true);
});
onBeforeUnmount(() => window.removeEventListener('pointerdown', sourceOutside, true));

function triggerMountFolder() {
  sourceMenu.value = false;
  if (store.value.isDemo && !workspace.value) {
    void store.value.openWorkspace();
  } else if (mobile) {
    createNewWorkspace.value();
  } else {
    void store.value.openWorkspace();
  }
}
</script>

<template>
  <div
    v-scroll-fade
    class="tree-scroll space-mounts-scroll"
    :class="{ 'drop-root': draggedEntry && dropFolder === '' && !dropPlaceholders.length }"
    @contextmenu.self.prevent="workspace && openDirectoryContextMenu('', $event)"
    @dragover.self="workspace && fileDragOver('', $event)"
    @dragleave.self="workspace && fileDragLeave('', $event)"
    @drop.self="workspace && fileDrop('', $event)"
  >
    <!-- Optional Cloud Extension mounted folders (Tano-cloud overlay) -->
    <div v-if="hasCloudRegion" class="space-cloud-mounts">
      <component
        :is="extensions.regions['workspace-menu']"
        :actions="extensionActions"
      />
    </div>

    <!-- Unified tree: mounted top-level folders rendered identically to internal folders -->
    <ul
      v-if="mountedRoots.length"
      ref="rootTreeElement"
      class="file-tree"
      role="tree"
      :aria-label="t('文件和文件夹')"
    >
      <li
        v-for="root in mountedRoots"
        :key="root.id"
        role="none"
      >
        <div
          class="space-mount-row-wrap"
          :class="{ 'is-loading': loadingIds.has(root.id) }"
          :data-mount-motion-id="`mount:${root.id}`"
        >
          <button
            type="button"
            class="tree-row tree-row-expandable"
            :class="{
              'workspace-root-header': root.active,
              'drop-target': root.active && draggedEntry && dropFolder === '',
            }"
            role="treeitem"
            :style="{ paddingLeft: '4px', '--tree-depth': 0 }"
            :title="root.path"
            :data-workspace-entry-id="root.id"
            :aria-level="1"
            :aria-expanded="isExpanded(root.id)"
            @click="toggleMountFolder(root)"
            @contextmenu.prevent="handleRootContextMenu(root, $event)"
            @dragover="root.active && fileDragOver('', $event)"
            @dragleave="root.active && fileDragLeave('', $event)"
            @drop="root.active && fileDrop('', $event)"
          >
            <span class="tree-icon tree-icon-expandable" aria-hidden="true">
              <ResourceIcon
                v-if="!root.icon && root.mode === 'local'"
                :path="root.name"
                :name="root.name"
                kind="directory"
                :expanded="isExpanded(root.id)"
                class="tree-item-icon"
              />
              <WorkspaceIcon
                v-else
                :icon="root.icon"
                :mode="root.mode"
                :expanded="isExpanded(root.id)"
                :size="14"
                :stroke-width="1.5"
                class="tree-item-icon"
              />
              <LoaderCircle
                v-if="loadingIds.has(root.id)"
                :size="13"
                class="tree-chevron space-mount-spinner"
              />
              <component
                :is="isExpanded(root.id) ? ChevronDown : ChevronRight"
                v-else
                :size="13"
                class="tree-chevron"
              />
            </span>
            <span class="tree-label">{{ root.name }}</span>
          </button>

          <!-- Hover-only create actions inside the active folder (invisible at rest) -->
          <div
            v-if="root.active && !draggedEntry"
            class="space-mount-row-actions"
          >
            <button
              v-ui-node="{
                id: 'sidebar:btn:new-document',
                parent: 'sidebar:files',
                kind: 'item',
                commandId: 'workbench.new',
                label: t('新建文档'),
              }"
              type="button"
              class="icon-button"
              :aria-label="t('新建文档')"
              :data-tooltip="t('新建文档')"
              :data-tooltip-shortcut="shortcuts.newDocument"
              :disabled="!workspace || workspace.readOnly || busy"
              @click.stop="createNewDocument"
            >
              <SquarePen :size="14" :stroke-width="1.6" />
            </button>
            <button
              v-ui-node="{
                id: 'sidebar:btn:new-folder',
                parent: 'sidebar:files',
                kind: 'item',
                commandId: 'workbench.folder',
                label: t('新建文件夹'),
              }"
              type="button"
              class="icon-button"
              :aria-label="t('新建文件夹')"
              :data-tooltip="t('新建文件夹')"
              :disabled="!workspace || workspace.readOnly || busy"
              @click.stop="createNewEntry('folder')"
            >
              <FolderPlus :size="14" :stroke-width="1.6" />
            </button>
          </div>
        </div>

        <!-- Active root children (live editable FileTree at depth 1) -->
        <template v-if="root.active && isExpanded(root.id)">
          <component
            :is="fileTreeComponent"
            :ref="setFileTree"
            v-if="workspace || startupPending || filesPending"
            :loading="filesPending"
            :entries="treeFiles"
            :depth="1"
            :folder-home-file-name="store.workspaceSettings.folderHomeFileName"
            :revealed-home-id="revealedHomeId"
            :document-icons="treeDocumentIcons"
            :load-document-icon="loadTreeDocumentIcon"
            :selected-ids="selectedEntryIds"
            :context-selected="fileContextMenu?.file.id"
            :dragged-id="draggedEntry?.file.id"
            :drop-target="dropFolder"
            :drop-preview="dropPlaceholders"
            :can-drag="canDragEntry"
            :renaming-id="treeRename?.fileId"
            :rename-entry="renameTreeEntry"
            @open="openTreeEntry"
            @select="selectFileTreeEntry"
            @prefetch="store.prefetchFile"
            @context="openFileContextMenu"
            @context-blank="openDirectoryContextMenu"
            @drag-start="fileDragStart"
            @drag-end="fileDragEnd"
            @drag-over="fileDragOver"
            @drag-leave="fileDragLeave"
            @drop="fileDrop"
            @rename-finished="finishTreeRename"
          />
        </template>

        <!-- Inactive expanded root children (read-only peek FileTree at depth 1; click any file to open seamlessly) -->
        <template v-else-if="!root.active && isExpanded(root.id)">
          <component
            :is="fileTreeComponent"
            :loading="false"
            :entries="cachedEntries[root.id] ?? []"
            :depth="1"
            @open="(file: FileEntry) => openFileFromInactiveRoot(root, file)"
          />
        </template>
      </li>

      <!-- Subtle add-folder row at the bottom of the top-level folder list -->
      <li v-if="!store.isDemo" role="none">
        <button
          ref="sourceTrigger"
          type="button"
          class="tree-row space-mount-add-row"
          :style="{ paddingLeft: '4px', '--tree-depth': 0 }"
          data-mount-motion-id="mount:__add__"
          :disabled="busy"
          :aria-expanded="ssh?.available ? sourceMenu : undefined"
          @click="toggleAddMenu"
        >
          <span class="tree-icon" aria-hidden="true">
            <Plus :size="14" :stroke-width="1.8" />
          </span>
          <span class="tree-label">{{ mobile ? t('新建文件夹') : t('添加文件夹') }}</span>
        </button>
      </li>
    </ul>

    <!-- Empty state when no folders are bound yet -->
    <div v-else-if="!startupPending && !filesPending" class="space-mounts-empty-state">
      <p>{{ t('将本地文件夹或云端目录固定到这里，像普通文件夹一样统一管理。') }}</p>
      <button
        type="button"
        class="space-mounts-empty-btn"
        :disabled="busy"
        @click="triggerMountFolder"
      >
        <FolderOpen :size="14" />
        <span>{{
          store.isDemo ? t('打开演示空间') : mobile ? t('新建手机空间') : t('添加本地文件夹')
        }}</span>
      </button>
    </div>

    <Teleport to="body">
      <div
        v-if="sourceMenu"
        v-surface-motion="'MountedSpaceTree:source'"
        class="dropdown compact-action-menu workspace-open-menu"
        data-surface-role="popover"
        role="menu"
        :aria-label="t('添加文件夹来源')"
        :style="sourcePosition"
        @keydown.esc.stop.prevent="sourceMenu = false"
      >
        <button type="button" role="menuitem" :disabled="busy" @click="triggerMountFolder">
          <FolderOpen :size="14" /><span>{{ t('绑定本地文件夹…') }}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          :disabled="busy"
          @click="
            sourceMenu = false;
            ssh?.openConnectModal?.();
          "
        >
          <Server :size="14" /><span>{{ t('连接 SSH 目录…') }}</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>
