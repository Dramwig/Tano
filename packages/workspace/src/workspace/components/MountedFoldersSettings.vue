<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getActivePinia } from 'pinia';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Folder,
  FolderOpen,
  GitBranch,
  RotateCcw,
  Server,
  X,
} from 'lucide-vue-next';
import { isRemoteWorkspacePath, type RecentWorkspace } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import { mobile } from '@tano.page/workbench/platform';
import { useWorkspaceSyncArbitrator } from '@tano.page/workbench/shell-workbench';
import { useWorkspaceStore } from '../../stores/workspace';
import {
  getActiveUnifiedSpace,
  loadMountedSpacePreferences,
  type MountedFolderState,
} from '../mounts';

const props = defineProps<{
  developerMode?: boolean;
  exporting?: boolean;
  exportError?: string;
}>();

const emit = defineEmits<{
  export: [mountId: string];
  close: [];
}>();

const store = useWorkspaceStore();
const syncArbitrator = useWorkspaceSyncArbitrator();
const ssh = computed(
  () =>
    (getActivePinia() as { _s?: Map<string, unknown> } | undefined)?._s?.get('ssh') as
      | { available?: boolean; openConnectModal?: () => void }
      | undefined,
);

const revision = ref(0);
const busyId = ref('');
const adding = ref(false);
const localError = ref('');
const copiedId = ref('');
const recentHistory = ref<RecentWorkspace[]>([]);

const mounts = computed<MountedFolderState[]>(() => {
  void revision.value;
  void store.workspace?.files;
  return getActiveUnifiedSpace()?.listMounts() ?? [];
});

const unmountedRecent = computed<RecentWorkspace[]>(() => {
  void revision.value;
  const activeIds = new Set(mounts.value.map((m) => m.id));
  const prefs = loadMountedSpacePreferences(
    typeof window !== 'undefined' ? window.localStorage : null,
  );
  const unmountedSet = new Set(prefs.unmounted);
  return recentHistory.value.filter(
    (item) =>
      !activeIds.has(item.id) &&
      unmountedSet.has(item.id) &&
      item.remote?.kind !== 'ssh' &&
      !isRemoteWorkspacePath(item.path),
  );
});

const canGitSync = computed(() =>
  Boolean(store.workspace && syncArbitrator.hasAvailableBackend(store.workspace.id)),
);

async function refreshRecent() {
  const unified = getActiveUnifiedSpace();
  if (!unified) return;
  try {
    recentHistory.value = await unified.recent();
  } catch {
    recentHistory.value = [];
  }
}

onMounted(() => {
  void refreshRecent();
});

async function addLocalFolder() {
  const unified = getActiveUnifiedSpace();
  if (!unified || adding.value) return;
  adding.value = true;
  localError.value = '';
  try {
    const mounted = await unified.mountFolder();
    if (mounted) {
      await store.refresh();
      revision.value += 1;
      await refreshRecent();
    }
  } catch (error) {
    localError.value = String(error instanceof Error ? error.message : error);
  } finally {
    adding.value = false;
  }
}

async function remountFolder(item: RecentWorkspace) {
  const unified = getActiveUnifiedSpace();
  if (!unified || busyId.value) return;
  busyId.value = item.id;
  localError.value = '';
  try {
    const mounted = await unified.mountFolder(item.path);
    if (mounted) {
      await store.refresh();
      revision.value += 1;
      await refreshRecent();
    }
  } catch (error) {
    localError.value = String(error instanceof Error ? error.message : error);
  } finally {
    busyId.value = '';
  }
}

async function unmountFolder(mount: MountedFolderState) {
  const unified = getActiveUnifiedSpace();
  if (!unified || busyId.value) return;
  busyId.value = mount.id;
  localError.value = '';
  try {
    await unified.unmountFolder(mount.id);
    await store.refresh();
    revision.value += 1;
    await refreshRecent();
  } catch (error) {
    localError.value = String(error instanceof Error ? error.message : error);
  } finally {
    busyId.value = '';
  }
}

async function revealFolder(mount: MountedFolderState) {
  const unified = getActiveUnifiedSpace();
  if (!unified) return;
  localError.value = '';
  try {
    await unified.revealMount(mount.id);
  } catch (error) {
    localError.value = String(error instanceof Error ? error.message : error);
  }
}

function openGitSync(mount: MountedFolderState) {
  emit('close');
  syncArbitrator.openPanel(mount.id);
}

function openSshConnect() {
  emit('close');
  ssh.value?.openConnectModal?.();
}

async function copyMountId(mountId: string) {
  try {
    await navigator.clipboard.writeText(mountId);
    copiedId.value = mountId;
    window.setTimeout(() => {
      if (copiedId.value === mountId) copiedId.value = '';
    }, 1500);
  } catch {
    localError.value = t('无法复制目录 ID');
  }
}
</script>

