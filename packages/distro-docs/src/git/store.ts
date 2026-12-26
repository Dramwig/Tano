// SPDX-License-Identifier: Apache-2.0
import { defineStore } from 'pinia';
import { computed, ref, shallowRef, watch } from 'vue';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { useWorkspaceSyncArbitrator, type SyncBackendStatus } from '@tano.page/workbench/shell-workbench';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { PERSONAL_SPACE_ID, getActiveUnifiedSpace } from '@tano.page/workspace/workspace/mounts';
import { createGitClient } from './client';
import {
  GIT_DIFF_PREVIEW_MAX_BYTES,
  GIT_POLL_INTERVAL_MS,
  GIT_SYNC_EVENT,
  type GitDiff,
  type GitLog,
  type GitStatus,
  type GitSyncNativeState,
} from './types';

function normalizeError(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason);
  return text.replace(/^Error:\s*/, '');
}

const EMPTY_STATUS: GitStatus = { branch: null, detached: false, entries: [] };
const EMPTY_LOG: GitLog = { path: null, commits: [] };
const EMPTY_SYNC: GitSyncNativeState = {
  backend: null,
  lastSynced: null,
  message: '',
  conflicts: [],
};

export const useGitStore = defineStore('git', () => {
  const store = useWorkspaceStore();
  const runtime = useWorkbenchRuntime();
  const arbitrator = useWorkspaceSyncArbitrator();

  let client = createGitClient();
  const started = ref(false);
  const panelOpen = ref(false);
  const activeTab = ref<'git' | 'sync'>('git');
  const selectedWorkspaceId = ref('');

  function isTargetMounted(id: string | undefined): id is string {
    if (!id) return false;
    if (store.workspace?.id === id) return true;
    return (
      store.workspace?.id === PERSONAL_SPACE_ID &&
      Boolean(getActiveUnifiedSpace()?.getMount(id))
    );
  }

  const activeWorkspaceId = computed(() => {
    void store.workspace?.files;
    if (store.workspace?.id === PERSONAL_SPACE_ID) {
      const unified = getActiveUnifiedSpace();
      const mounts = unified?.listMounts().filter((m) => m.mode === 'local') ?? [];
      if (selectedWorkspaceId.value && mounts.some((m) => m.id === selectedWorkspaceId.value)) {
        return selectedWorkspaceId.value;
      }
      return mounts[0]?.id ?? PERSONAL_SPACE_ID;
    }
    return store.workspace?.id ?? '';
  });

  function resolveTargetId(explicit?: string): string | undefined {
    if (explicit && isTargetMounted(explicit)) {
      if (explicit === PERSONAL_SPACE_ID && activeWorkspaceId.value) {
        return activeWorkspaceId.value;
      }
      return explicit;
    }
    return activeWorkspaceId.value || store.workspace?.id;
  }

  // Read-only Git inspection state
  const status = shallowRef<GitStatus>({ ...EMPTY_STATUS });
  const history = shallowRef<GitLog>({ ...EMPTY_LOG });
  const diff = shallowRef<GitDiff | null>(null);
  const inspectionBusy = ref(false);
  const inspectionError = ref('');

  // Git sync state
  const syncState = shallowRef<GitSyncNativeState>({ ...EMPTY_SYNC });
  const syncBusy = ref(false);
  const syncOperation = ref<'status' | 'configure' | 'run' | 'disable' | undefined>(undefined);
  const syncError = ref('');

  let inspectionGen = 0;
  let syncGen = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let stopWorkspaceWatch: (() => void) | undefined;
  let listenersAttached = false;
  let retired = false;

  const canInspect = computed(
    () =>
      started.value &&
      runtime.native &&
      !runtime.mobile &&
      !store.isWeb &&
      !store.isDemo &&
      !!store.workspace,
  );

  const canSync = computed(
    () => canInspect.value && store.workspace?.remote?.kind !== 'ssh',
  );

  function toSyncBackendStatus(state: GitSyncNativeState = syncState.value): SyncBackendStatus {
    return {
      backend: state.backend,
      active: state.backend === 'git',
      busy: syncBusy.value,
      lastSynced: state.lastSynced,
      message: state.message,
      error: syncError.value,
      conflicts: [...state.conflicts],
    };
  }

  function currentExtensions() {
    return runtime.extensions?.();
  }

  function resetTransientState() {
    inspectionGen++;
    syncGen++;
    status.value = { ...EMPTY_STATUS };
    history.value = { ...EMPTY_LOG };
    diff.value = null;
    inspectionBusy.value = false;
    inspectionError.value = '';
    syncState.value = { ...EMPTY_SYNC };
    syncBusy.value = false;
    syncOperation.value = undefined;
    syncError.value = '';
  }

  async function refreshInspection(targetWorkspaceId?: string): Promise<GitStatus> {
    const id = resolveTargetId(targetWorkspaceId);
    if (!id || !started.value) {
      throw new Error('Git 模块未启用或工作区未打开');
    }
    if (inspectionBusy.value) return status.value;
    const token = inspectionGen;
    const isCurrent = () =>
      started.value && token === inspectionGen && isTargetMounted(id) && activeWorkspaceId.value === id;
    inspectionBusy.value = true;
    inspectionError.value = '';
    try {
      const [nextStatus, nextLog] = await Promise.all([
        client.queryGitStatus(id),
        client.queryGitLog(id, { limit: 30 }),
      ]);
      if (isCurrent()) {
        status.value = nextStatus;
        history.value = nextLog;
        diff.value = null;
      }
      return nextStatus;
    } catch (cause) {
      if (isCurrent()) {
        inspectionError.value = normalizeError(cause);
      }
      throw cause;
    } finally {
      if (token === inspectionGen) {
        inspectionBusy.value = false;
      }
    }
  }

  async function showDiff(path: string, staged = false): Promise<GitDiff | null> {
    const id = resolveTargetId();
    if (!id || !started.value) {
      throw new Error('Git 模块未启用或工作区未打开');
    }
    if (inspectionBusy.value) return diff.value;
    const token = inspectionGen;
    const isCurrent = () =>
      started.value && token === inspectionGen && isTargetMounted(id) && activeWorkspaceId.value === id;
    inspectionBusy.value = true;
    inspectionError.value = '';
    try {
      const result = await client.queryGitDiff(id, path, staged, GIT_DIFF_PREVIEW_MAX_BYTES);
      if (isCurrent()) {
        diff.value = result;
      }
      return result;
    } catch (cause) {
      if (isCurrent()) {
        inspectionError.value = normalizeError(cause);
      }
      throw cause;
    } finally {
      if (token === inspectionGen) {
        inspectionBusy.value = false;
      }
    }
  }

  async function runSyncAction(
    kind: 'status' | 'configure' | 'run' | 'disable',
    options?: { workspaceId?: string; remote?: string },
  ): Promise<SyncBackendStatus> {
    const id = resolveTargetId(options?.workspaceId);
    if (
      !id ||
      (options?.workspaceId && !isTargetMounted(options.workspaceId)) ||
      !started.value ||
      store.isWeb ||
      store.isDemo ||
      store.workspace?.remote?.kind === 'ssh'
    ) {
      throw new Error('同步后端或工作区已切换');
    }
    if (syncBusy.value) {
      if (kind === 'status') return toSyncBackendStatus();
      throw new Error('同步操作正在进行');
    }
    const token = syncGen;
    const isCurrent = () =>
      started.value && token === syncGen && isTargetMounted(id) && activeWorkspaceId.value === id;
    function checkCurrent() {
      if (!isCurrent() || !canSync.value) throw new Error('同步后端或工作区已切换');
    }
    syncBusy.value = true;
    syncOperation.value = kind;
    syncError.value = '';
    try {
      const extensions = currentExtensions();
      if (kind === 'configure' || kind === 'run') {
        if (extensions?.editing.active) {
          throw new Error('请先断开云端文件同步与实时协作，再启用 Git 同步');
        }
        arbitrator.assertExclusive(id, 'git');
        if (!(await store.flush())) {
          throw new Error('请先处理未保存修改');
        }
        checkCurrent();
        await extensions?.editing.flush();
        checkCurrent();
        if (currentExtensions()?.editing.active) throw new Error('请先断开云端文件同步与实时协作，再启用 Git 同步');
        arbitrator.assertExclusive(id, 'git');
      }
      checkCurrent();
      const result = await client.invokeWorkspaceSync(id, kind, options?.remote);
      checkCurrent();
      syncState.value = result;
      const owner = arbitrator.activeBackendId(id);
      if (!owner || owner === 'git') arbitrator.observeActive(id, result.backend);
      if (kind === 'run') {
        await store.refresh();
        checkCurrent();
        void refreshInspection(id).catch(() => {});
      }
      return toSyncBackendStatus(result);
    } catch (reason) {
      const message = normalizeError(reason);
      if (isCurrent()) {
        syncError.value = message;
      }
      throw reason;
    } finally {
      if (token === syncGen) {
        syncBusy.value = false;
        syncOperation.value = undefined;
      }
    }
  }

  async function refreshSyncStatus(workspaceId?: string): Promise<SyncBackendStatus> {
    try {
      return await runSyncAction('status', { workspaceId });
    } catch {
      return toSyncBackendStatus();
    }
  }

  async function enableSync(remote: string, workspaceId?: string): Promise<SyncBackendStatus> {
    const trimmed = remote.trim();
    const id = resolveTargetId(workspaceId);
    const generation = syncGen;
    if (!id || (workspaceId && !isTargetMounted(workspaceId))) throw new Error('同步后端或工作区已切换');
    const configured = await runSyncAction('configure', { workspaceId: id, remote: trimmed });
    if (generation === syncGen && started.value && isTargetMounted(id) && configured.backend === 'git') {
      return runSyncAction('run', { workspaceId: id });
    }
    return configured;
  }

  async function disableSync(workspaceId?: string): Promise<SyncBackendStatus> {
    return runSyncAction('disable', { workspaceId });
  }

  async function syncNow(workspaceId?: string): Promise<SyncBackendStatus> {
    return runSyncAction('run', { workspaceId });
  }

  async function tick(): Promise<void> {
    if (
      !started.value ||
      syncBusy.value ||
      store.busy ||
      !store.workspace ||
      store.isWeb ||
      store.isDemo ||
      store.workspace.remote?.kind === 'ssh'
    ) {
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    const id = activeWorkspaceId.value;
    if (!id) return;
    const generation = syncGen;
    let statusSnapshot: SyncBackendStatus;
    try {
      statusSnapshot = await runSyncAction('status', { workspaceId: id });
    } catch {
      // Never auto-sync from the cached status when this poll failed.
      return;
    }
    // An old poll may finish after the same workspace has been reopened.
    if (!started.value || generation !== syncGen || activeWorkspaceId.value !== id || statusSnapshot.error) return;
    if (
      statusSnapshot.backend === 'git' &&
      statusSnapshot.conflicts.length === 0 &&
      !currentExtensions()?.editing.active
    ) {
      try {
        await syncNow(id);
      } catch {
        // Error is captured in syncError/syncState.message for the UI.
      }
    }
  }

  async function hydrateFromWorkspace(workspaceId: string | undefined) {
    resetTransientState();
    const targetId = resolveTargetId(workspaceId);
    if (!started.value || !targetId || store.isWeb || store.isDemo) return;
    const generation = inspectionGen;
    const isCurrent = () =>
      started.value && generation === inspectionGen && activeWorkspaceId.value === targetId;
    if (store.workspace?.remote?.kind !== 'ssh') {
      await refreshSyncStatus(targetId);
    }
    if (!isCurrent()) return;
    try {
      const nextStatus = await client.queryGitStatus(targetId);
      if (isCurrent()) {
        status.value = nextStatus;
      }
    } catch {
      // Directory may not be a Git repo yet; keep empty inspection state without error banner until panel opens.
    }
  }

  function selectWorkspace(nextWorkspaceId: string) {
    if (!isTargetMounted(nextWorkspaceId)) return;
    const resolved = nextWorkspaceId === PERSONAL_SPACE_ID ? '' : nextWorkspaceId;
    if (selectedWorkspaceId.value === resolved) return;
    selectedWorkspaceId.value = resolved;
    resetTransientState();
    const target = activeWorkspaceId.value;
    if (!target) return;
    if (activeTab.value === 'git') {
      void refreshInspection(target).catch(() => {});
    }
    if (store.workspace?.remote?.kind !== 'ssh') {
      void refreshSyncStatus(target);
    }
  }

  function openPanel(tab: 'git' | 'sync' = 'git', targetWorkspaceId?: string) {
    if (!started.value || !store.workspace || store.isWeb || store.isDemo) return;
    if (
      targetWorkspaceId &&
      targetWorkspaceId !== PERSONAL_SPACE_ID &&
      isTargetMounted(targetWorkspaceId) &&
      selectedWorkspaceId.value !== targetWorkspaceId
    ) {
      selectedWorkspaceId.value = targetWorkspaceId;
      resetTransientState();
    }
    activeTab.value = tab;
    panelOpen.value = true;
    const target = activeWorkspaceId.value;
    if (tab === 'git') {
      void refreshInspection(target).catch(() => {});
    }
    if (store.workspace.remote?.kind !== 'ssh') {
      void refreshSyncStatus(target);
    }
  }

  function closePanel() {
    panelOpen.value = false;
  }

  async function openDiffForFile(path: string, staged = false) {
    if (!started.value || !store.workspace || store.isWeb || store.isDemo) return;
    activeTab.value = 'git';
    panelOpen.value = true;
    try {
      await showDiff(path, staged);
    } catch {
      // Error is stored in inspectionError for the panel.
    }
  }

  function onSyncEvent(event: Event) {
    if (!started.value) return;
    const detail = (event as CustomEvent<{ workspaceId?: string; tab?: 'git' | 'sync' }> | undefined)?.detail;
    if (detail?.workspaceId && !isTargetMounted(detail.workspaceId)) return;
    openPanel(detail?.tab ?? 'sync', detail?.workspaceId);
  }

  function onVisibilityChange() {
    if (!started.value || typeof document === 'undefined' || document.hidden) return;
    if (syncState.value.backend === 'git' && activeWorkspaceId.value) {
      void refreshSyncStatus(activeWorkspaceId.value);
    }
  }

  function start(bound = createGitClient()) {
    if (retired || started.value) return;
    client = bound;
    started.value = true;
    stopWorkspaceWatch = watch(
      () => store.workspace?.id,
      (workspaceId) => {
        void hydrateFromWorkspace(workspaceId);
      },
      { immediate: true, flush: 'sync' },
    );
    if (typeof window !== 'undefined' && !listenersAttached) {
      window.addEventListener(GIT_SYNC_EVENT, onSyncEvent);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      listenersAttached = true;
    }
    pollTimer = setInterval(() => {
      void tick();
    }, GIT_POLL_INTERVAL_MS);
  }

  /**
   * Idempotent unload cleanup: stops the 30-second polling timer, watchers, and listeners,
   * closes the UI panel, and clears transient in-memory state.
   * Never mutates workspace files, `.git/`, local commits, remote configuration, or durable sync state.
   */
  function dispose() {
    started.value = false;
    panelOpen.value = false;
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    stopWorkspaceWatch?.();
    stopWorkspaceWatch = undefined;
    if (listenersAttached && typeof window !== 'undefined') {
      window.removeEventListener(GIT_SYNC_EVENT, onSyncEvent);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      listenersAttached = false;
    }
    resetTransientState();
  }

  return {
    started,
    panelOpen,
    activeTab,
    activeWorkspaceId,
    selectWorkspace,
    canInspect,
    canSync,
    status,
    history,
    diff,
    inspectionBusy,
    inspectionError,
    syncState,
    syncBusy,
    syncOperation,
    syncError,
    toSyncBackendStatus,
    refreshInspection,
    showDiff,
    refreshSyncStatus,
    querySyncStatus: (workspaceId: string) => runSyncAction('status', { workspaceId }),
    enableSync,
    disableSync,
    syncNow,
    tick,
    openPanel,
    closePanel,
    openDiffForFile,
    start,
    dispose,
    // A disposed client may be rebound within this activation. A retired
    // factory instance must never reattach listeners or resume polling.
    retire() {
      retired = true;
      dispose();
    },
  };
});
