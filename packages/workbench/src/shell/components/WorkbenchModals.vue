<script setup lang="ts">
import { useWorkbenchContributions } from '../contributions/registry';
import { computed, inject, onBeforeUnmount, onMounted, ref, toRefs, watch } from 'vue';
import { splitNotice } from '../error-text';
import { AlertTriangle, ArrowRight, FileText, LoaderCircle, X } from 'lucide-vue-next';
import { vSurfaceMotion } from '@tano/editor/surface-motion';
import WindowScope from '../../windows/WindowScope.vue';
import {
  AgentPanel,
  DiffDialog,
  DocumentHistoryPanel,
  ImportPanel,
  MobileRecycle,
  SshAuthPromptModal,
  SshConnectModal,
} from '../workbench-async-components';
import { t } from '../../i18n/i18n';
import { mobile } from '../../platform/platform';
import { useSshStore } from '../../ssh/store';
import { usePlanSyncStore } from '../../stores/plan-sync';
import { workbenchModalsKey, workbenchShellKey } from '../workbench-context';
import CommandPalette from './CommandPalette.vue';
import NewTabPicker from '../../tabs/components/NewTabPicker.vue';
import PluginUiDialog from '../../plugins/components/PluginUiDialog.vue';
import WorkbenchSettings from '../../settings/components/WorkbenchSettings.vue';
import { vUiNode } from '../../ui-tree/vue';

const contributions = useWorkbenchContributions();
const shell = inject(workbenchShellKey);
const modals = inject(workbenchModalsKey);
if (!shell || !modals) throw new Error('Workbench context is required');
const ssh = useSshStore();
const planSync = usePlanSyncStore();

function onOpenSshConnectEvent(event: Event) {
  const detail = (event as CustomEvent<{ hostId?: string } | undefined>).detail;
  ssh.openConnectModal(detail?.hostId ?? null);
}

function consumePendingSshConnect() {
  if (!ssh.available || shell?.store.isWeb) return;
  let pending = false;
  try {
    pending = sessionStorage.getItem('tano.pendingSshConnect') === '1';
    if (pending) sessionStorage.removeItem('tano.pendingSshConnect');
  } catch {
    return;
  }
  if (pending) ssh.openConnectModal();
}

onMounted(() => {
  void ssh.initListeners();
  window.addEventListener('tano:open-ssh-connect', onOpenSshConnectEvent);
  consumePendingSshConnect();
});

onBeforeUnmount(() => {
  window.removeEventListener('tano:open-ssh-connect', onOpenSshConnectEvent);
});

const {
  activeWindow,
  modalWindow,
  auxiliaryWindows,
  workspace,
  store,
  attachments,
  extensions,
  extensionActions,
  active,
  activities,
  calendarScope,
  createNewDocument,
  createNewEntry,
  showPlanEvent,
  extensionViews,
  viewActions,
  workbenchCommands,
  updateLock,
} = toRefs(shell);
const {
  importPanel,
  importRecords,
  recyclePanel,
  agentPanel,
  selectedDiff,
  historyPanel,
  historyPage,
  objectDetail,
  planArchiveOpen,
  openObjectReference,
  planDetail,
  openPlanReference,
  selectionTodo,
  commandPaletteOpened,
  settingsPanel,
  fatal,
  modal,
  modalBusy,
  modalTitle,
  input,
  searchResults,
  openSearchResult,
  searchHighlightParts,
  searchResultLocation,
  searching,
  searchError,
  submitModal,
  modalDeleteEntries,
  modalTarget,
  modalError,
  setModalInputElement,
} = toRefs(modals);

// Session-recovery warnings are re-emitted on every journal write; dismissing
// hides this exact message until a different one (or none) arrives.
const dismissedSession = ref('');
watch(() => store.value.sessionError, (message) => { if (message !== dismissedSession.value) dismissedSession.value = ''; });
const notices = computed(() => {
  const list: { id: string; title: string; detail: string; dismiss: () => void }[] = [];
  if (fatal.value) list.push({ id: 'fatal', ...splitNotice(fatal.value, t('操作没有完成')), dismiss: () => { fatal.value = ''; } });
  const session = store.value.sessionError;
  if (session && session !== dismissedSession.value)
    list.push({ id: 'session', ...splitNotice(session, t('恢复记录未更新')), dismiss: () => { dismissedSession.value = session; } });
  return list;
});

