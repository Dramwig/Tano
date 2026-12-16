<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed, onMounted, ref, type Ref } from 'vue';
import { FileCode2, Monitor, MoreHorizontal, Pencil, Plus, PlugZap, Server, Trash2 } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { useSshStore } from '../store';
import type { RemoteTrashMode, SshHostProfile, SshSettings } from '../types';
import SshConfigImportModal from './SshConfigImportModal.vue';
import SshHostFormModal from './SshHostFormModal.vue';

const ssh = useSshStore();
const error = ref('');
const importOpen = ref(false);
const hostFormOpen = ref(false);
const editingHost = ref<SshHostProfile | null>(null);

function reportError(reason: unknown) {
  error.value = reason instanceof Error ? reason.message : String(reason);
}

function openManualAdd() {
  importOpen.value = false;
  editingHost.value = null;
  hostFormOpen.value = true;
}

function openEditHost(host: SshHostProfile) {
  if (host.source === 'ssh-config') return;
  editingHost.value = host;
  hostFormOpen.value = true;
}

function openConfigImport() {
  importOpen.value = true;
}

async function removeServer(host: SshHostProfile) {
  error.value = '';
  try {
    if (host.source === 'ssh-config') ssh.removeConfigHost(host.id);
    else await ssh.removeHost(host.id);
  } catch (reason) {
    reportError(reason);
  }
}

function hostAddress(host: SshHostProfile) {
  return `${host.username}@${host.host}${host.port === 22 ? '' : `:${host.port}`}`;
}

// ── Connection preferences (saved on change, like other settings pages) ──
const trashMode = ref<RemoteTrashMode>('remote-trash');
const pollIntervalSecs = ref(3);
const keepaliveSecs = ref(15);
const connectTimeoutSecs = ref(15);

interface NumberPref {
  key: 'pollIntervalSecs' | 'keepaliveSecs' | 'connectTimeoutSecs';
  model: Ref<number>;
  min: number;
  max: number;
  fallback: number;
  title: string;
  hint: string;
}

const numberPrefs = computed<NumberPref[]>(() => [
  {
    key: 'pollIntervalSecs',
    model: pollIntervalSecs,
    min: 1,
    max: 60,
    fallback: 3,
    title: t('文件变更轮询间隔'),
    hint: t('服务器不支持 inotify 时，按此间隔检查远端文件变化。'),
  },
  {
    key: 'keepaliveSecs',
    model: keepaliveSecs,
    min: 5,
    max: 300,
    fallback: 15,
    title: t('心跳保活'),
    hint: t('定期发送心跳，防止空闲连接被网络设备断开。'),
  },
  {
    key: 'connectTimeoutSecs',
    model: connectTimeoutSecs,
    min: 5,
    max: 120,
    fallback: 15,
    title: t('连接超时'),
    hint: t('超过此时间仍未建立连接时放弃并报错。'),
  },
]);

function syncPreferenceRefs() {
  trashMode.value = ssh.settings.trashMode;
  pollIntervalSecs.value = ssh.settings.pollIntervalSecs;
  keepaliveSecs.value = ssh.settings.keepaliveSecs;
  connectTimeoutSecs.value = ssh.settings.connectTimeoutSecs;
}

async function reloadAll() {
  error.value = '';
  try {
    await Promise.all([ssh.loadHosts(), ssh.loadSettings()]);
    syncPreferenceRefs();
  } catch (reason) {
    reportError(reason);
  }
}

