<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, toRefs, watch, type Component } from 'vue';
import { FolderPlus, SquarePen } from 'lucide-vue-next';
import { openExternalUrl } from '../../../../platform/native-bridge';
import HelpLauncher from '../../../../help/components/HelpLauncher.vue';
import { t } from '../../../../i18n/i18n';
import { mobile } from '../../../../platform/platform';
import { isOverlaySidebarNavHidden } from '../../navigation/overlay-mapping';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import { sidebarNavigation } from '../../navigation/placement';
import { vScrollFade } from '../../layout/scroll-fade';
import { playSidebarEntrance } from '../../layout/sidebar-entrance';
import {
  workbenchDocumentsKey,
  workbenchModalsKey,
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '../../../../shell/workbench-context';
import ButtonVisibilityGroup from '../toolbar/ButtonVisibilityGroup.vue';
import ShortcutHint from '../../../../primitives/ShortcutHint.vue';
import SidebarNavigation from './SidebarNavigation.vue';
import SidebarResizeHandle from './SidebarResizeHandle.vue';
import WorkspaceSidebar from './WorkspaceSidebar.vue';
import WorkspaceViewSwitcher from './WorkspaceViewSwitcher.vue';
import { vUiNode } from '../../../../ui-tree/vue';
import { useWindowContext } from '../../windows/context';
import { handleWindowDragDblClick, handleWindowDragMouseDown } from '../../windows/window-drag';

const props = defineProps<{
  appMenuOpen: boolean;
}>();

const emit = defineEmits<{
  'toggle-app-menu': [];
  'brand-button': [el: HTMLElement | null];
}>();

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
const treeMenus = inject(workbenchTreeMenusKey);
const modals = inject(workbenchModalsKey);
if (!shell || !prefs || !documents || !treeMenus || !modals) {
  throw new Error('Workbench context is required');
}

const contributions = useWorkbenchContributions();
const windowContext = useWindowContext();

const {
  native,
  workspace,
  compactPanes,
  isAuxiliaryWindow,
  sidebar,
  toggleSidebar,
  store,
  busy,
  activeId,
  startupPending,
  filesPending,
  switchingWorkspace,
  mainColumn,
  returnHome,
  sidebarHeaderItems,
  closeButtonVisibilityMenus,
  extensionViews,
  viewActions,
  navigationContext,
  sidebarNavigationItems,
  navigationModule,
  selectModule,
  openHomeView,
  sidebarView,
  workspaceView,
  selectWorkspaceView,
  workspaceMenu,
  repositoryActionItems,
  createNewDocument,
  createNewEntry,
  createNewWorkspace,
  noteCount,
  extensions,
  extensionActions,
  openSettings,
  helpContext,
  helpAvailability,
  helpBlocked,
  documentationBaseUrl,
} = toRefs(shell);

const { shortcuts, shortcutHint } = toRefs(prefs);

const { menu } = toRefs(documents);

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

const { modal, settingsPanel, showModal } = toRefs(modals);

// Switching sidebar views replays the mail-style entrance on the new view.
// Opening/closing the sidebar itself keeps its own slide, so a hidden sidebar
// does not play.
const sidebarHeader = ref<HTMLElement | null>(null);
const sidebarHeaderActions = ref<InstanceType<typeof ButtonVisibilityGroup> | null>(null);
let stopEntrance: (() => void) | undefined;
onBeforeUnmount(() => stopEntrance?.());

function onSidebarHeaderMouseDown(event: MouseEvent) {
  if (!native.value || mobile) return;
  handleWindowDragMouseDown(event, windowContext.native);
}

function onSidebarHeaderDblClick(event: MouseEvent) {
  if (!native.value || mobile) return;
  handleWindowDragDblClick(event, windowContext.native);
}

function onSidebarHeaderContextMenu(event: MouseEvent) {
  if (event.defaultPrevented) return;
  if (props.appMenuOpen) emit('toggle-app-menu');
  sidebarHeaderActions.value?.openMenu(event);
}

function onSidebarHeaderKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    if (props.appMenuOpen) emit('toggle-app-menu');
    sidebarHeaderActions.value?.openMenu(event);
  }
}