<template>
  <div class="mounted-folders-settings" data-settings-key="space.mountedFolders">
    <p v-if="localError || exportError" class="settings-notice" role="alert">
      {{ localError || exportError }}
    </p>

    <div v-if="mounts.length === 0" class="mounted-folders-empty">
      <p>{{ t('尚未添加任何本地文件夹。添加后，文件夹将直接显示在侧栏根目录中。') }}</p>
    </div>

    <div v-else class="mounted-folders-list">
      <div
        v-for="mount in mounts"
        :key="mount.id"
        class="settings-row mounted-folder-row"
        :data-mount-id="mount.id"
      >
        <div class="mounted-folder-info">
          <div class="mounted-folder-title">
            <Server v-if="mount.mode === 'ssh'" :size="15" class="mounted-folder-icon" />
            <Folder v-else :size="15" class="mounted-folder-icon" />
            <strong>{{ mount.name }}</strong>
            <span v-if="mount.mode === 'ssh'" class="settings-scope-badge">SSH</span>
            <span v-if="mount.workspace.readOnly" class="settings-scope-badge">{{ t('只读') }}</span>
          </div>
          <p class="mounted-folder-path" :title="mount.path">{{ mount.path }}</p>
          <div v-if="developerMode" class="mounted-folder-id">
            <code>{{ mount.id }}</code>
            <button
              type="button"
              class="mounted-folder-id-copy"
              :aria-label="copiedId === mount.id ? t('已复制目录 ID') : t('复制目录 ID')"
              @click="copyMountId(mount.id)"
            >
              <Check v-if="copiedId === mount.id" :size="12" />
              <Copy v-else :size="12" />
            </button>
          </div>
        </div>

        <div class="mounted-folder-actions">
          <button
            v-if="!mobile && mount.mode === 'local'"
            type="button"
            class="settings-button mounted-folder-icon-btn"
            data-surface-role="control"
            :aria-label="t('在资源管理器中显示')"
            :data-tooltip="t('在资源管理器中显示')"
            :disabled="busyId === mount.id"
            @click="revealFolder(mount)"
          >
            <ExternalLink :size="14" />
          </button>
          <button
            type="button"
            class="settings-button mounted-folder-icon-btn"
            data-surface-role="control"
            :aria-label="t('导出文件夹为 ZIP')"
            :data-tooltip="t('导出文件夹为 ZIP')"
            :disabled="exporting || busyId === mount.id"
            @click="emit('export', mount.id)"
          >
            <Download :size="14" />
          </button>
          <button
            v-if="canGitSync && mount.mode === 'local'"
            type="button"
            class="settings-button mounted-folder-icon-btn"
            data-surface-role="control"
            :aria-label="t('Git 与同步')"
            :data-tooltip="t('Git 与同步')"
            :disabled="busyId === mount.id"
            @click="openGitSync(mount)"
          >
            <GitBranch :size="14" />
          </button>
          <button
            type="button"
            class="settings-button mounted-folder-icon-btn mounted-folder-remove-btn"
            data-surface-role="control"
            :aria-label="t('从空间移除（不删文件）')"
            :data-tooltip="t('从空间移除（不删文件）')"
            :disabled="busyId === mount.id || exporting"
            @click="unmountFolder(mount)"
          >
            <X :size="14" />
          </button>
        </div>
      </div>
    </div>

    <div class="mounted-folders-footer">
      <button
        v-if="!mobile"
        type="button"
        class="settings-button"
        data-surface-role="control"
        :disabled="adding || exporting"
        @click="addLocalFolder"
      >
        <FolderOpen :size="14" />
        <span>{{ adding ? t('添加中…') : t('添加本地文件夹…') }}</span>
      </button>
      <button
        v-if="!mobile && ssh?.available"
        type="button"
        class="settings-button"
        data-surface-role="control"
        :disabled="adding"
        @click="openSshConnect"
      >
        <Server :size="14" />
        <span>{{ t('连接 SSH 目录…') }}</span>
      </button>
    </div>

    <details v-if="unmountedRecent.length > 0" class="mounted-folders-removed">
      <summary>{{ t('已移除的历史目录（{0}）', [unmountedRecent.length]) }}</summary>
      <div class="mounted-folders-removed-list">
        <div
          v-for="item in unmountedRecent"
          :key="item.id"
          class="mounted-folder-removed-row"
        >
          <div class="mounted-folder-info">
            <strong>{{ item.name }}</strong>
            <p class="mounted-folder-path" :title="item.path">{{ item.path }}</p>
          </div>
          <button
            type="button"
            class="settings-button"
            data-surface-role="control"
            :disabled="busyId === item.id || adding"
            @click="remountFolder(item)"
          >
            <RotateCcw :size="13" />
            <span>{{ t('重新添加') }}</span>
          </button>
        </div>
      </div>
    </details>
  </div>
</template>

<style scoped>
.mounted-folders-settings {
  display: flex;
  flex-direction: column;
}
.mounted-folders-empty {
  padding: 14px 16px;
  color: var(--muted);
  font-size: 13px;
}
.mounted-folders-empty p {
  margin: 0;
}
.mounted-folders-list {
  display: flex;
  flex-direction: column;
}
.mounted-folder-row {
  align-items: center;
  gap: 14px;
}
.mounted-folder-info {
  min-width: 0;
  flex: 1;
}
.mounted-folder-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.mounted-folder-icon {
  color: var(--muted);
  flex-shrink: 0;
}
.mounted-folder-path {
  margin: 3px 0 0;
  color: var(--muted);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mounted-folder-id {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}
.mounted-folder-id code {
  font-size: 11px;
  color: var(--muted);
  user-select: all;
}
.mounted-folder-id-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.mounted-folder-id-copy:hover {
  background: var(--hover);
  color: var(--text);
}
.mounted-folder-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.mounted-folder-icon-btn {
  padding: 6px 8px;
  min-width: 30px;
}
.mounted-folder-remove-btn:hover:not(:disabled) {
  color: var(--danger, #c43d3d);
}
.mounted-folders-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
}
.mounted-folders-removed {
  padding: 10px 16px 12px;
  border-top: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
  font-size: 12.5px;
  color: var(--muted);
}
.mounted-folders-removed summary {
  cursor: pointer;
  user-select: none;
}
.mounted-folders-removed-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;
}
.mounted-folder-removed-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.mounted-folder-removed-row strong {
  font-size: 13px;
  color: var(--text);
  font-weight: 500;
}
</style>