const hasOpenModal = computed(() =>
  Boolean(
    settingsPanel.value ||
    commandPaletteOpened.value ||
    modal.value ||
    (importPanel.value && workspace.value) ||
    (mobile && recyclePanel.value && workspace.value) ||
    (agentPanel.value && workspace.value) ||
    selectedDiff.value ||
    (historyPanel.value && active.value && workspace.value) ||
    (objectDetail.value && workspace.value) ||
    planArchiveOpen.value ||
    planSync.dialogKind ||
    planDetail.value ||
    selectionTodo.value ||
    (ssh.available && (ssh.connectModalOpen || ssh.activeChallenge)) ||
    store.value.activePluginDialog,
  ),
);

// Keep open modals pinned to the window where they opened so focusing an
// auxiliary window never teleports the backdrop or triggers its outside-click close.
watch(
  [activeWindow, hasOpenModal, () => [...auxiliaryWindows.value.entries.keys()]],
  ([current, open]) => {
    const pinned = modalWindow.value;
    const pinnedClosed =
      pinned.id !== 'main' &&
      (pinned.window.closed || !pinned.overlays.isConnected);
    if ((!open || pinnedClosed) && !current.window.closed && current.overlays.isConnected) {
      modalWindow.value = current;
    }
  },
  { immediate: true, flush: 'sync' },
);
</script>

