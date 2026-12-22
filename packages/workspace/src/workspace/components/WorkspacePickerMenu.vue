<script setup lang="ts">
import { computed, inject, toRefs } from 'vue';
import { getActivePinia } from 'pinia';
import {
  ArrowDownToLine,
  ChevronDown,
  ChevronUp,
  CircleHelp,
  FolderOpen,
  GitBranch,
  Search,
  Server,
  Settings2,
  Store,
  Trash2,
} from 'lucide-vue-next';
import ShortcutHint from '@tano.page/editor/shortcut-hint';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t } from '@tano.page/workbench/i18n';
import { mobile } from '@tano.page/workbench/platform';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { useWorkspaceSyncArbitrator } from '@tano.page/workbench/shell-workbench';
import {
  workbenchModalsKey,
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '@tano.page/workbench/shell/workbench-context';
import { PERSONAL_SPACE_ID, getActiveUnifiedSpace } from '../mounts';

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const treeMenus = inject(workbenchTreeMenusKey);
const modals = inject(workbenchModalsKey);
if (!shell || !prefs || !treeMenus || !modals) throw new Error('Workbench context is required');

const {
  workspace,
  store,
  busy,
  workspaceMenu,
  toggleWorkspaceMenu,
  extensions,
  extensionActions,
  openImport,
  openMarketplace,
  openSettings,
  updates,
} = toRefs(shell);
const { shortcutHint } = toRefs(prefs);
const { workspaceDropdownContextMenu } = toRefs(treeMenus);
const { commandPaletteOpened, recyclePanel } = toRefs(modals);
const contributions = useWorkbenchContributions();
const syncArbitrator = useWorkspaceSyncArbitrator();
const ssh = computed(
  () =>
    (getActivePinia() as { _s?: Map<string, unknown> } | undefined)?._s?.get('ssh') as
      | { available?: boolean; openConnectModal?: () => void }
      | undefined,
);
async function addLocalFolder() {
  workspaceMenu.value = false;
  const unified = getActiveUnifiedSpace();
  if (unified && workspace.value?.id === PERSONAL_SPACE_ID) {
    const mounted = await unified.mountFolder();
    if (mounted) await store.value.refresh();
    return;
  }
  await store.value.openWorkspace();
}
</script>

<template>
  <div class="workspace-picker-wrap">
    <button
      class="workspace-picker workspace-utility-trigger"
      :aria-expanded="workspaceMenu"
      aria-controls="workspace-menu"
      :aria-label="t('空间与设置')"
      :data-tooltip="t('空间与设置')"
      @click="toggleWorkspaceMenu"
      @contextmenu.stop.prevent="toggleWorkspaceMenu"
    >
      <span class="workspace-avatar">
        <Settings2 :size="15" :stroke-width="1.7" />
      </span>
      <span class="workspace-picker-text">
        <strong>{{ t('空间与设置') }}</strong>
      </span>
      <component :is="workspaceMenu ? ChevronUp : ChevronDown" :size="12" />
    </button>
    <div
      v-surface-motion="'App:3'"
      v-if="workspaceMenu"
      id="workspace-menu"
      class="dropdown compact-action-menu sidebar-popover workspace-dropdown"
      data-surface-role="popover"
      role="menu"
      :aria-label="t('空间与设置')"
      @contextmenu.stop.prevent="workspaceDropdownContextMenu"
    >
      <button
        v-if="!store.isDemo && !mobile"
        role="menuitem"
        :disabled="busy"
        @click="addLocalFolder"
      >
        <FolderOpen :size="16" />{{ t('绑定本地文件夹…') }}
      </button>
      <button
        v-if="!store.isDemo && !mobile && ssh?.available"
        role="menuitem"
        :disabled="busy"
        @click="
          workspaceMenu = false;
          ssh?.openConnectModal?.();
        "
      >
        <Server :size="16" />{{ t('连接 SSH 目录…') }}
      </button>
      <div v-if="!store.isDemo && !mobile" class="menu-divider" />
      <button
        role="menuitem"
        @click="
          workspaceMenu = false;
          openSettings();
        "
      >
        <Settings2 :size="16" />{{ t('设置') }}
      </button>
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
        v-if="extensions.regions['workspace-settings']"
        :actions="extensionActions"
      />
      <div class="menu-divider" />
      <button
        v-if="store.isDemo && workspace"
        role="menuitem"
        @click="
          workspaceMenu = false;
          openSettings('about');
        "
      >
        <FolderOpen :size="16" />{{ t('了解演示存储') }}
      </button>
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
      <button
        role="menuitem"
        @click="
          workspaceMenu = false;
          openSettings('about');
        "
      >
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
    </div>
  </div>
</template>
