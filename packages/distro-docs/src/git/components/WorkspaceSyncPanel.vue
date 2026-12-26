<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed, ref } from 'vue';
import { GitBranch, RefreshCw, X } from 'lucide-vue-next';
import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { t, uiLocale } from '@tano.page/workbench/i18n';
import { useWorkspaceSyncArbitrator } from '@tano.page/workbench/shell-workbench';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { PERSONAL_SPACE_ID, getActiveUnifiedSpace } from '@tano.page/workspace/workspace/mounts';
import { useGitStore } from '../store';
import GitInspectionPanel from './GitInspectionPanel.vue';

const props = defineProps<{ workspaceId: string }>();
const emit = defineEmits<{ close: [] }>();

const store = useWorkspaceStore();
const git = useGitStore();
const arbitrator = useWorkspaceSyncArbitrator();
const remote = ref('');

const isUnifiedSpace = computed(() => store.workspace?.id === PERSONAL_SPACE_ID);
const localMounts = computed(() => {
  void store.workspace?.files;
  if (!isUnifiedSpace.value) return [];
  return (getActiveUnifiedSpace()?.listMounts() ?? []).filter((m) => m.mode === 'local');
});
const effectiveWorkspaceId = computed(() => git.activeWorkspaceId || props.workspaceId);

const syncAvailable = computed(() => git.canSync);
const backendLabel = computed(() => {
  const backend = git.syncState.backend;
  if (backend === 'git') return 'Git';
  if (backend === 'cloud') return t('Tano 云端');
  return t('未启用');
});

async function handleEnable() {
  const value = remote.value.trim();
  if (!value) return;
  try {
    await arbitrator.enable(effectiveWorkspaceId.value, 'git', { remote: value });
  } catch {
    // Error is recorded in git.syncError.
  }
}

async function handleSyncNow() {
  try {
    await arbitrator.syncNow(effectiveWorkspaceId.value, 'git');
  } catch {
    // Error is recorded in git.syncError.
  }
}

async function handleDisable() {
  try {
    await arbitrator.disable(effectiveWorkspaceId.value, 'git');
  } catch {
    // Error is recorded in git.syncError.
  }
}
</script>