function clamp(value: number, min: number, max: number, fallback: number) {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

async function savePreferences() {
  error.value = '';
  for (const pref of numberPrefs.value) {
    pref.model.value = clamp(Number(pref.model.value), pref.min, pref.max, pref.fallback);
  }
  const next: SshSettings = {
    trashMode: trashMode.value,
    pollIntervalSecs: pollIntervalSecs.value,
    keepaliveSecs: keepaliveSecs.value,
    connectTimeoutSecs: connectTimeoutSecs.value,
  };
  const current = ssh.settings;
  if ((Object.keys(next) as (keyof SshSettings)[]).every((key) => next[key] === current[key])) return;
  try {
    await ssh.saveSettings(next);
  } catch (reason) {
    reportError(reason);
    syncPreferenceRefs();
  }
}

onMounted(() => {
  void reloadAll();
});
</script>

<template>
  <div class="ssh-settings-page">
    <p v-if="error" class="form-error" role="alert">{{ error }}</p>

    <section class="settings-section" :aria-label="t('SSH 服务器')">
      <div class="settings-section-heading ssh-heading">
        <h3>{{ t('SSH 服务器') }}</h3>
        <div v-if="ssh.allHosts.length" class="ssh-heading-actions">
          <button
            type="button"
            class="settings-button ssh-action-btn"
            data-surface-role="control"
            aria-haspopup="dialog"
            @click="openConfigImport"
          >
            <FileCode2 :size="14" /> {{ t('从本地 .ssh 添加') }}
          </button>
          <button
            type="button"
            class="settings-button ssh-action-btn"
            data-surface-role="control"
            aria-haspopup="dialog"
            @click="openManualAdd"
          >
            <Plus :size="14" /> {{ t('新建') }}
          </button>
        </div>
      </div>

      <div v-if="ssh.allHosts.length" class="ssh-list-card">
        <div v-for="host in ssh.allHosts" :key="host.id" class="ssh-list-item">
          <span class="ssh-host-icon"><Monitor :size="15" /></span>
          <div class="ssh-item-text">
            <div class="ssh-host-title">
              <strong>{{ host.name }}</strong>
              <span
                v-if="host.source === 'ssh-config'"
                class="ssh-source-pill"
                :title="ssh.configPath ?? '~/.ssh/config'"
              >
                <FileCode2 :size="11" /> ssh config
              </span>
            </div>
            <code>{{ hostAddress(host) }}</code>
          </div>
          <div class="ssh-host-actions">
            <button
              v-if="host.source !== 'ssh-config'"
              type="button"
              class="icon-button ssh-item-action"
              :title="t('编辑')"
              :aria-label="t('编辑')"
              @click="openEditHost(host)"
            >
              <Pencil :size="14" />
            </button>
            <button
              type="button"
              class="icon-button ssh-item-action"
              :title="host.source === 'ssh-config' ? t('从列表移除') : t('删除服务器')"
              :aria-label="host.source === 'ssh-config' ? t('从列表移除') : t('删除服务器')"
              @click="removeServer(host)"
            >
              <Trash2 :size="14" />
            </button>
            <button
              type="button"
              class="settings-button ssh-action-btn"
              data-surface-role="control"
              @click="ssh.openConnectModal(host.id)"
            >
              <PlugZap :size="13" /> {{ t('连接') }}
            </button>
          </div>
        </div>
      </div>

      <div v-else class="ssh-empty-card">
        <div class="ssh-empty-art" aria-hidden="true">
          <Monitor :size="20" />
          <MoreHorizontal :size="16" />
          <Server :size="20" />
        </div>
        <p>{{ t('通过 SSH 连接到远程设备') }}</p>
        <div class="ssh-empty-actions">
          <button
            type="button"
            class="settings-button ssh-action-btn"
            data-surface-role="control"
            aria-haspopup="dialog"
            @click="openConfigImport"
          >
            <FileCode2 :size="14" /> {{ t('从本地 .ssh 添加') }}
          </button>
          <button
            type="button"
            class="primary-button ssh-empty-primary"
            aria-haspopup="dialog"
            @click="openManualAdd"
          >
            <Plus :size="14" /> {{ t('新建') }}
          </button>
        </div>
      </div>

      <SshConfigImportModal :open="importOpen" @close="importOpen = false" @manual="openManualAdd" />
      <SshHostFormModal :open="hostFormOpen" :host="editingHost" @close="hostFormOpen = false" />
    </section>

    <section class="settings-section" :aria-label="t('连接与文件行为')">
      <h3>{{ t('连接与文件行为') }}</h3>
      <div class="settings-card" data-surface-role="section">
        <div class="settings-row">
          <div>
            <strong>{{ t('删除远端文件') }}</strong>
            <p>{{ t('推荐移至服务器上的 ~/.tano/trash/，误删后仍可找回。') }}</p>
          </div>
          <select v-model="trashMode" class="ssh-wide-select" :aria-label="t('删除远端文件')" @change="savePreferences">
            <option value="remote-trash">{{ t('移至远端回收目录') }}</option>
            <option value="permanent-delete">{{ t('直接永久删除') }}</option>
          </select>
        </div>
        <div v-for="pref in numberPrefs" :key="pref.key" class="settings-row">
          <div>
            <strong>{{ pref.title }}</strong>
            <p>{{ pref.hint }}</p>
          </div>
          <label class="ssh-number-field tano-field">
            <input
              v-model.number="pref.model.value"
              type="number"
              :min="pref.min"
              :max="pref.max"
              :aria-label="pref.title"
              @change="savePreferences"
            />
            <span class="tano-field-affix">{{ t('秒') }}</span>
          </label>
        </div>
      </div>
    </section>

  </div>
</template>

<style scoped>
.ssh-settings-page {
  display: flex;
  flex-direction: column;
}
.ssh-heading {
  justify-content: space-between;
}
.ssh-heading-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.ssh-action-btn {
  height: 32px;
  min-height: 32px;
  padding: 0 10px;
  gap: 5px;
  font-weight: 500;
  line-height: 1;
}
.ssh-action-btn:hover:not(:disabled) {
  background: var(--hover);
}
.ssh-empty-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.ssh-empty-primary {
  height: 32px;
  min-height: 32px;
  padding: 0 12px;
  gap: 5px;
  font-size: 12px;
  line-height: 1;
}
.ssh-list-card {
  border: 1px solid var(--line);
  border-radius: 10px;
  overflow: hidden;
}
.ssh-list-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
}
.ssh-list-item:last-child {
  border-bottom: 0;
}
.ssh-list-item:hover {
  background: var(--hover);
}
.ssh-host-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--muted);
}
.ssh-item-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.ssh-host-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ssh-item-text strong {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-item-text code {
  font-size: 11.5px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssh-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  font-size: 10.5px;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid var(--line);
  color: var(--muted);
}
.ssh-host-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.ssh-item-action {
  flex: none;
  opacity: 0;
  transition: opacity 0.12s;
}
.ssh-list-item:hover .ssh-item-action,
.ssh-item-action:focus-visible {
  opacity: 0.75;
}
.ssh-item-action:hover {
  opacity: 1;
}
.ssh-empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 32px 16px;
  border: 1px dashed var(--line);
  border-radius: 10px;
  text-align: center;
}
.ssh-empty-card p {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
.ssh-empty-art {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
}
.settings-row select.ssh-wide-select {
  width: 188px;
}
.ssh-number-field {
  flex: none;
  width: 108px;
}
</style>
