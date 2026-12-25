<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, toRefs, watch } from 'vue';
import { getActivePinia } from 'pinia';
import { FolderOpen, Plus, Server } from 'lucide-vue-next';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t } from '@tano.page/workbench/i18n';
import { mobile } from '@tano.page/workbench/platform';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { vScrollFade } from '@tano.page/workbench/shell-workbench';
import {
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '@tano.page/workbench/shell/workbench-context';
import FileTree from '../../files/components/FileTree.vue';
import {
  PERSONAL_SPACE_ID,
  getActiveUnifiedSpace,
  isMountRootEntryId,
} from './unified-space-adapter';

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

const ssh = computed(
  () =>
    (getActivePinia() as { _s?: Map<string, unknown> } | undefined)?._s?.get('ssh') as
      | { available?: boolean; openConnectModal?: () => void }
      | undefined,
);

const isUnifiedSpace = computed(() => workspace.value?.id === PERSONAL_SPACE_ID);
const hasCloudRegion = computed(() => Boolean(extensions.value.regions['workspace-menu']));
const fileTreeComponent = computed(
  () => contributions.get('regions', 'workspace-file-tree')?.component ?? FileTree,
);

// In unified single-space mode, top-level mounted folders after the first one
// start collapsed so startup stays clean while every folder remains 100% live.
const initialCollapsedMounts = computed<string[]>(() => {
  if (!isUnifiedSpace.value) return [];
  const roots = (treeFiles.value as { id: string; path: string; kind: string }[]).filter(
    (entry) => entry.kind === 'directory' && isMountRootEntryId(entry.id),
  );
  return roots.slice(1).map((entry) => entry.path);
});

const hasEntries = computed(() => treeFiles.value.length > 0);

// Optional add-folder popover when SSH is also available
const sourceMenu = ref(false);
const hoverBelowTree = ref(false);
const sourceTrigger = ref<HTMLButtonElement>();
const sourcePosition = ref<{ left: string; top: string }>();

function toggleAddMenu() {
  if (!ssh.value?.available || mobile || store.value.isDemo) {
    void triggerMountFolder();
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

async function triggerMountFolder() {
  sourceMenu.value = false;
  const unified = getActiveUnifiedSpace();
  if (unified && workspace.value?.id === PERSONAL_SPACE_ID) {
    const mounted = await unified.mountFolder();
    if (mounted) await store.value.refresh();
    return;
  }
  if (store.value.isDemo && !workspace.value) {
    await store.value.openWorkspace();
  } else if (mobile) {
    createNewWorkspace.value();
  } else {
    await store.value.openWorkspace();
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

    <!-- Single unified FileTree: every bound folder is an equal top-level folder -->
    <template v-if="workspace || startupPending || filesPending">
      <component
        :is="fileTreeComponent"
        :ref="setFileTree"
        :loading="filesPending"
        :entries="treeFiles"
        :initial-collapsed="initialCollapsedMounts"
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
      >
        <template #after>
          <!-- Quiet add-folder row inside the tree's FLIP motion scope so it glides with folder expand/collapse -->
          <button
            v-if="!store.isDemo && !filesPending && hasEntries"
            ref="sourceTrigger"
            type="button"
            class="tree-row space-mount-add-row"
            :class="{ 'is-revealed': hoverBelowTree || sourceMenu }"
            data-tree-motion-id="space-mount:add-folder"
            :style="{ paddingLeft: '4px', '--tree-depth': 0 }"
            :disabled="busy"
            :aria-expanded="ssh?.available ? sourceMenu : undefined"
            @click="toggleAddMenu"
          >
            <span class="tree-icon" aria-hidden="true">
              <Plus :size="14" :stroke-width="1.8" />
            </span>
            <span class="tree-label">{{ mobile ? t('新建文件夹') : t('添加文件夹') }}</span>
          </button>
        </template>
      </component>

      <!-- Blank hit zone below existing directories: hovering here reveals "+ 添加文件夹" -->
      <div
        v-if="!store.isDemo && !filesPending && hasEntries"
        class="space-mounts-below-zone"
        aria-hidden="true"
        @mouseenter="hoverBelowTree = true"
        @mouseleave="hoverBelowTree = false"
        @contextmenu.prevent="workspace && openDirectoryContextMenu('', $event)"
        @dragover="workspace && fileDragOver('', $event)"
        @dragleave="workspace && fileDragLeave('', $event)"
        @drop="workspace && fileDrop('', $event)"
      />
    </template>

    <!-- Empty state when no folders are bound yet -->
    <div v-if="!startupPending && !filesPending && !hasEntries" class="space-mounts-empty-state">
      <p>{{ t('将本地文件夹或云端目录添加到这里，像普通文件夹一样统一管理。') }}</p>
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
        @contextmenu.stop.prevent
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