<template>
  <div
    v-surface-motion="'WorkspaceSyncPanel:0'"
    class="modal-backdrop"
    @mousedown.self="emit('close')"
    @keydown.esc.stop.prevent="emit('close')"
  >
    <section
      class="modal workspace-sync-panel"
      role="dialog"
      aria-modal="true"
      :aria-label="t('Git 与同步')"
      data-autp-id="git.panel"
    >
      <header class="git-panel-header">
        <h2>
          <GitBranch :size="19" />
          <span>{{ t('Git 与同步') }}</span>
        </h2>
        <button
          type="button"
          class="icon-button"
          data-autp-id="git.panel.close"
          :aria-label="t('关闭同步')"
          :data-tooltip="t('关闭同步')"
          @click="emit('close')"
        >
          <X :size="18" />
        </button>
      </header>

      <div v-if="isUnifiedSpace && localMounts.length > 1" class="git-mount-switcher">
        <label class="git-mount-label">
          <span>{{ t('目标目录') }}</span>
          <select
            :value="effectiveWorkspaceId"
            :aria-label="t('选择同步目录')"
            :disabled="git.syncBusy || git.inspectionBusy"
            @change="git.selectWorkspace(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="mount in localMounts" :key="mount.id" :value="mount.id">
              {{ mount.name }}（{{ mount.path }}）
            </option>
          </select>
        </label>
      </div>

      <nav class="git-panel-tabs" role="tablist" :aria-label="t('Git 功能')">
        <button
          type="button"
          role="tab"
          class="secondary-button"
          data-autp-id="git.tab.inspection"
          :aria-selected="git.activeTab === 'git'"
          @click="git.activeTab = 'git'"
        >
          {{ t('变更与历史') }}
        </button>
        <button
          v-if="syncAvailable"
          type="button"
          role="tab"
          class="secondary-button"
          data-autp-id="git.tab.sync"
          :aria-selected="git.activeTab === 'sync'"
          @click="git.activeTab = 'sync'; git.refreshSyncStatus(effectiveWorkspaceId)"
        >
          {{ t('同步设置') }}
        </button>
      </nav>

      <GitInspectionPanel v-if="git.activeTab === 'git' || !syncAvailable" :key="effectiveWorkspaceId" />

      <div v-else class="git-sync-section" data-autp-id="git.sync-settings">
        <p class="git-backend-line">
          <span>{{ t('当前后端：') }}</span>
          <strong>{{ backendLabel }}</strong>
        </p>

        <template v-if="git.syncState.backend !== 'cloud'">
          <p class="git-desc">
            {{ t('Git 同步源文件及 .tano 元数据，按仓库忽略规则提交已保存的修改。每 30 秒尝试同步；断网时保留本地提交。') }}
          </p>

          <template v-if="git.syncState.backend !== 'git'">
            <label class="git-remote-field">
              <span>{{ t('Git 远端地址') }}</span>
              <input
                v-model="remote"
                type="text"
                data-autp-id="git.remote-input"
                :placeholder="t('https://…/workspace.git 或 git@…')"
                :disabled="git.syncBusy"
                @keydown.enter.prevent="handleEnable"
              />
            </label>
            <p class="git-desc">
              {{
                t('新目录会初始化 main 分支；已有仓库使用 origin 和当前分支。第二台设备请克隆同一仓库，再在 Tano 中打开。SSH 使用系统认证，操作不会弹出终端。')
              }}
            </p>
            <div class="git-primary-action">
              <button
                type="button"
                class="primary-button"
                data-autp-id="git.sync.enable"
                data-autp-risk="confirm"
                :disabled="git.syncBusy || !remote.trim()"
                @click="handleEnable"
              >
                {{ t('启用 Git 并同步') }}
              </button>
            </div>
          </template>

          <div v-else class="git-primary-action">
            <button
              type="button"
              class="primary-button"
              data-autp-id="git.sync.run"
              :disabled="git.syncBusy"
              @click="handleSyncNow"
            >
              <RefreshCw :size="15" :class="{ spinning: git.syncBusy }" />
              <span>{{ git.syncBusy ? t('正在同步…') : t('立即同步') }}</span>
            </button>
          </div>
        </template>

        <p v-if="git.syncState.lastSynced" class="git-desc">
          {{ t('最近完成：') }}{{ new Date(git.syncState.lastSynced).toLocaleString(uiLocale) }}
        </p>
        <p v-if="git.syncState.message" class="git-status-msg" role="status">
          {{ git.syncState.message }}
        </p>
        <p v-if="git.syncError" class="git-error" role="alert">{{ git.syncError }}</p>

        <div v-if="git.syncState.conflicts.length" class="git-conflicts" data-autp-id="git.conflicts">
          <ul>
            <li v-for="path in git.syncState.conflicts" :key="path">{{ path }}</li>
          </ul>
          <p class="git-desc">
            {{ t('本地文件未被冲突标记覆盖。请在外部 Git 中合并 origin 对应分支、解决冲突并提交，然后重试。') }}
          </p>
        </div>

        <footer class="git-panel-footer">
          <button
            v-if="git.syncState.backend === 'git'"
            type="button"
            class="secondary-button"
            data-autp-id="git.sync.disable"
            data-autp-risk="confirm"
            :disabled="git.syncBusy"
            @click="handleDisable"
          >
            {{ t('停用同步') }}
          </button>
          <button
            type="button"
            class="secondary-button"
            data-autp-id="git.sync.refresh"
            :disabled="git.syncBusy"
            @click="git.refreshSyncStatus(effectiveWorkspaceId)"
          >
            {{ t('刷新状态') }}
          </button>
        </footer>
      </div>
    </section>
  </div>
</template>

<style scoped>
.workspace-sync-panel {
  width: min(860px, calc(100vw - 32px));
  max-height: 85vh;
  overflow: auto;
  padding: 24px;
}
.git-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.git-panel-header h2 {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
.git-mount-switcher {
  margin: 14px 0 4px;
}
.git-mount-label {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--muted);
}
.git-mount-label select {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--line, var(--border));
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
}
.git-panel-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 18px 0 20px;
}
.git-panel-tabs [aria-selected='true'] {
  background: var(--hover);
  color: var(--text);
  font-weight: 600;
}
.git-sync-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.git-backend-line {
  margin: 0;
  font-size: 14px;
}
.git-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--muted);
}
.git-remote-field {
  display: grid;
  gap: 6px;
  font-size: 13px;
}
.git-remote-field input {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--line, var(--border));
  background: var(--surface);
  color: var(--text);
}
.git-primary-action {
  margin-top: 4px;
}
.git-primary-action button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.git-status-msg {
  margin: 0;
  font-size: 13px;
}
.git-error {
  margin: 0;
  font-size: 13px;
  color: var(--danger, #c33);
}
.git-conflicts ul {
  margin: 0 0 8px;
  padding-left: 18px;
  font-size: 13px;
}
.git-conflicts li {
  overflow-wrap: anywhere;
}
.git-panel-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 8px;
}
</style>
