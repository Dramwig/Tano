<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, toRefs, watch } from 'vue';
import { getActivePinia } from 'pinia';
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  FolderOpen,
  FolderPlus,
  GitBranch,
  House,
  Search,
  Server,
  Store,
  Trash2,
} from 'lucide-vue-next';
import { isRemoteWorkspacePath } from '@tano.page/protocol';
import ShortcutHint from '@tano.page/editor/shortcut-hint';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { t } from '@tano.page/workbench/i18n/i18n';
import { mobile } from '@tano.page/workbench/platform/platform';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';
import OpenWorkspaceIcon from '@tano.page/workbench/shell/components/sidebar/OpenWorkspaceIcon.vue';
import WorkspaceMenuLayout from '@tano.page/workbench/shell/components/sidebar/WorkspaceMenuLayout.vue';
import { useWorkspaceSyncArbitrator } from '@tano.page/workbench/shell/sync-backend';
import {
  workbenchModalsKey,
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '@tano.page/workbench/shell/workbench-context';
import WorkspaceIcon from './WorkspaceIcon.vue';

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const treeMenus = inject(workbenchTreeMenusKey);
const modals = inject(workbenchModalsKey);
if (!shell || !prefs || !treeMenus || !modals) throw new Error('Workbench context is required');

const {
  workspace,
  store,
  busy,
  filesPending,
  navigationContext,
  workspaceMenu,
  toggleWorkspaceMenu,
  selectContext,
  extensions,
  extensionActions,
  openImport,
  openMarketplace,
  openSettings,
  updates,
  createNewWorkspace,
} = toRefs(shell);
const { shortcutHint } = toRefs(prefs);
const { workspaceDropdownContextMenu, openWorkspaceEntryContextMenu } = toRefs(treeMenus);
const { commandPaletteOpened, recyclePanel } = toRefs(modals);
const ssh = computed(() => (getActivePinia() as { _s?: Map<string, unknown> } | undefined)?._s?.get('ssh') as { available?: boolean; openConnectModal?: () => void } | undefined);
const contributions = useWorkbenchContributions();
const sshEnabled = isFeatureEnabled('sshRemoteWorkspace');
const syncArbitrator = useWorkspaceSyncArbitrator();
// Folder button doubles as "open local folder / connect SSH" when SSH is available,
// so the recent list only ever shows real workspaces.
const sourceMenu = ref(false);
const sourceTrigger = ref<HTMLButtonElement>();
const sourcePosition = ref<{ left: string; top: string }>();
function toggleSourceMenu() {
  if (sourceMenu.value) {
    sourceMenu.value = false;
    return;
  }
  const rect = sourceTrigger.value?.getBoundingClientRect();
  if (!rect) return;
  sourcePosition.value = {
    left: `${Math.max(8, rect.right - 200)}px`,
    top: `${rect.bottom + 4}px`,
  };
  sourceMenu.value = true;
}
function sourceOutside(event: PointerEvent) {
  const target = event.target as Element | null;
  if (target?.closest('.workspace-open-menu') || sourceTrigger.value?.contains(target)) return;
  sourceMenu.value = false;
}
watch(workspaceMenu, (open) => {
  if (!open) sourceMenu.value = false;
});
watch(sourceMenu, (open) => {
  if (open) window.addEventListener('pointerdown', sourceOutside, true);
  else window.removeEventListener('pointerdown', sourceOutside, true);
});
onBeforeUnmount(() => window.removeEventListener('pointerdown', sourceOutside, true));
const visibleRecent = () =>
  sshEnabled
    ? store.value.recent.slice(0, 8)
    : store.value.recent
        .filter((item: { path: string; remote?: { kind?: string } }) => !isRemoteWorkspacePath(item.path) && item.remote?.kind !== 'ssh')
        .slice(0, 5);
</script>

<template>
  <div class="workspace-picker-wrap">
    <button
      class="workspace-picker"
      :aria-expanded="workspaceMenu"
      aria-controls="workspace-menu"
      :aria-label="
        filesPending
          ? t('正在打开工作区…')
          : t('切换上下文：{0}', [
              navigationContext === 'home' ? t('主页') : (workspace?.name ?? t('选择工作区')),
            ])
      "
      :data-tooltip="
        filesPending
          ? t('正在打开工作区…')
          : navigationContext === 'home'
            ? t('主页')
            : (workspace?.name ?? t('选择工作区'))
      "
      @click="toggleWorkspaceMenu"
      @contextmenu.stop.prevent="toggleWorkspaceMenu"
    >
      <span class="workspace-avatar">
        <House v-if="navigationContext === 'home'" :size="15" />
        <WorkspaceIcon
          v-else
          :icon="store.workspaceSettings.icon"
          :mode="workspace?.remote?.kind === 'ssh' ? 'ssh' : store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local'"
          :size="15"
        />
      </span>
      <span class="workspace-picker-text">
        <span v-if="filesPending" class="tano-skeleton-bar" />
        <strong v-else>{{
          navigationContext === 'home' ? t('主页') : (workspace?.name ?? t('选择工作区'))
        }}</strong>
      </span>
      <component :is="workspaceMenu ? ChevronUp : ChevronDown" :size="12" />
    </button>
    <div
      v-surface-motion="'App:3'"
      v-if="workspaceMenu"
      id="workspace-menu"
      class="dropdown compact-action-menu sidebar-popover workspace-dropdown"
      data-surface-role="popover"
      @contextmenu.stop.prevent="workspaceDropdownContextMenu"
    >
      <button
        class="context-menu-item"
        type="button"
        :aria-current="navigationContext === 'home' ? 'true' : undefined"
        @click="selectContext('home')"
      >
        <House :size="16" /><span class="recent-name">{{ t('主页') }}</span>
        <Check v-if="navigationContext === 'home'" :size="15" />
      </button>
      <div class="menu-divider" />
      <component
        :is="extensions.regions['workspace-menu-layout'] ?? WorkspaceMenuLayout"
        :navigation-context="navigationContext"
        @select-workspace="selectContext('workspace')"
        :actions="extensionActions"
      >
        <template v-if="extensions.regions['workspace-settings']" #settings>
          <component :is="extensions.regions['workspace-settings']" :actions="extensionActions" />
        </template>
        <template #default>
          <button
            role="menuitem"
            @click="
              workspaceMenu = false;
              commandPaletteOpened = true;
            "
          >
            <Search :size="16" />{{ t('命令中心') }}
            <span class="menu-shortcut"><ShortcutHint :label="shortcutHint('commandPalette')" /></span>
          </button>
          <component
            :is="extensions.regions['workspace-settings']"
            v-if="
              extensions.regions['workspace-menu-layout'] &&
              extensions.regions['workspace-settings']
            "
            :actions="extensionActions"
          />
          <button
            v-if="workspace && syncArbitrator.hasAvailableBackend(workspace.id)"
            role="menuitem"
            data-autp-id="workspace-menu.git-sync"
            :disabled="busy"
            @click="
              workspaceMenu = false;
              syncArbitrator.openPanel(workspace.id);
            "
          >
            <GitBranch :size="16" />{{ t('Git 与同步') }}
          </button>
          <button
            v-if="workspace && contributions.get('regions', 'import-panel')"
            role="menuitem"
            data-autp-id="workspace-menu-import"
            :disabled="workspace.readOnly || busy"
            @click="openImport"
          >
            <ArrowDownToLine :size="16" />{{ t('导入') }}
          </button>
          <button
            v-if="workspace"
            role="menuitem"
            :disabled="busy"
            @click="
              workspaceMenu = false;
              openMarketplace();
            "
          >
            <Store :size="16" />{{ t('市场') }}
          </button>
          <button role="menuitem" @click="openSettings('about')">
            <CircleHelp :size="16" />{{ t('关于 Tano / 同页')
            }}{{ updates.state.candidate ? t(' · 有新版本') : '' }}
          </button>
          <div v-if="extensions.regions['account-note']" class="menu-divider" />
          <component
            :is="extensions.regions['account-note']"
            v-if="extensions.regions['account-note']"
            :actions="extensionActions"
          />
          <div
            v-if="
              extensions.regions['mode-switch'] ||
              (mobile && workspace) ||
              extensions.regions['workspace-history'] ||
              extensions.regions['sign-out']
            "
            class="menu-divider"
          />
          <component
            :is="extensions.regions['mode-switch']"
            v-if="extensions.regions['mode-switch']"
            :actions="extensionActions"
          />
          <button
            v-if="mobile && workspace"
            role="menuitem"
            @click="
              workspaceMenu = false;
              recyclePanel = true;
            "
          >
            <Trash2 :size="16" />{{ t('手机回收站') }}
          </button>
          <component
            :is="extensions.regions['workspace-history']"
            v-if="extensions.regions['workspace-history']"
            :actions="extensionActions"
          />
          <component
            :is="extensions.regions['sign-out']"
            v-if="extensions.regions['sign-out']"
            :actions="extensionActions"
          />
        </template>
        <template #workspaces>
          <button
            class="context-menu-item"
            v-if="
              workspace &&
              !store.recent.some((item: { id: string }) => item.id === workspace?.id) &&
              !extensions.regions['workspace-menu-layout']
            "
            type="button"
            :data-workspace-entry-id="workspace.id"
            :aria-current="navigationContext === 'workspace' ? 'true' : undefined"
            @click="selectContext('workspace')"
          >
            <WorkspaceIcon
              :icon="store.workspaceSettings.icon"
              :mode="store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local'"
              :size="16"
            /><span class="recent-name">{{ workspace.name }}</span>
            <Check v-if="navigationContext === 'workspace'" :size="15" />
          </button>
          <component
            v-if="extensions.regions['workspace-menu']"
            :is="extensions.regions['workspace-menu']"
            :actions="extensionActions"
          />
          <template v-else>
            <button
              v-if="store.isDemo || mobile"
              :disabled="busy"
              @click="
                workspaceMenu = false;
                store.isDemo && workspace ? openSettings('about') : store.openWorkspace();
              "
            >
              <FolderOpen :size="16" />{{
                store.isDemo
                  ? workspace
                    ? t('了解演示存储')
                    : t('打开演示工作区')
                  : t('打开默认手机空间')
              }}
            </button>

            <button v-if="mobile" :disabled="busy" @click="createNewWorkspace">
              <FolderPlus :size="16" />{{ t('新建手机空间') }}
            </button>
            <template v-if="visibleRecent().length || (!store.isDemo && !mobile)">
              <div v-if="store.isDemo || mobile" class="menu-divider" />
              <div class="workspace-recent-heading">
                <span class="recent-label">{{
                  store.isDemo ? t('最近工作空间') : t('本地工作区')
                }}</span>
                <button
                  v-if="!store.isDemo && !mobile && ssh?.available"
                  ref="sourceTrigger"
                  type="button"
                  class="workspace-recent-open"
                  :aria-label="t('打开或连接工作区')"
                  :data-tooltip="t('打开或连接工作区')"
                  aria-haspopup="menu"
                  :aria-expanded="sourceMenu"
                  :disabled="busy"
                  @click="toggleSourceMenu"
                >
                  <OpenWorkspaceIcon :size="16" />
                </button>
                <button
                  v-else-if="!store.isDemo && !mobile"
                  type="button"
                  class="workspace-recent-open"
                  :aria-label="t('打开新的本地文件夹')"
                  :data-tooltip="t('打开新的本地文件夹')"
                  :disabled="busy"
                  @click="
                    workspaceMenu = false;
                    store.openWorkspace();
                  "
                >
                  <OpenWorkspaceIcon :size="16" />
                </button>
              </div>
              <Teleport to="body">
                <div
                  v-if="sourceMenu"
                  v-surface-motion="'WorkspacePickerMenu:source'"
                  class="dropdown compact-action-menu workspace-open-menu"
                  data-surface-role="popover"
                  role="menu"
                  :aria-label="t('打开或连接工作区')"
                  :style="sourcePosition"
                  @keydown.esc.stop.prevent="sourceMenu = false"
                >
                  <button
                    type="button"
                    role="menuitem"
                    :disabled="busy"
                    @click="
                      sourceMenu = false;
                      workspaceMenu = false;
                      store.openWorkspace();
                    "
                  >
                    <FolderOpen :size="14" /><span>{{ t('打开本地文件夹…') }}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    :disabled="busy"
                    @click="
                      sourceMenu = false;
                      workspaceMenu = false;
                      ssh?.openConnectModal?.();
                    "
                  >
                    <Server :size="14" /><span>{{ t('连接 SSH 服务器…') }}</span>
                  </button>
                </div>
              </Teleport>
              <button
                class="context-menu-item"
                v-for="item in visibleRecent()"
                :key="item.id"
                :data-tooltip="item.path"
                :disabled="busy"
                :aria-current="
                  navigationContext === 'workspace' && item.id === workspace?.id
                    ? 'true'
                    : undefined
                "
                :data-workspace-entry-id="item.id"
                @mousedown.right.stop.prevent="openWorkspaceEntryContextMenu(item, $event)"
                @contextmenu.stop.prevent="openWorkspaceEntryContextMenu(item, $event)"
                @click="
                  workspaceMenu = false;
                  item.id === workspace?.id
                    ? selectContext('workspace')
                    : store.openWorkspace(item.path);
                "
              >
                <span class="workspace-list-avatar">
                  <WorkspaceIcon
                    :icon="item.id === workspace?.id ? store.workspaceSettings.icon : item.icon"
                    :mode="item.remote?.kind === 'ssh' || isRemoteWorkspacePath(item.path) ? 'ssh' : store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local'"
                    :size="16"
                  />
                </span>
                <span class="recent-name">{{ item.name }}</span>
                <Check
                  v-if="navigationContext === 'workspace' && item.id === workspace?.id"
                  :size="15"
                />
              </button>
            </template>
          </template>
        </template>
      </component>
    </div>
  </div>
</template>
