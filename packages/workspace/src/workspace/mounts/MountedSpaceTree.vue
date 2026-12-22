<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, toRefs, watch } from 'vue';
import { getActivePinia } from 'pinia';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Crosshair,
  FolderOpen,
  FolderPlus,
  LoaderCircle,
  Minimize2,
  Plus,
  Server,
  SquarePen,
  X,
} from 'lucide-vue-next';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t } from '@tano.page/workbench/i18n';
import { mobile } from '@tano.page/workbench/platform';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { vScrollFade } from '@tano.page/workbench/shell-workbench';
import ButtonVisibilityGroup from '@tano.page/workbench/shell/components/toolbar/ButtonVisibilityGroup.vue';
import {
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '@tano.page/workbench/shell/workbench-context';
import { vUiNode } from '@tano.page/workbench/ui-tree';
import FileTree from '../../files/components/FileTree.vue';
import WorkspaceIcon from '../components/WorkspaceIcon.vue';
import {
  ensureRootMounted,
  loadMountedSpacePreferences,
  resolveMountedRoots,
  saveMountedSpacePreferences,
  unmountRootFromSpace,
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
  sidebar,
  store,
  busy,
  startupPending,
  filesPending,
  sidebarView,
  closeButtonVisibilityMenus,
  repositoryActionItems,
  createNewDocument,
  createNewEntry,
  createNewWorkspace,
  noteCount,
  extensions,
  extensionActions,
  selectContext,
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
const openingMountId = ref<string | null>(null);

const ssh = computed(
  () =>
    (getActivePinia() as { _s?: Map<string, unknown> } | undefined)?._s?.get('ssh') as
      | { available?: boolean; openConnectModal?: () => void }
      | undefined,
);

function updateMountPrefs(next: MountedSpacePreferences) {
  mountPrefs.value = next;
  saveMountedSpacePreferences(next, storage);
}

// Keep any actively opened folder mounted and ordered stably.
watch(
  () => workspace.value?.id,
  (id) => {
    if (!id) return;
    openingMountId.value = null;
    let next = ensureRootMounted(mountPrefs.value, id);
    if (next.collapsedActive) {
      next = { ...next, collapsedActive: false };
    }
    if (next.focusedId && next.focusedId !== id) {
      next = { ...next, focusedId: id };
    }
    if (next !== mountPrefs.value) updateMountPrefs(next);
  },
  { immediate: true },
);

const allMountedRoots = computed<MountedRootItem[]>(() =>
  resolveMountedRoots({
    workspace: workspace.value,
    activeIcon: store.value.workspaceSettings?.icon,
    recent: store.value.recent ?? [],
    prefs: mountPrefs.value,
    isDemo: Boolean(store.value.isDemo),
    isWeb: Boolean(store.value.isWeb),
  }),
);

// Persist newly discovered recent roots into the stable visual order.
watch(
  allMountedRoots,
  (roots) => {
    const missing = roots.map((r) => r.id).filter((id) => !mountPrefs.value.order.includes(id));
    if (missing.length) {
      updateMountPrefs({
        ...mountPrefs.value,
        order: [...mountPrefs.value.order, ...missing],
      });
    }
  },
  { immediate: true },
);

const focusedRoot = computed(() =>
  mountPrefs.value.focusedId
    ? allMountedRoots.value.find((item) => item.id === mountPrefs.value.focusedId) ?? null
    : null,
);

const visibleRoots = computed(() =>
  focusedRoot.value ? [focusedRoot.value] : allMountedRoots.value,
);

const activeExpanded = computed(() => !mountPrefs.value.collapsedActive);
const canFocus = computed(() => allMountedRoots.value.length > 1);
const hasCloudRegion = computed(() => Boolean(extensions.value.regions['workspace-menu']));
const fileTreeComponent = computed(
  () => contributions.get('regions', 'workspace-file-tree')?.component ?? FileTree,
);

function toggleActiveExpanded() {
  updateMountPrefs({
    ...mountPrefs.value,
    collapsedActive: !mountPrefs.value.collapsedActive,
  });
}

function toggleFocusRoot(root: MountedRootItem) {
  const nextFocus = mountPrefs.value.focusedId === root.id ? null : root.id;
  updateMountPrefs({
    ...mountPrefs.value,
    focusedId: nextFocus,
    collapsedActive: false,
  });
}

function exitFocus() {
  updateMountPrefs({
    ...mountPrefs.value,
    focusedId: null,
  });
}

async function activateMount(root: MountedRootItem) {
  if (root.active) {
    selectContext.value('workspace');
    toggleActiveExpanded();
    return;
  }
  if (busy.value) return;
  openingMountId.value = root.id;
  try {
    await store.value.openWorkspace(root.path);
  } finally {
    if (openingMountId.value === root.id) openingMountId.value = null;
  }
}

function unmountMount(root: MountedRootItem) {
  if (root.active) return;
  updateMountPrefs(unmountRootFromSpace(mountPrefs.value, root.id));
}

function handleRootContextMenu(root: MountedRootItem, event: MouseEvent) {
  if (root.active) {
    openDirectoryContextMenu.value('', event);
  } else if (root.recentItem) {
    openWorkspaceEntryContextMenu.value(root.recentItem, event);
  }
}

// Mount-source popover ("挂载本地文件夹 / 连接 SSH 服务器")
const sourceMenu = ref(false);
const sourceTrigger = ref<HTMLButtonElement>();
const sourcePosition = ref<{ left: string; top: string }>();

function toggleMountSourceMenu() {
  if (sourceMenu.value) {
    sourceMenu.value = false;
    return;
  }
  const rect = sourceTrigger.value?.getBoundingClientRect();
  if (!rect) return;
  sourcePosition.value = {
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - 216))}px`,
    top: `${rect.bottom + 4}px`,
  };
  sourceMenu.value = true;
}

function mountSourceOutside(event: PointerEvent) {
  const target = event.target as Element | null;
  if (target?.closest('.workspace-open-menu') || sourceTrigger.value?.contains(target)) return;
  sourceMenu.value = false;
}

watch(sourceMenu, (open) => {
  if (open) window.addEventListener('pointerdown', mountSourceOutside, true);
  else window.removeEventListener('pointerdown', mountSourceOutside, true);
});
onBeforeUnmount(() => window.removeEventListener('pointerdown', mountSourceOutside, true));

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

function mountModeBadge(mode: MountedRootItem['mode']) {
  if (mode === 'ssh') return 'SSH';
  if (mode === 'web') return t('云端');
  return '';
}
</script>

<template>
  <div class="space-mounts-shell">
    <!-- Top bar: either "空间目录 +" or single-root focus return bar -->
    <div v-if="focusedRoot" class="space-mounts-header space-mounts-header--focused">
      <button
        type="button"
        class="space-mounts-back"
        :aria-label="t('返回全部挂载目录')"
        @click="exitFocus"
      >
        <ArrowLeft :size="13" :stroke-width="1.9" />
        <span>{{ t('全部目录') }}</span>
        <span class="space-mounts-count">{{ allMountedRoots.length }}</span>
      </button>
    </div>
    <div v-else class="space-mounts-header">
      <span class="space-mounts-title">{{
        store.isDemo ? t('演示空间') : t('空间目录')
      }}</span>
      <div class="space-mounts-header-actions">
        <button
          v-if="!store.isDemo && !mobile && ssh?.available"
          ref="sourceTrigger"
          type="button"
          class="icon-button space-mounts-add"
          :aria-label="t('绑定本地文件夹或连接服务器')"
          :data-tooltip="t('绑定目录')"
          aria-haspopup="menu"
          :aria-expanded="sourceMenu"
          :disabled="busy"
          @click="toggleMountSourceMenu"
        >
          <Plus :size="14" :stroke-width="1.9" />
        </button>
        <button
          v-else-if="!store.isDemo"
          type="button"
          class="icon-button space-mounts-add"
          :aria-label="mobile ? t('新建手机空间') : t('绑定本地文件夹')"
          :data-tooltip="mobile ? t('新建空间') : t('绑定本地文件夹')"
          :disabled="busy"
          @click="triggerMountFolder"
        >
          <Plus :size="14" :stroke-width="1.9" />
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="sourceMenu"
        v-surface-motion="'MountedSpaceTree:source'"
        class="dropdown compact-action-menu workspace-open-menu"
        data-surface-role="popover"
        role="menu"
        :aria-label="t('绑定目录来源')"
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

    <!-- Scrollable unified directory tree -->
    <div
      v-scroll-fade
      class="tree-scroll space-mounts-scroll"
      :class="{ 'drop-root': draggedEntry && dropFolder === '' && !dropPlaceholders.length }"
      @contextmenu.self.prevent="workspace && openDirectoryContextMenu('', $event)"
      @dragover.self="workspace && fileDragOver('', $event)"
      @dragleave.self="workspace && fileDragLeave('', $event)"
      @drop.self="workspace && fileDrop('', $event)"
    >
      <!-- Optional Cloud Extension mounted directories (Tano-cloud overlay) -->
      <div v-if="hasCloudRegion && !focusedRoot" class="space-cloud-mounts">
        <component
          :is="extensions.regions['workspace-menu']"
          :actions="extensionActions"
        />
      </div>

      <!-- Mounted top-level root directories -->
      <div v-if="visibleRoots.length" class="space-mount-list">
        <div
          v-for="root in visibleRoots"
          :key="root.id"
          class="space-mount-group"
          :class="{ 'space-mount-group--active': root.active }"
        >
          <!-- Active mounted root row (preserves .workspace-root-header & root drop target) -->
          <div
            v-if="root.active"
            class="section-label workspace-root-header space-mount-row space-mount-row--active"
            :class="{ 'drop-target': draggedEntry && dropFolder === '' }"
            :data-workspace-entry-id="root.id"
            @dragover="fileDragOver('', $event)"
            @dragleave="fileDragLeave('', $event)"
            @drop="fileDrop('', $event)"
            @contextmenu.prevent="handleRootContextMenu(root, $event)"
          >
            <button
              type="button"
              class="space-mount-trigger"
              :aria-expanded="activeExpanded"
              :title="root.path"
              @click="toggleActiveExpanded"
            >
              <component
                :is="activeExpanded ? ChevronDown : ChevronRight"
                :size="13"
                :stroke-width="1.9"
                class="space-mount-chevron"
              />
              <span class="space-mount-icon">
                <WorkspaceIcon :icon="root.icon" :mode="root.mode" :size="15" />
              </span>
              <span class="workspace-root-name space-mount-name">{{ root.name }}</span>
              <span v-if="mountModeBadge(root.mode)" class="space-mount-badge">{{
                mountModeBadge(root.mode)
              }}</span>
            </button>

            <ButtonVisibilityGroup
              v-slot="{ isVisible }"
              v-show="!draggedEntry"
              :items="repositoryActionItems"
              :active="sidebar && sidebarView === 'repository'"
              preference-key="tano.preference.repositoryHiddenActions"
              group-class="repository-actions"
              :label="t('目录操作按钮')"
              :menu-label="t('目录操作按钮显示设置')"
              @open="closeButtonVisibilityMenus"
            >
              <button
                v-if="isVisible('create')"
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
                v-if="isVisible('folder')"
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
              <button
                v-if="canFocus"
                type="button"
                class="icon-button"
                :aria-label="focusedRoot ? t('退出单目录聚焦') : t('聚焦此目录')"
                :data-tooltip="focusedRoot ? t('退出聚焦') : t('聚焦此目录')"
                @click.stop="toggleFocusRoot(root)"
              >
                <component :is="focusedRoot ? Minimize2 : Crosshair" :size="13" :stroke-width="1.7" />
              </button>
            </ButtonVisibilityGroup>
          </div>

          <!-- Active mounted root children (real FileTree) -->
          <div
            v-if="root.active && activeExpanded"
            class="space-mount-children"
          >
            <component
              :is="fileTreeComponent"
              :ref="setFileTree"
              v-if="workspace || startupPending || filesPending"
              :loading="filesPending"
              :entries="treeFiles"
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
            <div
              v-if="!filesPending && !noteCount"
              class="tree-empty space-mount-empty"
              @contextmenu.prevent="openDirectoryContextMenu('', $event)"
            >
              {{ t('空目录，点击上方新建文档。') }}
            </div>
          </div>

          <!-- Inactive mounted root row (lazy, collapsed until clicked) -->
          <div
            v-else-if="!root.active"
            class="section-label space-mount-row space-mount-row--inactive"
            :data-workspace-entry-id="root.id"
            @contextmenu.prevent="handleRootContextMenu(root, $event)"
          >
            <button
              type="button"
              class="space-mount-trigger"
              :aria-expanded="false"
              :disabled="busy"
              :title="root.path"
              @click="activateMount(root)"
            >
              <LoaderCircle
                v-if="openingMountId === root.id"
                :size="13"
                :stroke-width="2"
                class="space-mount-chevron space-mount-spinner"
              />
              <ChevronRight
                v-else
                :size="13"
                :stroke-width="1.9"
                class="space-mount-chevron"
              />
              <span class="space-mount-icon">
                <WorkspaceIcon :icon="root.icon" :mode="root.mode" :size="15" />
              </span>
              <span class="space-mount-name">{{ root.name }}</span>
              <span v-if="mountModeBadge(root.mode)" class="space-mount-badge">{{
                mountModeBadge(root.mode)
              }}</span>
            </button>
            <div class="space-mount-inactive-actions">
              <button
                type="button"
                class="icon-button"
                :aria-label="t('取消挂载（不删除本地文件）')"
                :data-tooltip="t('取消挂载')"
                :disabled="busy"
                @click.stop="unmountMount(root)"
              >
                <X :size="13" :stroke-width="1.8" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Empty state when no folders are mounted yet -->
      <div v-else-if="!startupPending && !filesPending" class="space-mounts-empty-state">
        <p>{{ t('将本地文件夹或云端目录固定到这里，统一管理你的文档与资料。') }}</p>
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
  </div>
</template>