const brandButton = ref<HTMLElement | null>(null);
function setBrandButton(el: unknown) {
  brandButton.value = (el as HTMLElement | null) ?? null;
  emit('brand-button', brandButton.value);
}

const mountedSpaceTreeRegion = computed(() => contributions.get('regions', 'workspace-space-tree'));
const hasMountedSpaceTree = computed(() => Boolean(mountedSpaceTreeRegion.value));
const emptySpaceFilesMode = ref(true);
watch(
  () => workspace.value?.id,
  (id) => {
    if (id) emptySpaceFilesMode.value = false;
  },
);
const activeSidebarView = computed(() => {
  if (hasMountedSpaceTree.value && !workspace.value && emptySpaceFilesMode.value) {
    return 'repository';
  }
  return sidebarView.value;
});
watch(
  () => `${navigationModule.value}\u0000${activeSidebarView.value}`,
  async (_, __, onCleanup) => {
    let cancelled = false;
    onCleanup(() => { cancelled = true; });
    stopEntrance?.();
    stopEntrance = undefined;
    await nextTick();
    if (cancelled || !sidebar.value) return;
    stopEntrance = playSidebarEntrance(sidebarHeader.value?.parentElement);
  },
);
const unifiedExtensionViews = computed<{ id: string; label: string; icon: Component }[]>(() => {
  if (!hasMountedSpaceTree.value || !store.value.workspaceSettings.showCollaborationViews) return [];
  return extensionViews.value
    .filter((view: { sidebar?: unknown; icon?: unknown }) => Boolean(view.sidebar && view.icon))
    .map((view: { id: string; label: string; icon: Component }) => ({
      id: view.id,
      label: view.label,
      icon: view.icon,
    }));
});
const unifiedViewValue = computed(() => {
  if (!hasMountedSpaceTree.value) return workspaceView.value;
  if (activeSidebarView.value === 'plan') return 'events';
  return activeSidebarView.value;
});
function selectUnifiedView(id: string) {
  if (!hasMountedSpaceTree.value) {
    selectWorkspaceView.value(id);
    return;
  }
  if (unifiedExtensionViews.value.some((view) => view.id === id)) {
    emptySpaceFilesMode.value = false;
    selectModule.value(id);
    return;
  }
  if (id.startsWith('view:')) {
    emptySpaceFilesMode.value = false;
    openHomeView.value(id);
    return;
  }
  if (!workspace.value) {
    if (id === 'repository') {
      emptySpaceFilesMode.value = true;
      return;
    }
    emptySpaceFilesMode.value = false;
    selectModule.value(id === 'events' ? 'plan' : id);
    return;
  }
  emptySpaceFilesMode.value = false;
  selectWorkspaceView.value(id);
}
</script>