<template>
  <Teleport :to="modalWindow.overlays">
    <WindowScope :key="modalWindow.id" :context="modalWindow">
      <ImportPanel
        v-if="importPanel && workspace"
        :key="workspace.id"
        :attachments="attachments"
        :records="importRecords"
        @close="importPanel = false"
        @completed="importRecords.unshift($event)"
      />
      <component
        :is="extensions.regions['sync-dialog']"
        v-if="extensions.regions['sync-dialog']"
        :actions="extensionActions"
      />
      <MobileRecycle
        v-if="mobile && recyclePanel && workspace"
        :workspace-id="workspace.id"
        @close="recyclePanel = false"
      />
      <AgentPanel
        v-if="agentPanel && workspace"
        :workspace-id="workspace.id"
        @close="agentPanel = false"
      />
      <DiffDialog v-if="selectedDiff" v-bind="selectedDiff" @close="selectedDiff = undefined" />
      <component
        :is="extensions.regions['history-dialog']"
        v-if="extensions.regions['history-dialog']"
        :actions="extensionActions"
      />
      <DocumentHistoryPanel
        v-if="historyPanel && active && workspace"
        :key="active.id"
        :local-id="active.id"
        :path="active.path"
        :workspace-id="workspace.id"
        :activities="activities"
        :history-view="extensions.historyEnabled ? extensions.historyView : undefined"
        :initial-page="historyPage"
        @close="historyPanel = false"
        @diff="
          historyPanel = false;
          selectedDiff = $event;
        "
      />
      <component
        :is="contributions.get('regions', 'object-detail')?.component"
        v-if="objectDetail && workspace && contributions.get('regions', 'object-detail')"
        :key="`${workspace.id}:${objectDetail.record?.object.id ?? `new:${objectDetail.initialType ?? ''}`}`"
        :record="objectDetail.record"
        :initial-type="objectDetail.initialType"
        @close="objectDetail = undefined"
        @open-reference="openObjectReference"
        @saved="objectDetail = { record: $event }"
      />
      <component
        :is="contributions.get('regions', 'plan-archive')?.component"
        v-if="planArchiveOpen && contributions.get('regions', 'plan-archive')"
        :scope="calendarScope"
        @close="planArchiveOpen = false"
        @select-event="showPlanEvent"
      />
      <component
        :is="contributions.get('regions', 'plan-connections')?.component"
        v-if="planSync.dialogKind && contributions.get('regions', 'plan-connections')"
        :initial-kind="planSync.dialogKind"
        @close="planSync.closeDialog()"
      />
      <component
        :is="contributions.get('regions', 'plan-detail')?.component"
        v-if="planDetail && contributions.get('regions', 'plan-detail')"
        :key="`${planDetail.source?.scope}:${planDetail.source?.id}:${planDetail.object.id}`"
        :record="planDetail"
        @close="planDetail = undefined"
        @open-reference="openPlanReference"
        @open-record="planDetail = $event"
      />
      <component
        :is="contributions.get('regions', 'selection-todo')?.component"
        v-if="selectionTodo && contributions.get('regions', 'selection-todo')"
        :session="selectionTodo"
        @close="selectionTodo = undefined"
        @open-task="
          selectionTodo = undefined;
          showPlanEvent($event);
        "
      />
      <template v-for="view in extensionViews" :key="view.id">
        <component
          :is="view.overlay"
          v-if="view.overlay"
          :actions="viewActions[view.id]"
        />
      </template>
      <CommandPalette
        v-if="commandPaletteOpened"
        :commands="workbenchCommands"
        @close="commandPaletteOpened = false"
      />
      <SshConnectModal v-if="ssh.available && ssh.connectModalOpen" />
      <SshAuthPromptModal v-if="ssh.available && ssh.activeChallenge" />
      <WorkbenchSettings v-if="settingsPanel" />

      <NewTabPicker
        v-if="modal === 'newTab'"
        :data-tables="!!contributions.get('fileHandlers', 'data-tables')"
        @close="modal = ''"
        @new-document="createNewDocument"
        @new-table="createNewEntry('table')"
      />
      <div
        v-surface-motion="'App:8'"
        v-if="modal && modal !== 'newTab'"
        class="modal-backdrop" data-surface-role="backdrop"
        :class="{ 'search-backdrop': modal === 'search' }"
        @mousedown.self="!modalBusy && !updateLock && (modal = '')"
      >
        <section
          v-ui-node="{
            id: `modal:${modal}`,
            parent: 'modals',
            kind: 'modal',
            label: modalTitle || String(modal),
            ariaFallback: { maxControls: 25 },
            actions: [
              {
                name: 'close',
                description: t('关闭弹窗「{0}」', [modalTitle || String(modal)]),
                risk: 'reversible',
                run: () => {
                  const id = String(modal);
                  modal = '';
                  return { message: t('已关闭弹窗 {0}', [id]) };
                },
              },
            ],
          }"
          :class="modal === 'search' ? 'search-modal' : 'modal'"
          :data-surface-role="modal === 'search' ? undefined : 'dialog'"
          role="dialog"
          aria-modal="true"
          :aria-label="modalTitle"
        >
          <header v-if="modal !== 'search'">
            <h2>{{ modalTitle }}</h2>
            <button
              class="icon-button"
              :aria-label="t('关闭弹窗')"
              :disabled="modalBusy || updateLock"
              @click="modal = ''"
            >
              <X :size="19" />
            </button>
          </header>
          <template v-if="modal === 'search'"
            ><div class="search-input-wrap" data-surface-role="popover">
              <input
                :ref="setModalInputElement"
                v-model="input"
                type="text"
                role="searchbox"
                inputmode="search"
                :aria-label="t('搜索文档名称和正文')"
                :placeholder="t('搜索文件名、路径或正文…')"
                @keydown.enter="searchResults[0] && openSearchResult(searchResults[0])"
              /><button
                type="button"
                :aria-label="t('关闭搜索')"
                :data-tooltip="t('关闭搜索')"
                @click="modal = ''"
              >
                <X :size="18" />
              </button>
            </div>
            <div v-if="input.trim()" class="search-results" data-surface-role="popover">
              <button
                v-for="file in searchResults"
                :key="file.id"
                @click="openSearchResult(file)"
              >
                <span class="search-result-breadcrumb"
                  ><span class="search-result-location"
                    ><template
                      v-for="(part, index) in searchHighlightParts(searchResultLocation(file.path))"
                      :key="index"
                      ><mark v-if="part.matched">{{ part.text }}</mark
                      ><template v-else>{{ part.text }}</template></template
                    ></span
                  ><span aria-hidden="true">›</span
                  ><strong
                    ><template
                      v-for="(part, index) in searchHighlightParts(
                        file.name.replace(/\.(md|markdown)$/i, ''),
                      )"
                      :key="index"
                      ><mark v-if="part.matched">{{ part.text }}</mark
                      ><template v-else>{{ part.text }}</template></template
                    ></strong
                  ></span
                ><small
                  ><template v-for="(part, index) in searchHighlightParts(file.preview)" :key="index"
                    ><mark v-if="part.matched">{{ part.text }}</mark
                    ><template v-else>{{ part.text }}</template></template
                  ></small
                >
              </button>
              <p v-if="!searchResults.length" class="panel-empty" role="status">
                {{ searching ? t('正在查找…') : searchError || t('没有找到这篇文档，试试其他关键词。') }}
              </p>
            </div></template
          >
          <form v-else @submit.prevent="submitModal">
            <template v-if="modal === 'delete'"
              ><p class="modal-description">
                {{
                  store.isDemo
                    ? t('将删除浏览器中的演示文档，此操作无法在应用内撤销。')
                    : store.isWeb
                      ? t('将从在线工作区移除所选文件。服务端按配置保留版本历史。')
                      : mobile
                        ? t('文件将保留在手机回收站。可从工作空间菜单恢复副本。')
                        : t('文件将移入系统回收站，你可以在回收站中恢复。')
                }}
              </p>
              <div class="delete-file">
                <FileText :size="19" />
                <span v-if="modalDeleteEntries.length <= 1">{{
                  modalDeleteEntries[0]?.path ?? modalTarget?.path ?? active?.path
                }}</span>
                <span v-else class="delete-file-list">
                  <span v-for="file in modalDeleteEntries.slice(0, 6)" :key="file.id">{{
                    file.path
                  }}</span>
                  <span v-if="modalDeleteEntries.length > 6"
                    >{{ t('还有') }} {{ modalDeleteEntries.length - 6 }} {{ t('项…') }}</span
                  >
                </span>
              </div></template
            ><template v-else
              ><p class="modal-description">
                {{
                  modal === 'saveAs'
                    ? t('把当前编辑内容保存为独立的 Markdown 文件。')
                    : t('从一个名字开始，把想法留在这一页。')
                }}
              </p>
              <label for="file-name">{{ t('文档路径') }}</label
              ><input
                id="file-name"
                :ref="setModalInputElement"
                v-model="input"
                :placeholder="t('例如：我的新想法.md')"
                autocomplete="off"
                maxlength="220"
              />
              <p class="input-hint">
                {{
                  store.isWeb
                    ? t('可使用「项目/新想法.md」创建文档及所在目录。')
                    : t('相对于工作空间，可使用已有目录，例如「项目/新想法.md」。')
                }}
              </p></template
            >
            <p v-if="modalError" class="form-error" role="alert">{{ modalError }}</p>
            <div class="modal-actions">
              <button
                type="button"
                class="secondary-button"
                :disabled="modalBusy"
                @click="modal = ''"
              >
                {{ t('取消') }}
              </button>
              <button
                type="submit"
                class="primary-button"
                :class="{ destructive: modal === 'delete' }"
                :data-autp-risk="modal === 'delete' ? 'destructive' : undefined"
                :disabled="modalBusy || (modal === 'delete' && !modalDeleteEntries.length)"
              >
                <LoaderCircle v-if="modalBusy" class="spinning" :size="16" />{{
                  modalBusy
                    ? t('正在处理…')
                    : modal === 'delete'
                      ? t('确认移除')
                      : t('创建文档')
                }}<ArrowRight v-if="!modalBusy" :size="16" />
              </button>
            </div>
          </form>
        </section>
      </div>
      <PluginUiDialog
        :dialog="store.activePluginDialog"
        :toasts="store.pluginToasts"
        @resolve="store.resolvePluginDialog"
        @dismiss-toast="store.dismissPluginToast"
      />
    </WindowScope>
  </Teleport>
  <Teleport :to="activeWindow.overlays">
    <div v-if="store.fileMutationPending" class="file-mutation-status" role="status">
      {{ t('正在同步更改…') }}
    </div>
    <div v-if="notices.length" class="notice-stack">
      <div v-for="item in notices" :key="item.id" class="error-toast" role="alert">
        <span class="error-toast-icon"><AlertTriangle :size="14" /></span>
        <div class="error-toast-text">
          <strong>{{ item.title }}</strong>
          <span v-if="item.detail">{{ item.detail }}</span>
        </div>
        <button class="error-toast-close" type="button" :aria-label="t('关闭通知')" @click="item.dismiss()">
          <X :size="14" />
        </button>
      </div>
    </div>
  </Teleport>
</template>
