<script setup lang="ts">
import { computed, ref, toRefs } from 'vue';
import { PanelLeftOpen } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { mobile } from '@tano.page/workbench/platform/platform';
import AppMenu from '@tano.page/workbench/shell/components/AppMenu.vue';
import AppTooltip from '@tano.page/workbench/shell/components/AppTooltip.vue';
import WorkbenchContextMenus from '@tano.page/workbench/shell/components/WorkbenchContextMenus.vue';
import WorkbenchModals from '@tano.page/workbench/shell/components/WorkbenchModals.vue';
import WorkbenchPanes from '@tano.page/workbench/shell/components/WorkbenchPanes.vue';
import WorkbenchSidebar from '@tano.page/workbench/shell/components/sidebar/WorkbenchSidebar.vue';
import WorkspacePanes from '@tano.page/workbench/shell/components/WorkspacePanes.vue';
import { runWorkbenchCommandOrPlugin } from '@tano.page/workbench/shell/navigation/use-workbench-commands';
import { useWorkbench, type WorkbenchProps } from './shell/use-workbench';
import ContributedPaneViews from '@tano.page/workbench/shell/contributions/ContributedPaneViews.vue';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';
import { provideWorkbenchContexts } from '@tano.page/workbench/shell/workbench-context';
import DesktopTabs from '@tano.page/workbench/tabs/components/DesktopTabs.vue';
import AuxiliaryWindows from '@tano.page/workbench/windows/AuxiliaryWindows.vue';
import WindowScope from '@tano.page/workbench/windows/WindowScope.vue';

const props = defineProps<WorkbenchProps>();
const emit = defineEmits<{ ready: [] }>();
const { prefs, shell, documents, treeMenus, modals } = provideWorkbenchContexts(
  useWorkbench(props, emit),
);
const contributions = useWorkbenchContributions();
const homeView = computed(() => contributions.entries('tabViews').find(view => view.home && view.id === shell.homeContent));

const {
  native,
  activeWindow,
  workspace,
  compactPanes,
  isAuxiliaryWindow,
  sidebar,
  toggleSidebar,
  sessionPending,
  store,
  createNewDocument,
  detachTab,
  butterfly,
  switchingWorkspace,
  mainColumn,
  viewActions,
  startupPending,
  filesPending,
  openReference,
  assistantTab,
  homeContent,
  inlineAssistant,
  inlineAssistantPrompt,
  inlineAssistantState,
  inlineRunner,
  inlineAssistantError,
  inlineAssistantMessage,
  submitInlineAssistant,
  continueInlineConversation,
  undoInlineAssistant,
  closeInlineAssistant,
  workbenchCommands,
} = toRefs(shell);

const {
  shortcuts,
  shortcutHint,
  tabsEnabled,
  resizingSidebar,
  moveSidebarResize,
  finishSidebarResize,
} = toRefs(prefs);

const { referenceGraphTarget, referenceGraphOpened, referenceGraphAnchor } = toRefs(documents);
const { tabFileDrag, fileDragEnd, fileMetadataTarget } = toRefs(treeMenus);
const { commandPaletteOpened } = toRefs(modals);

const appMenuOpen = ref(false);
const brandButton = ref<HTMLElement | null>(null);
</script>

