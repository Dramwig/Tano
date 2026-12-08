<script setup lang="ts">
import { computed, inject, toRefs } from 'vue';
import { PanelLeftOpen } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import { mobile } from '../../platform/platform';
import { useWorkbenchContributions } from '../contributions/registry';
import ContributedFileView from '../contributions/ContributedFileView.vue';
import ContributedPaneViews from '../contributions/ContributedPaneViews.vue';
import { isEmptyPaneFallback } from '../layout/pane-registry';
import { useWindowContext } from '../../windows/context';
import {
  workbenchDocumentsKey,
  workbenchModalsKey,
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '../workbench-context';
import DesktopTabs from '../../tabs/components/DesktopTabs.vue';
import DocumentInspector from '../../documents/components/DocumentInspector.vue';
import DocumentLoading from '../../documents/components/DocumentLoading.vue';
import EmptyEditor from '../../documents/components/EmptyEditor.vue';
import PaneTopbar from './toolbar/PaneTopbar.vue';
import PluginSurface from '../../plugins/components/views/PluginSurface.vue';
import { resolveOverlayTabView } from '../../plugins/runtime/overlay-mapping';
import WorkspacePanes from './WorkspacePanes.vue';
import type { DocumentTab } from '../../stores/workspace-types';

const windowContext = useWindowContext();
const isAuxiliaryWindow = windowContext.id !== 'main';
function dragPaneWindow(event: MouseEvent) {
  if (event.button === 0 && event.detail === 1) void windowContext.native?.startDragging();
}
function maximizePaneWindow() {
  void windowContext.native?.toggleMaximize();
}

const shell = inject(workbenchShellKey);
const prefs = inject(workbenchPrefsKey);
const documents = inject(workbenchDocumentsKey);
const treeMenus = inject(workbenchTreeMenusKey);
const modals = inject(workbenchModalsKey);
if (!shell || !prefs || !documents || !treeMenus || !modals) {
  throw new Error('Workbench context is required');
}
const contributions = useWorkbenchContributions();

const {
  native,
  workspace,
  startupPending,
  filesPending,
  compactPanes: mainCompactPanes,
  sidebar,
  toggleSidebar,
  sessionPending,
  store,
  createNewDocument,
  detachTab,
  assistant,
  assistantTab,
  extensionViews,
  setAssistantHost,
  mailEnabled,
  touchLayout,
  updateLock,
  busy,
} = toRefs(shell);
const {
  tabsEnabled,
  shortcuts,
  limitPageWidth,
  selectedVisualFontFamily,
  visualFontSize,
} = toRefs(prefs);
const {
  showOutline,
  touchOutlineOpen,
} = toRefs(documents);
const { tabFileDrag, fileDragEnd } = toRefs(treeMenus);
const { showModal } = toRefs(modals);

const compactPanes = computed(() => !isAuxiliaryWindow && mainCompactPanes.value);
const assistantEnabled = computed(() => !!contributions.get('regions', 'assistant-panel'));
const assistantFullscreen = computed(
  () => assistantEnabled.value && !isAuxiliaryWindow && assistant.value.opened && assistant.value.displayMode === 'fullscreen',
);
const extensionViewIds = computed(() => extensionViews.value.map((view) => view.id));
const documentSidebarViews = computed(() =>
  store.value.pluginViews.filter((view) => view.location === 'documentSidebar'),
);
const activeDocumentSidebarView = computed(() =>
  documentSidebarViews.value.find((view) => view.key === store.value.activeDocumentPluginSidebar),
);

function activeOverlayTabView(activeTabId: string) {
  if (!workspace.value || !contributions.get('sidebarItems', 'plugin-views')) return null;
  return resolveOverlayTabView(activeTabId, {
    safeMode: store.value.overlaySnapshot?.safeMode,
    homeTabView: store.value.pluginHomeTabView,
    newTabView: store.value.pluginNewTabView,
  });
}

function unavailablePane(tabId: string, tab?: DocumentTab) {
  const context = { tabId, tab, document: tab?.document, file: tab?.file };
  return (!contributions.resolveTabView(context) && contributions.unavailableTabOwner(context))
    || (!contributions.resolveFileHandler(context) && contributions.unavailableFileOwner(context));
}

function showAuxiliaryTopbar(tabId: string, tab?: DocumentTab) {
  const context = { tabId, tab };
  const view = contributions.resolveTabView(context);
  return view?.auxiliaryTopbar && (view.auxiliaryTopbarMatches?.(context) ?? true);
}

function showEmptyPaneFallback(activeId: string, tab?: DocumentTab) {
  if (unavailablePane(activeId, tab) || contributions.resolveTabView({ tabId: activeId, tab })) return false;
  return isEmptyPaneFallback({
    activeId,
    hasWorkspace: !!workspace.value,
    startupPending: startupPending.value,
    mailEnabled: mailEnabled.value,
    extensionViewIds: extensionViewIds.value,
    tab,
  });
}

</script>

<template>
  <WorkspacePanes
    v-if="workspace || startupPending || filesPending"
    :loading="filesPending"
    :compact="compactPanes"
    :tabs-enabled="tabsEnabled"
    :covered="assistantFullscreen"
    :class="{ 'workspace-native-tabs': tabsEnabled && !compactPanes }"
  >
    <template #tabs="{ pane, rect }">
      <div v-if="!compactPanes" class="workspace-tabbar" :data-tab-pane-id="pane.id">
        <button
          v-if="
            native &&
            !mobile &&
            !isAuxiliaryWindow &&
            !sidebar &&
            rect.top === 0 &&
            rect.left === 0
          "
          class="desktop-sidebar-toggle icon-button"
          type="button"
          :aria-label="t('展开侧栏')"
          :data-tooltip="t('展开侧栏')"
          :data-tooltip-shortcut="shortcuts.toggleSidebar"
          @click="toggleSidebar"
        >
          <PanelLeftOpen :size="16" :stroke-width="1.6" />
        </button>
        <DesktopTabs
          :loading="sessionPending"
          :pane-id="pane.id"
          :show-navigation="rect.top === 0 && rect.left === 0"
          :detachable="native && !mobile"
          :file-drag="tabFileDrag"
          :assistant-tab="assistantTab"
          @files-dropped="fileDragEnd"
          @new-tab="
            store.focusPane(pane.id);
            store.createBlankTab();
          "
          @new-document="
            store.focusPane(pane.id);
            createNewDocument();
          "
          @detach-tab="detachTab"
        />
        <div
          v-if="native && !mobile"
          v-show="rect.top === 0"
          class="workspace-window-drag"
          :title="t('拖动窗口')"
          @mousedown="dragPaneWindow"
          @dblclick="maximizePaneWindow"
        />
      </div>
    </template>
    <template #preview-tabbar-start="{ rect }">
      <button
        v-if="
          native &&
          !mobile &&
          !isAuxiliaryWindow &&
          !sidebar &&
          rect.top === 0 &&
          rect.left === 0
        "
        class="desktop-sidebar-toggle icon-button"
        type="button"
        tabindex="-1"
        aria-hidden="true"
      >
        <PanelLeftOpen :size="16" :stroke-width="1.6" />
      </button>
    </template>
    <template #sidebar>
      <component
        :is="contributions.get('regions', 'assistant-panel')?.component"
        v-if="assistantEnabled && !isAuxiliaryWindow"
        :compact-panes="compactPanes"
      />
    </template>
    <template #overlay>
      <div
        v-if="assistantEnabled && !isAuxiliaryWindow"
        id="assistant-fullscreen-host"
        :ref="setAssistantHost"
        v-show="assistantFullscreen"
        class="assistant-fullscreen-host workspace-card"
      />
      <component
        :is="contributions.get('regions', 'assistant-launcher')?.component"
        v-if="assistantEnabled && !isAuxiliaryWindow"
      />
    </template>
    <template #default="{ pane, document: active, tab }">
      <div
        class="workspace-page-content"
        :class="{ 'workspace-card': tabsEnabled && !compactPanes }"
      >
        <PaneTopbar
          v-if="!unavailablePane(pane.activeId, tab) && (!isAuxiliaryWindow || showAuxiliaryTopbar(pane.activeId, tab))"
          :pane="pane"
          :active="active"
          :tab="tab"
          :is-auxiliary-window="isAuxiliaryWindow"
        />
        <div class="workspace-page-body" :class="{ 'workspace-card': !(tabsEnabled && !compactPanes) }">
          <ContributedPaneViews
            :pane="pane"
            :tab="tab"
            :active="active"
            :is-auxiliary-window="isAuxiliaryWindow"
          />

          <ContributedFileView
            :pane="pane"
            :tab="tab"
            :active="active"
            :is-auxiliary-window="isAuxiliaryWindow"
            :loading="
              (!active && sessionPending) ||
              !!store.restoringDocuments[pane.activeId] ||
              store.openingDocuments[pane.id]?.tabId === pane.activeId
            "
          >
            <template #loading>
              <DocumentLoading
                :unlimited="!limitPageWidth"
                :touch="touchLayout"
                :style="{
                  '--tano-prose-font-family': selectedVisualFontFamily,
                  '--tano-prose-font-size': `${visualFontSize}px`,
                }"
              />
            </template>
            <main
              v-if="showEmptyPaneFallback(pane.activeId, tab)"
              class="workspace-no-tabs"
              :class="{ 'workspace-no-tabs-loading': sessionPending }"
            >
              <DocumentLoading
                v-if="sessionPending"
                :unlimited="!limitPageWidth"
                :touch="touchLayout"
                :style="{
                  '--tano-prose-font-family': selectedVisualFontFamily,
                  '--tano-prose-font-size': `${visualFontSize}px`,
                }"
              />
              <div
                v-else-if="workspace && activeOverlayTabView(pane.activeId)"
                class="plugin-overlay-tab-host"
              >
                <PluginSurface
                  :key="`${workspace.id}:${activeOverlayTabView(pane.activeId)!.key}`"
                  :view="activeOverlayTabView(pane.activeId)!"
                  :workspace-id="workspace.id"
                  :runtime="
                    store.pluginRuntime.find(
                      (runtime) => runtime.id === activeOverlayTabView(pane.activeId)!.pluginId,
                    )
                  "
                  :execute="store.interactWithPlugin"
                />
              </div>
              <EmptyEditor
                v-else
                :create-disabled="busy || !workspace || workspace.readOnly || updateLock"
                @create="createNewDocument"
                @open="showModal('newTab')"
                @search="showModal('search')"
              />
            </main>
          </ContributedFileView>

          <DocumentInspector
            v-if="
              active &&
              !unavailablePane(pane.activeId, tab) &&
              !(assistantEnabled && assistant.opened && assistant.displayMode === 'sidebar') &&
              !isAuxiliaryWindow &&
              pane.id === store.activePaneId &&
              (activeDocumentSidebarView ||
                (active.format !== 'code' && showOutline && (!touchLayout || touchOutlineOpen)))
            "
          />
        </div>
      </div>
    </template>
  </WorkspacePanes>
</template>