<template>
  <WorkspaceSidebar
    v-if="!isAuxiliaryWindow"
    :open="sidebar"
    :compact="compactPanes"
    :resizing="prefs.resizingSidebar"
    :content-element="mainColumn"
    @dismiss="sidebar = false"
  >
    <div
      ref="sidebarHeader"
      v-ui-node="{ id: 'sidebar:header', parent: 'sidebar', kind: 'section', label: t('顶部快捷栏'), defaultAction: false }"
      class="sidebar-header"
      :data-window-drag="native && !mobile ? '' : undefined"
      @mousedown="onSidebarHeaderMouseDown"
      @dblclick="onSidebarHeaderDblClick"
      @contextmenu="onSidebarHeaderContextMenu"
      @keydown="onSidebarHeaderKeydown"
    >
      <div class="sidebar-brand-slot">
        <button
          v-if="native && !mobile"
          :ref="setBrandButton"
          v-ui-node="{ id: 'sidebar:btn:app-menu', parent: 'sidebar:header', kind: 'item', label: t('同页主菜单'), state: { open: props.appMenuOpen } }"
          type="button"
          class="brand brand-menu-button"
          aria-haspopup="menu"
          :aria-expanded="props.appMenuOpen"
          :aria-label="t('同页')"
          @click="emit('toggle-app-menu')"
        >
          <img src="../../../../assets/tano-logo.svg" alt="" />
        </button>
        <component
          :is="native ? 'div' : 'a'"
          v-else
          class="brand"
          :href="native ? undefined : '/'"
          :aria-label="native ? undefined : t('返回同页首页')"
          @click="returnHome"
        >
          <img src="../../../../assets/tano-logo.svg" alt="" />
        </component>
      </div>
      <ButtonVisibilityGroup
        ref="sidebarHeaderActions"
        :items="sidebarHeaderItems"
        :active="sidebar"
        preference-key="tano.preference.sidebarHiddenHeaderActions"
        group-class="sidebar-header-actions"
        :label="t('侧栏顶部按钮')"
        :menu-label="t('侧栏顶部按钮显示设置')"
        @open="closeButtonVisibilityMenus"
      >
        <template #default="{ isVisible }">
          <template v-if="navigationModule === 'workspace'">
            <template v-for="item in sidebarHeaderItems" :key="item.id">
              <component
                :is="item.component"
                v-if="item.component && isVisible(item.id) && !isOverlaySidebarNavHidden(item.id, store.overlaySnapshot?.hiddenSidebarItems)"
              />
            </template>
          </template>
          <template v-for="view in extensionViews" :key="`header-${view.id}`">
            <component
              :is="view.header"
              v-if="
                (view.scope === 'account' || store.workspaceSettings.showCollaborationViews) &&
                view.header &&
                isVisible(view.id)
              "
              :actions="viewActions[view.id]"
            />
          </template>
        </template>
        <template v-if="toggleSidebar" #menu-footer="{ close }">
          <div v-if="sidebarHeaderItems.length" class="menu-divider" role="separator" />
          <button
            type="button"
            role="menuitem"
            @click="
              close(false);
              toggleSidebar();
            "
          >
            <span class="button-visibility-menu-check" aria-hidden="true" />
            <span class="button-visibility-menu-label">{{ t('收起侧栏') }}</span>
            <kbd v-if="shortcutHint?.('toggleSidebar')" class="menu-shortcut" aria-hidden="true">
              <ShortcutHint :label="shortcutHint('toggleSidebar')" />
            </kbd>
          </button>
        </template>
      </ButtonVisibilityGroup>
    </div>

    <SidebarNavigation
      v-if="navigationContext === 'home' && !hasMountedSpaceTree"
      v-slot="{ isVisible, orderStyle }"
      :items="sidebarNavigationItems"
      :active="sidebar"
      :overlay-hidden-ids="store.overlaySnapshot?.hiddenSidebarItems"
      :overlay-order="store.overlaySnapshot?.sidebarOrder"
      @open="closeButtonVisibilityMenus"
    >
      <template v-for="item in sidebarNavigation(contributions)" :key="item.id">
        <component
          :is="item.component"
          v-if="item.component && item.available !== false && isVisible(item.id)"
          :style="orderStyle(item.id)"
        />
      </template>
      <template v-for="view in extensionViews" :key="view.id">
        <button
          v-if="
            store.workspaceSettings.showCollaborationViews && view.sidebar && isVisible(view.id)
          "
          type="button"
          class="sidebar-navigation-button"
          :style="orderStyle(view.id)"
          :aria-label="view.label"
          :data-tooltip="view.label"
          :aria-controls="`sidebar-${view.id}`"
          :aria-pressed="sidebarView === view.id"
          @click="selectModule(view.id)"
        >
          <component :is="view.icon" :size="18" :stroke-width="1.6" aria-hidden="true" />
          <span :aria-hidden="sidebarView !== view.id"><span>{{ view.label }}</span></span>
        </button>
      </template>
    </SidebarNavigation>

    <div v-show="hasMountedSpaceTree || navigationModule === 'workspace'" class="sidebar-view-header">
      <WorkspaceViewSwitcher
        :model-value="unifiedViewValue"
        :extra-views="unifiedExtensionViews"
        :can-hide-sidebar="Boolean(toggleSidebar)"
        :hide-sidebar-shortcut="shortcutHint?.('toggleSidebar')"
        @update:model-value="selectUnifiedView"
        @hide-sidebar="toggleSidebar?.()"
        :active="sidebar && !workspaceMenu && !modal && !settingsPanel"
        @open="closeButtonVisibilityMenus"
      />
    </div>

    <div
      v-if="!hasMountedSpaceTree"
      v-show="navigationModule === 'workspace' && activeSidebarView === 'repository'"
      class="section-label workspace-root-header"
      :class="{ 'drop-target': draggedEntry && dropFolder === '' }"
      @dragover="fileDragOver('', $event)"
      @dragleave="fileDragLeave('', $event)"
      @drop="fileDrop('', $event)"
      @contextmenu.self.prevent="openDirectoryContextMenu('', $event)"
    >
      <span
        class="workspace-root-name"
        :title="workspace?.name"
        @contextmenu.prevent="openDirectoryContextMenu('', $event)"
        >{{ workspace?.name ?? '' }}</span
      >
      <ButtonVisibilityGroup
        v-slot="{ isVisible }"
        v-show="!draggedEntry"
        :items="repositoryActionItems"
        :active="sidebar && activeSidebarView === 'repository'"
        preference-key="tano.preference.repositoryHiddenActions"
        group-class="repository-actions"
        :label="t('工作区按钮')"
        :menu-label="t('工作区按钮显示设置')"
        @open="closeButtonVisibilityMenus"
      >
        <button
          v-if="isVisible('create')"
          v-ui-node="{ id: 'sidebar:btn:new-document', parent: 'sidebar:files', kind: 'item', commandId: 'workbench.new', label: t('新建文档') }"
          type="button"
          class="icon-button"
          :aria-label="t('新建文档')"
          :data-tooltip="t('新建文档')"
          :data-tooltip-shortcut="shortcuts.newDocument"
          :disabled="!workspace || workspace.readOnly || busy"
          @click="createNewDocument"
        >
          <SquarePen :size="15" :stroke-width="1.6" />
        </button>
        <button
          v-if="isVisible('folder')"
          v-ui-node="{ id: 'sidebar:btn:new-folder', parent: 'sidebar:files', kind: 'item', commandId: 'workbench.folder', label: t('新建文件夹') }"
          type="button"
          class="icon-button"
          :aria-label="t('新建文件夹')"
          :data-tooltip="t('新建文件夹')"
          :disabled="!workspace || workspace.readOnly || busy"
          @click="createNewEntry('folder')"
        >
          <FolderPlus :size="15" :stroke-width="1.6" />
        </button>
      </ButtonVisibilityGroup>
    </div>

    <component
      :is="contributions.get('regions', 'plugin-sidebar-view')?.component"
      v-if="contributions.get('regions', 'plugin-sidebar-view') && activeSidebarView.startsWith('plugin-sidebar:')"
      :view-key="activeSidebarView.slice(15)"
    />
    <div
      v-show="activeSidebarView === 'repository'"
      id="sidebar-repository-panel"
      v-ui-node="activeSidebarView === 'repository' ? { id: 'sidebar:files', parent: 'sidebar', kind: 'section', label: t('空间目录'), defaultAction: false } : false"
      class="sidebar-content"
    >
      <component
        :is="mountedSpaceTreeRegion?.component"
        v-if="hasMountedSpaceTree"
      />
      <div
        v-else
        v-scroll-fade
        class="tree-scroll"
        :class="{ 'drop-root': draggedEntry && dropFolder === '' && !dropPlaceholders.length }"
        @contextmenu.self.prevent="openDirectoryContextMenu('', $event)"
        @dragover.self="fileDragOver('', $event)"
        @dragleave.self="fileDragLeave('', $event)"
        @drop.self="fileDrop('', $event)"
      >
        <component
          :is="contributions.get('regions', 'workspace-file-tree')?.component"
          :ref="setFileTree"
          v-if="contributions.get('regions', 'workspace-file-tree') && (workspace || startupPending || filesPending)"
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
          class="tree-empty"
          @contextmenu.prevent="openDirectoryContextMenu('', $event)"
        >
          {{ t('你的下一页，') }}<br />{{ t('从一个新文档开始。') }}
        </div>
      </div>
    </div>

    <template v-for="item in sidebarNavigation(contributions)" :key="item.id">
      <component
        :is="item.sidebar"
        v-if="item.sidebar && item.available !== false && (item.retainSidebar || (item.sidebarMatches ? item.sidebarMatches(activeSidebarView) : item.id === activeSidebarView))"
        v-show="item.sidebarMatches ? item.sidebarMatches(activeSidebarView) : item.id === activeSidebarView"
      />
    </template>
    <template v-for="view in extensionViews" :key="view.id">
      <div
        v-if="view.sidebar"
        v-show="activeSidebarView === view.id"
        :id="`sidebar-${view.id}`"
        class="extension-sidebar"
      >
        <component :is="view.sidebar" :actions="viewActions[view.id]" />
      </div>
    </template>

    <div
      v-ui-node="{ id: 'sidebar:footer', parent: 'sidebar', kind: 'section', label: t('侧栏底部栏'), ariaFallback: { lazy: true }, defaultAction: false }"
      class="sidebar-bottom"
    >
      <div class="sidebar-bottom-primary">
        <component
          :is="extensions.regions['sidebar-footer']"
          v-if="extensions.regions['sidebar-footer']"
          :actions="extensionActions"
        />
        <component
          :is="extensions.regions['local-menu-login']"
          v-if="extensions.regions['local-menu-login']"
          :actions="extensionActions"
        />
      </div>
      <div class="sidebar-bottom-actions">
        <component
          :is="contributions.get('regions', 'workspace-picker-menu')?.component"
          v-if="contributions.get('regions', 'workspace-picker-menu')"
        />
        <component
          :is="contributions.get('regions', 'sidebar-update-button')?.component"
          v-if="contributions.get('regions', 'sidebar-update-button')"
        >
          <HelpLauncher
            :context="helpContext"
            :availability="helpAvailability"
            :available="sidebar && !isAuxiliaryWindow"
            :blocked="helpBlocked"
            :scope="`${navigationContext}:${workspace?.id ?? 'home'}:${activeId}`"
            :documentation-base-url="documentationBaseUrl"
            :native="native"
            @open="
              workspaceMenu = false;
              menu = false;
            "
            @settings="openSettings"
            @documentation="openExternalUrl($event).catch(store.report)"
          />
        </component>
        <HelpLauncher
          v-else
          :context="helpContext"
          :availability="helpAvailability"
          :available="sidebar && !isAuxiliaryWindow"
          :blocked="helpBlocked"
          :scope="`${navigationContext}:${workspace?.id ?? 'home'}:${activeId}`"
          :documentation-base-url="documentationBaseUrl"
          :native="native"
          @open="
            workspaceMenu = false;
            menu = false;
          "
          @settings="openSettings"
          @documentation="openExternalUrl($event).catch(store.report)"
        />
      </div>
    </div>

    <SidebarResizeHandle v-if="!compactPanes && !switchingWorkspace" />
  </WorkspaceSidebar>
</template>