<template>
  <AuxiliaryWindows v-if="native && !mobile" />
  <AppTooltip />
  <Teleport v-if="native && !mobile && workspace && compactPanes" to="#desktop-window-tab-slot">
    <button
      v-if="!isAuxiliaryWindow"
      :class="{ 'desktop-sidebar-toggle-hidden': sidebar }"
      class="desktop-sidebar-toggle icon-button"
      type="button"
      :aria-label="t('展开侧栏')"
      :data-tooltip="t('展开侧栏')"
      :data-tooltip-shortcut="shortcuts.toggleSidebar"
      :aria-hidden="sidebar"
      :tabindex="sidebar ? -1 : 0"
      :disabled="sidebar"
      @click="toggleSidebar"
    >
      <PanelLeftOpen :size="16" :stroke-width="1.6" />
    </button>
    <DesktopTabs
      :loading="sessionPending"
      detachable
      :file-drag="tabFileDrag"
      @files-dropped="fileDragEnd"
      @new-tab="store.createBlankTab()"
      @new-document="createNewDocument"
      @detach-tab="detachTab"
    />
  </Teleport>
  <div
    class="app-shell"
    @pointermove="moveSidebarResize"
    @pointerup="finishSidebarResize"
    @pointercancel="finishSidebarResize"
    @lostpointercapture="finishSidebarResize"
    :class="{
      'sidebar-hidden': isAuxiliaryWindow || !sidebar,
      'detached-window': isAuxiliaryWindow,
      'sidebar-resizing': resizingSidebar,
      'workspace-empty': !workspace,
    }"
  >
    <!-- Liquid glass draws its rim refraction and highlights here, under everything (liquid-glass.ts). -->
    <div class="liquid-backdrop" aria-hidden="true"></div>
    <Teleport :to="activeWindow.overlays">
      <WindowScope :key="activeWindow.id" :context="activeWindow">
        <component :is="contributions.get('regions', 'assistant-butterfly')?.component" :controller="butterfly" />
      </WindowScope>
    </Teleport>
    <Teleport :to="activeWindow.overlays">
      <WindowScope :key="activeWindow.id" :context="activeWindow">
        <AppMenu
          v-if="appMenuOpen && brandButton"
          :commands="workbenchCommands"
          :anchor="brandButton"
          :palette-hint="shortcutHint('commandPalette')"
          :open-palette="() => { commandPaletteOpened = true; }"
          :close-window="activeWindow.native ? () => activeWindow.native!.close() : undefined"
          @close="appMenuOpen = false"
        />
      </WindowScope>
    </Teleport>
    <Teleport :to="activeWindow.overlays">
      <component
        :is="contributions.get('regions', 'file-metadata-panel')?.component"
        v-if="contributions.get('regions', 'file-metadata-panel') && fileMetadataTarget && !switchingWorkspace"
        v-bind="fileMetadataTarget"
        @close="fileMetadataTarget = null"
      />
    </Teleport>
    <Transition name="sidebar-dismiss">
      <button
        v-if="sidebar && !isAuxiliaryWindow && compactPanes"
        class="sidebar-dismiss"
        :aria-label="t('收起侧栏')"
        @click="toggleSidebar"
      />
    </Transition>

    <WorkbenchSidebar
      :app-menu-open="appMenuOpen"
      @toggle-app-menu="appMenuOpen = !appMenuOpen"
      @brand-button="brandButton = $event"
    />

    <!-- Without workbench panes (home, extension views, empty) the whole column is the page card. -->
    <div
      ref="mainColumn"
      class="main-column"
      :class="{ 'workspace-card': !(workspace || startupPending || filesPending) }"
      :inert="(compactPanes && sidebar) || undefined"
    >
      <button
        v-if="!workspace && !sidebar && !isAuxiliaryWindow"
        class="icon-button"
        :aria-label="t('展开侧栏')"
        @click="sidebar = true"
      >
        <PanelLeftOpen :size="18" />
      </button>
      <Teleport :to="activeWindow.overlays">
        <WindowScope :key="activeWindow.id" :context="activeWindow">
          <component
            :is="contributions.get('regions', 'reference-graph')?.component"
            v-if="referenceGraphTarget && !switchingWorkspace && contributions.get('regions', 'reference-graph')"
            v-model:opened="referenceGraphOpened"
            variant="panel"
            :identity="{ type: 'document', id: referenceGraphTarget.id }"
            :label="referenceGraphTarget.path.replace(/\.(md|markdown)$/i, '')"
            :anchor="referenceGraphAnchor"
            @open="openReference"
          />
        </WindowScope>
      </Teleport>
      <div
        v-if="
          compactPanes &&
          tabsEnabled &&
          (workspace || startupPending || filesPending || store.tabs.length)
        "
        class="workspace-tabbar"
      >
        <DesktopTabs
          :loading="sessionPending"
          :file-drag="tabFileDrag"
          :assistant-tab="assistantTab"
          @files-dropped="fileDragEnd"
          @new-tab="store.createBlankTab()"
          @new-document="createNewDocument"
        />
      </div>

      <WorkbenchPanes v-if="workspace || startupPending || filesPending" />
      <WorkspacePanes
        v-else-if="store.tabs.length && !startupPending"
        :compact="compactPanes"
        :tabs-enabled="tabsEnabled"
        :class="{ 'workspace-native-tabs': tabsEnabled && !compactPanes }"
      >
        <template #tabs="{ pane, rect }">
          <div class="workspace-tabbar" :data-tab-pane-id="pane.id">
            <DesktopTabs
              :pane-id="pane.id"
              :show-navigation="rect.top === 0 && rect.left === 0"
              :detachable="false"
            />
          </div>
        </template>
        <template #default="{ pane }">
          <ContributedPaneViews :pane="pane" :is-auxiliary-window="false" />
        </template>
      </WorkspacePanes>
      <template v-else-if="homeContent && !startupPending">
        <component
          v-if="homeView"
          :is="homeView.component"
          v-bind="homeView.extension ? { actions: viewActions[homeView.id] } : {}"
        />
      </template>
      <div v-else class="editor-empty"><div class="editor-empty-mark" aria-hidden="true" /></div>
      <component
        :is="contributions.get('regions', 'plugin-status-bar')?.component"
        v-if="workspace && !isAuxiliaryWindow && contributions.get('regions', 'plugin-status-bar')"
        :items="store.pluginStatusBarItems"
        :workspace-id="workspace.id"
        :active-document-id="store.active?.id"
        :execute="store.interactWithPlugin"
        :safe-mode="store.overlaySnapshot?.safeMode"
        :pinned-commands="store.overlaySnapshot?.pinnedCommands"
        @exit-safe-mode="store.setSafeMode(false)"
        @run-pinned-command="runWorkbenchCommandOrPlugin($event, workbenchCommands, store)"
      />
      <Teleport :to="activeWindow.overlays">
        <WindowScope :key="activeWindow.id" :context="activeWindow">
          <component
            :is="contributions.get('regions', 'assistant-inline')?.component"
            v-if="inlineAssistant && !switchingWorkspace && contributions.get('regions', 'assistant-inline')"
            :anchor="inlineAssistant.anchor"
            v-model:value="inlineAssistantPrompt"
            :state="inlineAssistantState"
            :progress="inlineRunner.applying ? t('正在处理修改') : inlineRunner.progress"
            :error="inlineAssistantError"
            :message="inlineAssistantMessage"
            :placeholder="inlineAssistant.blankBlock ? t('描述你想生成的内容…') : undefined"
            :can-transcribe-api="inlineRunner.canTranscribeApi"
            :transcribe-audio="inlineRunner.transcribeAudio"
            :voice-shortcut="shortcuts.voiceInput"
            @submit="submitInlineAssistant"
            @stop="inlineRunner.stop()"
            @conversation="continueInlineConversation"
            @undo="undoInlineAssistant"
            @close="closeInlineAssistant"
          />
        </WindowScope>
      </Teleport>
    </div>

    <WorkbenchContextMenus />
    <WorkbenchModals />
  </div>
</template>
