<script setup lang="ts">
import { computed, inject, toRefs } from 'vue';
import { PanelLeftOpen } from 'lucide-vue-next';
import { t } from '../../../i18n/i18n';
import { mobile } from '../../../platform/platform';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';
import ContributedFileView from '../../../shell/contributions/ContributedFileView.vue';
import ContributedPaneViews from '../../../shell/contributions/ContributedPaneViews.vue';
import { useWindowContext } from '../windows/context';
import { handleWindowDragDblClick, handleWindowDragMouseDown } from '../windows/window-drag';
import {
  workbenchDocumentsKey,
  workbenchModalsKey,
  workbenchPrefsKey,
  workbenchShellKey,
  workbenchTreeMenusKey,
} from '../../../shell/workbench-context';
import DesktopTabs from '../tabs/components/DesktopTabs.vue';
import LoadingSkeleton from './LoadingSkeleton.vue';
import PaneTopbar from './toolbar/PaneTopbar.vue';
import { resolveOverlayTabView } from '../navigation/overlay-mapping';
import WorkspacePanes from './WorkspacePanes.vue';
import type { DocumentTab, OpenDocument } from '../../../shell/contracts/workbench-session';

const windowContext = useWindowContext();
const isAuxiliaryWindow = windowContext.id !== 'main';
function dragPaneWindow(event: MouseEvent, isTopRow: boolean) {
  if (!native.value || mobile || !isTopRow) return;
  handleWindowDragMouseDown(event, windowContext.native);
}
function maximizePaneWindow(event: MouseEvent, isTopRow: boolean) {
  if (!native.value || mobile || !isTopRow) return;
  handleWindowDragDblClick(event, windowContext.native);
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
  setAssistantHost,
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
const documentSidebarViews = computed(() =>
  store.value.pluginViews.filter((view: { location?: string }) => view.location === 'documentSidebar'),
);
const activeDocumentSidebarView = computed(() =>
  documentSidebarViews.value.find((view: { key: string }) => view.key === store.value.activeDocumentPluginSidebar),
);

function activeOverlayTabView(activeTabId: string) {
  if (!workspace.value || !contributions.get('navigation', 'plugin-views')) return null;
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

const needsSidebarToggle = computed(
  () => !sidebar.value && !(native.value && !mobile && workspace.value),
);
const needsTopbarHistory = computed(() => native.value && !tabsEnabled.value);

function showPaneTopbar(paneId: string, tabId: string, tab?: DocumentTab, active?: OpenDocument) {
  if (unavailablePane(tabId, tab)) return false;
  const context = { tabId, tab, document: active ?? tab?.document, file: tab?.file };
  const view = contributions.resolveTabView(context);
  if (view) {
    if (!view.topbar || view.topbar.hidden) {
      return !isAuxiliaryWindow && needsSidebarToggle.value;
    }
    return !isAuxiliaryWindow || showAuxiliaryTopbar(tabId, tab);
  }
  const hasFileTopbar =
    Boolean(contributions.resolveFileHandler(context)) ||
    Boolean(
      store.value.restoringDocuments[tabId] ||
        store.value.openingDocuments[paneId]?.tabId === tabId,
    );
  if (hasFileTopbar) {
    return !isAuxiliaryWindow;
  }
  return !isAuxiliaryWindow && (needsSidebarToggle.value || needsTopbarHistory.value);
}

function showEmptyPaneFallback(activeId: string, tab?: DocumentTab, active?: OpenDocument) {
  if (!workspace.value && !startupPending.value) return false;
  const context = { tabId: activeId, tab, document: active ?? tab?.document, file: tab?.file };
  return !unavailablePane(activeId, tab)
    && !contributions.resolveTabView(context)
    && !contributions.resolveFileHandler(context);
}

function tabRefreshRevision(paneId: string, tabId: string) {
  return shell?.tabRefreshRevisions?.[`${paneId}:${tabId}`] ?? 0;
}

</script>

<template>
  <WorkspacePanes
    v-if="workspace || startupPending || filesPending"
    :loading="filesPending"
    :compact="compactPanes"
    :tabs-enabled="tabsEnabled"
    :class="{ 'workspace-native-tabs': tabsEnabled && !compactPanes }"
  >
    <template #tabs="{ pane, rect }">
      <div
        v-if="!compactPanes"
        class="workspace-tabbar"
        :data-tab-pane-id="pane.id"
        :data-window-drag="native && !mobile && rect.top === 0 ? '' : undefined"
        @mousedown="dragPaneWindow($event, rect.top === 0)"
        @dblclick="maximizePaneWindow($event, rect.top === 0)"
      >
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
        v-if="assistantEnabled"
        :compact-panes="compactPanes"
      />
    </template>
    <template #overlay>
      <component
        :is="contributions.get('regions', 'assistant-launcher')?.component"
        v-if="assistantEnabled && !isAuxiliaryWindow"
      />
    </template>
    <template #default="{ pane, rect, document: active, tab, preview }">
      <div
        v-if="assistantEnabled && !preview"
        :id="`assistant-fullscreen-${pane.id}`"
        :ref="(el) => setAssistantHost(pane.id, el)"
        v-show="assistant.isFullscreenTab(pane.activeId)"
        class="assistant-fullscreen-host workspace-card"
      />
      <div
        v-show="!assistantEnabled || preview || !assistant.isFullscreenTab(pane.activeId)"
        class="workspace-page-content"
        :class="{ 'workspace-card': tabsEnabled && !compactPanes }"
      >
        <PaneTopbar
          v-if="showPaneTopbar(pane.id, pane.activeId, tab, active)"
          :pane="pane"
          :active="active"
          :tab="tab"
          :is-auxiliary-window="isAuxiliaryWindow"
          :window-drag="native && !mobile && rect.top === 0"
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
              <component
                :is="contributions.get('regions', 'document-loading')?.component ?? LoadingSkeleton"
                variant="document"
                :unlimited="!limitPageWidth"
                :touch="touchLayout"
                :style="{
                  '--tano-prose-font-family': selectedVisualFontFamily,
                  '--tano-prose-font-size': `${visualFontSize}px`,
                }"
              />
            </template>
            <main
              v-if="showEmptyPaneFallback(pane.activeId, tab, active)"
              class="workspace-no-tabs"
              :class="{ 'workspace-no-tabs-loading': sessionPending }"
            >
              <component
                :is="contributions.get('regions', 'document-loading')?.component ?? LoadingSkeleton"
                v-if="sessionPending"
                variant="document"
                :unlimited="!limitPageWidth"
                :touch="touchLayout"
                :style="{
                  '--tano-prose-font-family': selectedVisualFontFamily,
                  '--tano-prose-font-size': `${visualFontSize}px`,
                }"
              />
              <div
                v-else-if="workspace && activeOverlayTabView(pane.activeId) && contributions.get('regions', 'plugin-surface')"
                class="plugin-overlay-tab-host"
              >
                <component
                  :is="contributions.get('regions', 'plugin-surface')?.component"
                  :key="`${workspace.id}:${activeOverlayTabView(pane.activeId)!.key}:${tabRefreshRevision(pane.id, pane.activeId)}`"
                  :view="activeOverlayTabView(pane.activeId)!"
                  :workspace-id="workspace.id"
                  :runtime="
                    store.pluginRuntime.find(
                      (runtime: { id: string }) => runtime.id === activeOverlayTabView(pane.activeId)!.pluginId,
                    )
                  "
                  :execute="store.interactWithPlugin"
                />
              </div>
              <component
                :is="contributions.get('regions', 'empty-editor')?.component"
                v-else-if="contributions.get('regions', 'empty-editor')"
                :key="tabRefreshRevision(pane.id, pane.activeId)"
                :tab-id="pane.activeId"
                :create-disabled="busy || !workspace || workspace.readOnly || updateLock"
                @create="createNewDocument"
                @open="showModal('newTab')"
                @search="(query?: string) => showModal('search', undefined, query)"
              />
            </main>
          </ContributedFileView>

          <component
            :is="contributions.get('regions', 'document-inspector')?.component"
            v-if="
              active &&
              contributions.get('regions', 'document-inspector') &&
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
