<script setup lang="ts">
import { computed, inject, reactive, ref, toRefs, watch } from 'vue';
import { ChevronDown, ChevronRight, FolderOpen, LoaderCircle } from 'lucide-vue-next';
import type { FileEntry } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import { mobile } from '@tano.page/workbench/platform';
import { isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { vScrollFade } from '@tano.page/workbench/shell-workbench';
import {
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '@tano.page/workbench/shell/workbench-context';
import FileTree from '../../files/components/FileTree.vue';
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
const treeMenus = inject(workbenchTreeMenusKey);
if (!shell || !treeMenus) {
  throw new Error('Workbench context is required');
}

const {
  workspace,
  store,
  busy,
  startupPending,
  filesPending,
  createNewWorkspace,
  extensions,
  extensionActions,
} = toRefs(shell);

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

// Read-only cached directory trees so multiple top-level folders stay expanded
// simultaneously, behaving identically to internal folders.
const cachedEntries = reactive<Record<string, FileEntry[]>>({});
const loadingIds = reactive(new Set<string>());

function updateMountPrefs(next: MountedSpacePreferences) {
  mountPrefs.value = next;
  saveMountedSpacePreferences(next, storage);
}

// Keep the active folder mounted, expanded, and cached for seamless multi-folder browsing.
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
      cachedEntries[id] = [...entries];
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

// Stabilize visual order as new roots appear.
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
    // Warm up any previously expanded inactive local roots on mount.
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

async function peekLocalRoot(root: MountedRootItem) {
  if (loadingIds.has(root.id)) return;
  loadingIds.add(root.id);
  try {
    const entries = await workspaceInvoke<FileEntry[]>('peek_workspace_entries', {
      path: root.path,
    });
    cachedEntries[root.id] = entries;
  } catch {
    // If peek fails (e.g., older host or non-local path), leave empty until clicked to open.
    cachedEntries[root.id] = [];
  } finally {
    loadingIds.delete(root.id);
  }
}

async function toggleMountFolder(root: MountedRootItem) {
  const currentlyExpanded = isExpanded(root.id);
  if (currentlyExpanded) {
    updateMountPrefs(toggleRootExpanded(mountPrefs.value, root.id));
    return;
  }

  // Expand in place without collapsing any other folder or closing open tabs.
  updateMountPrefs(expandRoot(mountPrefs.value, root.id));

  if (root.active) return;

  if (root.mode === 'local' && isNativeRuntime()) {
    if (!cachedEntries[root.id]) {
      await peekLocalRoot(root);
    }
    return;
  }

  // Remote/SSH or non-native roots without local peek fall back to opening when no cache exists.
  if (!cachedEntries[root.id] && !busy.value) {
    loadingIds.add(root.id);
    try {
      await store.value.openWorkspace(root.path);
    } finally {
      loadingIds.delete(root.id);
    }
  }
}

async function openFileFromInactiveRoot(root: MountedRootItem, file: FileEntry) {
  if (busy.value) return;
  if (file.kind === 'directory') return;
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

function triggerMountFolder() {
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
      class="file-tree"
      role="tree"
      :aria-label="t('文件和文件夹')"
    >
      <li
        v-for="root in mountedRoots"
        :key="root.id"
        role="none"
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
            <WorkspaceIcon
              :icon="root.icon"
              :mode="root.mode"
              :size="16"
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
            :loading="loadingIds.has(root.id)"
            :entries="cachedEntries[root.id] ?? []"
            :depth="1"
            @open="(file: FileEntry) => openFileFromInactiveRoot(root, file)"
          />
        </template>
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
          store.isDemo ? t('打开演示空间') : mobile ? t('新建手机空间') : t('绑定本地文件夹')
        }}</span>
      </button>
    </div>
  </div>
</template>
