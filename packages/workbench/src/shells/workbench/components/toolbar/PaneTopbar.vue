<script setup lang="ts">
import { computed, inject, toRefs } from 'vue';
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  List,
  LockKeyhole,
  PanelLeftOpen,
} from 'lucide-vue-next';
import type { WorkspacePane } from '@tano.page/protocol';
import { t } from '../../../../i18n/i18n';
import { mobile } from '../../../../platform/platform';
import type { DocumentTab, OpenDocument } from '../../../../shell/contracts/workbench-session';
import { shortcutAriaLabel, shortcutKeys } from '../../navigation/shortcuts';
import {
  workbenchDocumentsKey,
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '../../../../shell/workbench-context';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import { paneTopbarPlacement } from '../../navigation/placement';
import ButtonVisibilityGroup from './ButtonVisibilityGroup.vue';
import WorkspaceBreadcrumb from '../sidebar/WorkspaceBreadcrumb.vue';
import { useWindowContext } from '../../windows/context';
import { handleWindowDragDblClick, handleWindowDragMouseDown } from '../../windows/window-drag';

const props = defineProps<{
  pane: WorkspacePane;
  active?: OpenDocument;
  tab?: DocumentTab;
  isAuxiliaryWindow: boolean;
  windowDrag?: boolean;
}>();

const windowContext = useWindowContext();

function onTopbarMouseDown(event: MouseEvent) {
  if (!props.windowDrag) return;
  handleWindowDragMouseDown(event, windowContext.native);
}

function onTopbarDblClick(event: MouseEvent) {
  if (!props.windowDrag) return;
  handleWindowDragDblClick(event, windowContext.native);
}

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
const treeMenus = inject(workbenchTreeMenusKey);
if (!shell || !prefs || !documents || !treeMenus) throw new Error('Workbench context is required');

const {
  native,
  workspace,
  filesPending,
  sidebar,
  toggleSidebar,
  store,
  extensions,
  extensionActions,
  workspaceStatusLabel,
  openEntry,
  openBreadcrumbDirectory,
  topbarVisibilityItems,
  closeButtonVisibilityMenus,
  canNavigatePage,
  navigatePage,
  paneButterflyScope,
  touchLayout,
  attachments,
} = toRefs(shell);
const { tabsEnabled, shortcuts } = toRefs(prefs);
const {
  paneDocumentStatus,
  attachmentStatus,
  currentAttachmentStatus,
  showOutline,
  touchOutlineOpen,
} = toRefs(documents);
const {
  treeDocumentIcons,
  loadTreeDocumentIcon,
  openBreadcrumbContextMenu,
} = toRefs(treeMenus);
const contributions = useWorkbenchContributions();
const paneContext = computed(() => ({
  tabId: props.pane.activeId,
  tab: props.tab,
  document: props.active,
  file: props.tab?.file,
}));
const activeTabView = computed(() => contributions.resolveTabView(paneContext.value));
const topbar = computed(() => activeTabView.value?.topbar);
const viewHasTopbar = computed(
  () => !activeTabView.value || Boolean(topbar.value && !topbar.value.hidden),
);
const hideBreadcrumb = computed(() =>
  Boolean(
    !viewHasTopbar.value ||
      topbar.value?.hideBreadcrumb ||
      !props.pane.activeId ||
      props.tab?.blank ||
      props.pane.activeId.startsWith('blank:'),
  ),
);
const placement = computed(() => paneTopbarPlacement(contributions, paneContext.value));
const viewStatusComponent = computed(() => contributions.get('viewStatusItems', 'document-status')?.component);
</script>

<template>
  <ButtonVisibilityGroup
    v-slot="{ isVisible }"
    :items="topbarVisibilityItems(pane.activeId, !!active, pane.id === store.activePaneId)"
    preference-key="tano.preference.documentHiddenTools"
    tag="header"
    :group-class="topbar?.className ? 'topbar ' + topbar.className : 'topbar'"
    :label="topbar?.label ?? t('文档顶部栏')"
    :menu-label="t('顶部栏显示设置')"
    :data-window-drag="windowDrag ? '' : undefined"
    @mousedown="onTopbarMouseDown"
    @dblclick="onTopbarDblClick"
    @open="closeButtonVisibilityMenus"
  >
    <div
      v-if="
        (native && !tabsEnabled && (isVisible('back') || isVisible('forward'))) ||
        (!sidebar && !(native && !mobile && workspace))
      "
      class="topbar-navigation"
      :data-surface-role="topbar?.surfaceRole"
      role="group"
      :aria-label="topbar?.navigationLabel ?? t('文档导航')"
    >
      <button
        v-if="!sidebar && !(native && !mobile && workspace)"
        type="button"
        class="icon-button"
        :aria-label="t('展开侧栏')"
        :data-tooltip="t('展开侧栏')"
        :data-tooltip-shortcut="shortcuts.toggleSidebar"
        @click="toggleSidebar"
      >
        <PanelLeftOpen :size="16" :stroke-width="1.6" />
      </button>
      <button
        v-if="native && !tabsEnabled && isVisible('back')"
        type="button"
        class="icon-button"
        :aria-label="t('后退')"
        :data-tooltip="t('后退')"
        :disabled="!canNavigatePage(-1)"
        @click="navigatePage(-1)"
      >
        <ArrowLeft :size="16" :stroke-width="1.6" />
      </button>
      <button
        v-if="native && !tabsEnabled && isVisible('forward')"
        type="button"
        class="icon-button"
        :aria-label="t('前进')"
        :data-tooltip="t('前进')"
        :disabled="!canNavigatePage(1)"
        @click="navigatePage(1)"
      >
        <ArrowRight :size="16" :stroke-width="1.6" />
      </button>
    </div>
    <WorkspaceBreadcrumb
      :loading="filesPending"
      :perch="{
        id: `breadcrumb:${paneButterflyScope(pane.id, pane.activeId)}`,
        scope: paneButterflyScope(pane.id, pane.activeId),
        label: t('面包屑'),
        kind: 'component',
      }"
      v-if="isVisible('breadcrumb') && !hideBreadcrumb"
      :workspace-id="workspace?.id"
      :workspace-name="workspace?.name ?? 'Tano'"
      :workspace-icon="store.workspaceSettings.icon"
      :workspace-mode="workspace?.remote?.kind === 'ssh' ? 'ssh' : store.isDemo ? 'demo' : store.isWeb ? 'web' : 'local'"
      :hide-workspace="workspace?.id === 'tano-personal-space'"
      :entries="workspace?.files ?? []"
      :folder-home-file-name="store.workspaceSettings.folderHomeFileName"
      :document-icons="treeDocumentIcons"
      :load-document-icon="loadTreeDocumentIcon"
      :path="tab?.path"
      :directory="!!tab?.directory"
      :demo-label="store.isDemo ? workspaceStatusLabel : undefined"
      :read-only="workspace?.readOnly"
      :pages="topbar?.breadcrumbPages?.()"
      @navigate="store.navigateMarketplaceBreadcrumb($event)"
      @open="(file) => { store.focusPane(pane.id); openEntry(file); }"
      @open-directory="(path) => { store.focusPane(pane.id); void openBreadcrumbDirectory(path); }"
      @context-menu="(target, event) => { store.focusPane(pane.id); closeButtonVisibilityMenus(); openBreadcrumbContextMenu(target, event); }"
    >
      <template #status>
        <component
          :is="viewStatusComponent"
          v-if="viewStatusComponent && tab?.pluginView && isVisible('document-status')"
          :document-key="`${workspace?.id}:${tab.pluginView.pluginId}:${tab.pluginView.id}:${contributions.service('plugins')?.getViewHeaderTitle(store.pluginRuntime, tab.pluginView)}`"
          :items="contributions.service('plugins')?.getPreviewStatus(store.pluginRuntime, tab.pluginView) ?? []"
        />
        <component
          :is="viewStatusComponent"
          v-if="viewStatusComponent && active && isVisible('document-status')"
          :document-key="`${workspace?.id}:${active.id}`"
          :items="paneDocumentStatus(active)"
        >
          <component
            :is="extensions.regions['document-status-details']"
            v-if="pane.id === store.activePaneId && extensions.regions['document-status-details']"
            :actions="extensionActions"
          />
        </component>
        <component
          :is="viewStatusComponent"
          v-else-if="viewStatusComponent && tab?.attachment && isVisible('document-status')"
          :document-key="`${workspace?.id}:${tab.attachment.id}`"
          :items="attachmentStatus(pane.id, tab.attachment)"
        >
          <button
            v-if="currentAttachmentStatus(pane.id, tab.attachment)?.retry"
            :disabled="currentAttachmentStatus(pane.id, tab.attachment)?.retryDisabled"
            @click="currentAttachmentStatus(pane.id, tab.attachment)?.retry?.()"
          >
            {{ t('重试') }}
          </button>
        </component>
      </template>
      <template v-if="tab?.pluginDetail">
        <span class="breadcrumb-current">{{ tab.pluginDetail.name }}</span>
      </template>
      <template v-if="tab?.pluginView">
        <span
          class="breadcrumb-current"
          :title="contributions.service('plugins')?.getViewHeaderTitle(store.pluginRuntime, tab.pluginView)"
          >{{ contributions.service('plugins')?.getViewHeaderTitle(store.pluginRuntime, tab.pluginView) || tab.pluginView.label }}</span
        >
      </template>
      <template v-if="activeTabView?.tab && !tab?.pluginDetail && !tab?.pluginView">
        <span class="breadcrumb-current">{{ activeTabView.tab.label }}</span>
      </template>
    </WorkspaceBreadcrumb>
    <component
      :is="viewStatusComponent"
      v-if="viewStatusComponent && (active || tab?.attachment) && !isVisible('breadcrumb') && isVisible('document-status')"
      :document-key="`${workspace?.id}:${active?.id ?? tab?.attachment?.id}`"
      :items="active ? paneDocumentStatus(active) : attachmentStatus(pane.id, tab?.attachment)"
    >
      <component
        v-if="active && pane.id === store.activePaneId && extensions.regions['document-status-details']"
        :is="extensions.regions['document-status-details']"
        :actions="extensionActions"
      />
      <button
        v-if="!active && currentAttachmentStatus(pane.id, tab?.attachment)?.retry"
        :disabled="currentAttachmentStatus(pane.id, tab?.attachment)?.retryDisabled"
        @click="currentAttachmentStatus(pane.id, tab?.attachment)?.retry?.()"
      >
        {{ t('重试') }}
      </button>
    </component>
    <component
      v-for="item in placement.leading"
      :key="item.id"
      :is="item.component"
      :pane="pane"
      section="leading"
      :is-visible="isVisible"
    />
    <div v-if="viewHasTopbar" class="topbar-right" :data-surface-role="topbar?.surfaceRole">
      <component
        :is="contributions.get('regions', 'plugin-view-header')?.component"
        v-if="tab?.pluginView && workspace && contributions.get('regions', 'plugin-view-header')"
        :view="tab.pluginView"
        :workspace-id="workspace.id"
        :runtime="store.pluginRuntime.find((item: { id: string }) => item.id === tab?.pluginView?.pluginId)"
        :execute="store.interactWithPlugin"
      />
      <button
        v-if="active && active.format !== 'code' && touchLayout && showOutline && contributions.get('regions', 'document-inspector')"
        type="button"
        class="icon-button"
        :aria-label="t('文档大纲')"
        :aria-expanded="touchOutlineOpen"
        @click="touchOutlineOpen = !touchOutlineOpen"
      >
        <List :size="18" />
      </button>
      <button
        v-if="tab?.attachment && attachments && isVisible('attachment-export')"
        type="button"
        class="topbar-attachment-action"
        :aria-label="t('导出附件')"
        :data-tooltip="t('导出附件副本')"
        @click="attachments.exportAttachment(workspace!.id, tab!.attachment.path).catch(store.report)"
      >
        <ArrowDownToLine :size="16" /><span>{{ t('导出') }}</span>
      </button>
      <div :id="`attachment-controls-${pane.id}`" class="attachment-controls-host" v-show="!!tab?.attachment" />
      <component
        :is="extensions.regions['editing-status']"
        v-if="
          isVisible('editing-status') &&
          pane.id === store.activePaneId &&
          extensions.regions['editing-status']
        "
        :actions="extensionActions"
      />
      <span
        v-if="
          workspaceStatusLabel &&
          (!store.isDemo ||
            !isVisible('breadcrumb') ||
            hideBreadcrumb)
        "
        :class="store.isDemo ? 'demo-badge' : 'local-badge'"
        :title="store.isDemo ? t('浏览器演示 · 数据仅保存在本浏览器') : undefined"
      >
        <LockKeyhole v-if="workspace?.readOnly" :size="14" />
        {{ workspaceStatusLabel }}
      </span>
      <component
        v-for="item in placement.trailing"
        :key="item.id"
        :is="item.component"
        :pane="pane"
        :active="active"
        section="trailing"
        :is-visible="isVisible"
      />
      <template v-if="active">
        <component
          :is="contributions.get('regions', 'editor-tools')?.component"
          v-if="contributions.get('regions', 'editor-tools')"
          :pane="pane"
          :active="active"
          :is-visible="isVisible"
        />
        <component
          v-for="action in placement.last"
          :key="action.id"
          :is="action.component"
          :pane-id="pane.id"
          :pane-active-id="pane.activeId"
          :active="active"
          :is-auxiliary-window="isAuxiliaryWindow"
        />
      </template>
    </div>
  </ButtonVisibilityGroup>
</template>
