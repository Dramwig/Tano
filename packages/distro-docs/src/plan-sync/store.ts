import { computed, getCurrentScope, onScopeDispose, ref } from 'vue';
import { defineStore } from 'pinia';
import { nativeInvoke as invoke } from '@tano.page/workbench/platform/native-bridge';
import { isPlanObject } from '@tano.page/protocol';
import type { WorkspaceObject } from '@tano.page/protocol';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { usePlanStore } from '../plans/state/store';
import { isCheckableEvent } from '../plans/calendar';
import type { ObjectRecord } from '@tano.page/workspace/stores/workspace-types';
import { loadObjects } from '../objects/workspace-objects';
import {
  connectionColorCss,
  defaultConnectionColor,
  itemProperties,
  localValue,
  sourceIdOfRecord,
} from './types';
import { sha256 } from '@tano.page/workspace/workspace/adapter';
import type {
  Account,
  Connection,
  ConnectionColor,
  ItemValue,
  LocalSyncPort,
  RemoteItem,
  SyncKind,
  SyncState,
} from './types';
import { remoteAdapter, readMissingTodoist } from './providers';
import { synchronize } from './engine';
import { projectDescription } from './descriptions';

const HIDDEN_SOURCES_KEY = 'tano.plan.hiddenSources';
const WORKSPACE_OVERLAY_SOURCES_KEY = 'tano.plan.workspaceOverlaySources';

function readStringList(key: string): string[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeStringList(key: string, values: string[]) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

export const usePlanSyncStore = defineStore('plan-sync', () => {
  const runtime = useWorkbenchRuntime(), plans = usePlanStore(), workspace = useWorkspaceStore();
  const available = runtime.native && !runtime.mobile;
  const accounts = ref<Account[]>([]), state = ref<SyncState>({ version: 1, connections: [] });
  const busy = ref(''), loadError = ref(''), loaded = ref(false);
  const dialogKind = ref<SyncKind>();
  const hiddenSourceIds = ref<string[]>(readStringList(HIDDEN_SOURCES_KEY));
  const workspaceOverlaySourceIds = ref<string[]>(readStringList(WORKSPACE_OVERLAY_SOURCES_KEY));
  let hash = '';
  const connections = computed(() => state.value.connections);
  const syncSummary = computed(() => {
    let errorCount = 0;
    let conflictCount = 0;
    for (const c of state.value.connections) {
      if (c.error) errorCount++;
      conflictCount += c.conflicts.length;
    }
    return {
      syncing: Boolean(busy.value),
      errorCount,
      conflictCount,
      totalCount: state.value.connections.length,
    };
  });
  function openDialog(kind: SyncKind = 'calendar') {
    dialogKind.value = kind;
  }
  function closeDialog() {
    dialogKind.value = undefined;
  }
  function isSourceVisible(sourceId: string, workspaceOnly: boolean): boolean {
    if (workspaceOnly) {
      if (sourceId === 'local:personal') return workspaceOverlaySourceIds.value.includes(sourceId);
      if (sourceId.startsWith('conn:')) {
        const id = sourceId.slice(5);
        const conn = state.value.connections.find((c) => c.id === id);
        if (conn?.scope === 'personal') return workspaceOverlaySourceIds.value.includes(sourceId);
      }
      return !hiddenSourceIds.value.includes(sourceId);
    }
    return !hiddenSourceIds.value.includes(sourceId);
  }
  function toggleSourceVisibility(sourceId: string, workspaceOnly: boolean) {
    const isPersonalOverlay =
      workspaceOnly &&
      (sourceId === 'local:personal' ||
        (sourceId.startsWith('conn:') &&
          state.value.connections.find((c) => c.id === sourceId.slice(5))?.scope === 'personal'));
    if (isPersonalOverlay) {
      const next = workspaceOverlaySourceIds.value.includes(sourceId)
        ? workspaceOverlaySourceIds.value.filter((id) => id !== sourceId)
        : [...workspaceOverlaySourceIds.value, sourceId];
      workspaceOverlaySourceIds.value = next;
      writeStringList(WORKSPACE_OVERLAY_SOURCES_KEY, next);
      return;
    }
    const next = hiddenSourceIds.value.includes(sourceId)
      ? hiddenSourceIds.value.filter((id) => id !== sourceId)
      : [...hiddenSourceIds.value, sourceId];
    hiddenSourceIds.value = next;
    writeStringList(HIDDEN_SOURCES_KEY, next);
  }
  function visibleRecords(workspaceOnly: boolean, view: 'workspace' | 'personal' | 'all'): ObjectRecord[] {
    if (workspaceOnly) {
      const wsRecords = plans.recordsFor('workspace').filter((r) => isSourceVisible(sourceIdOfRecord(r), true));
      if (!workspaceOverlaySourceIds.value.length) return wsRecords;
      const overlaySet = new Set(workspaceOverlaySourceIds.value);
      const overlays = plans.recordsFor('personal').filter((r) => overlaySet.has(sourceIdOfRecord(r)));
      return [...wsRecords, ...overlays];
    }
    const base = plans.recordsFor(view);
    if (!hiddenSourceIds.value.length) return base;
    const hidden = new Set(hiddenSourceIds.value);
    return base.filter((r) => !hidden.has(sourceIdOfRecord(r)));
  }
  function connectionOfRecord(record: ObjectRecord): Connection | undefined {
    const id =
      typeof record.object.properties.syncConnection === 'string' && record.object.properties.syncConnection.trim()
        ? record.object.properties.syncConnection.trim()
        : typeof record.object.properties.syncTargetConnection === 'string' &&
            record.object.properties.syncTargetConnection.trim()
          ? record.object.properties.syncTargetConnection.trim()
          : '';
    return id ? state.value.connections.find((c) => c.id === id) : undefined;
  }
  function colorOfConnection(connection: Connection, indexFallback = 0): ConnectionColor {
    return connection.color ?? defaultConnectionColor(indexFallback);
  }
  function sourceColorCssOfRecord(record: ObjectRecord): string | undefined {
    const conn = connectionOfRecord(record);
    if (conn) {
      const idx = state.value.connections.indexOf(conn);
      return connectionColorCss(colorOfConnection(conn, idx >= 0 ? idx : 0));
    }
    return undefined;
  }
  function sourceLabelOfRecord(record: ObjectRecord): string {
    const conn = connectionOfRecord(record);
    if (conn) {
      const acc = accounts.value.find((a) => a.id === conn.accountId);
      return acc ? `${acc.label} · ${conn.collection.name}` : conn.collection.name;
    }
    if (record.source?.scope === 'personal') return 'Tano 个人';
    return record.source?.name || workspace.workspace?.name || '工作区';
  }
  function writableConnectionsFor(kind: SyncKind, scope?: 'personal' | 'workspace') {
    return state.value.connections.filter(
      (c) =>
        c.kind === kind &&
        c.enabled &&
        c.direction === 'both' &&
        c.collection.writable &&
        (!scope || c.scope === scope) &&
        (c.scope === 'personal' || c.workspaceId === workspace.workspace?.id),
    );
  }
  async function refresh() {
    if (!available) { loaded.value = true; return; }
    try {
      const [list, saved] = await Promise.all([invoke<Account[]>('plan_accounts_list'), invoke<{ content: string; hash: string }>('plan_sync_state_read')]);
      const parsed = saved.content ? JSON.parse(saved.content) as SyncState : { version: 1 as const, connections: [] };
      if (parsed.version !== 1 || !Array.isArray(parsed.connections) || parsed.connections.some(c => !c.id || !c.accountId || !['calendar', 'todo'].includes(c.kind) || !Array.isArray(c.bindings) || !Array.isArray(c.conflicts))) throw new Error('同步配置损坏，原数据已保留');
      accounts.value = list; state.value = parsed; hash = saved.hash; loadError.value = ''; loaded.value = true;
    } catch (error) {
      loadError.value = /command.*not found/i.test(String(error)) ? '当前桌面版本尚不支持同步连接，请更新并重启应用。' : String(error);
      throw new Error(loadError.value);
    }
  }
  async function save() {
    if (!available || !loaded.value || loadError.value) throw new Error(loadError.value || '桌面同步不可用');
    const result = await invoke<{ hash: string }>('plan_sync_state_write', { content: JSON.stringify(state.value), expectedHash: hash });
    hash = result.hash;
  }
  async function locked<T>(name: string, run: () => Promise<T>) {
    if (busy.value) throw new Error('请等待当前同步操作完成');
    if (!navigator.locks) throw new Error('当前环境不支持安全的同步锁');
    busy.value = name;
    try { return await navigator.locks.request('tano-planning-sync', run); }
    finally { busy.value = ''; }
  }
  async function records(scope: 'personal' | 'workspace', workspaceId?: string) {
    if (scope === 'personal') {
      await plans.refreshPersonal();
      if (!plans.personalWritable) throw new Error(plans.loadError || '个人计划暂时不可写');
      return plans.personal;
    }
    if (!workspaceId || workspace.workspace?.id !== workspaceId) throw new Error('目标工作区未打开，连接保持暂停');
    if (!plans.workspaceWritable) throw new Error('目标工作区不可写');
    const current = await runtime.adapter.refresh();
    if (current.id !== workspaceId) throw new Error('目标工作区已切换');
    const loaded = await loadObjects(runtime.adapter, current);
    if (loaded.errors.length) throw new Error('工作区中有无效事项，请修复后同步');
    return loaded.records;
  }
  function draft(value: ItemValue, kind: SyncKind, extra: Record<string, unknown> = {}): Pick<WorkspaceObject, 'type' | 'name' | 'description' | 'archived' | 'properties'> {
    return { type: 'event', name: value.name, description: value.description, archived: value.archived, properties: { ...itemProperties(value, kind), ...extra } };
  }
  function port(connection: Connection): LocalSyncPort {
    const list = async () => (await records(connection.scope, connection.workspaceId)).filter(r => isPlanObject(r.object) && (connection.kind === 'todo' ? isCheckableEvent(r) : !isCheckableEvent(r)));
    return {
      list,
      create: (value, remoteId, readOnly) => plans.create(draft(value, connection.kind, { syncConnection: connection.id, syncRemoteId: remoteId, syncReadOnly: readOnly }), connection.scope, connection.workspaceId),
      async link(record, remoteId) {
        const properties: Record<string, unknown> = { ...record.object.properties, syncConnection: connection.id, syncRemoteId: remoteId };
        delete properties.syncTargetConnection;
        const object = { ...record.object, properties };
        if (connection.scope === 'personal') await plans.updatePersonal(record, object, plans.personalId);
        else await workspace.updateObject(record, object, connection.workspaceId!);
      },
      async update(record, value) {
        const properties: Record<string, unknown> = { ...record.object.properties, ...itemProperties(value, connection.kind) };
        for (const key of Object.keys(properties)) if (properties[key] === undefined) delete properties[key];
        const object = { ...record.object, name: value.name, description: value.description, archived: value.archived, properties };
        return connection.scope === 'personal' ? plans.updatePersonal(record, object, plans.personalId) : workspace.updateObject(record, object, connection.workspaceId!);
      },
    };
  }
  async function addConnection(value: Omit<Connection, 'id' | 'bindings' | 'conflicts'>) {
    return locked('configure', async () => {
      await refresh();
      if (connections.value.some(c => c.accountId === value.accountId && c.collection.id === value.collection.id && c.kind === value.kind && c.scope === value.scope && c.workspaceId === value.workspaceId)) throw new Error('该清单已连接到此范围');
      const account = accounts.value.find(a => a.id === value.accountId);
      if (!account) throw new Error('账号已移除，请重新连接');
      const identity = await sha256(JSON.stringify([account.provider, account.server, value.collection.id, value.kind, value.scope, value.workspaceId]));
      if (connections.value.some(c => c.id === identity)) throw new Error('该清单已连接到此范围，无需重复授权');
      const connection: Connection = {
        ...value,
        color: value.color ?? defaultConnectionColor(state.value.connections.length),
        id: identity,
        bindings: [],
        conflicts: [],
      };
      state.value.connections.push(connection); await save(); return connection.id;
    });
  }
  async function setConnectionColor(id: string, color: ConnectionColor) {
    return locked(id, async () => {
      await refresh();
      const c = connections.value.find((item) => item.id === id);
      if (!c) return;
      c.color = color;
      await save();
    });
  }
  async function assignTargetConnection(record: ObjectRecord, connectionId: string | null) {
    const properties: Record<string, unknown> = { ...record.object.properties };
    if (connectionId) properties.syncTargetConnection = connectionId;
    else delete properties.syncTargetConnection;
    const updated = await plans.update(record, { ...record.object, properties });
    return updated;
  }
  async function changeConnection(id: string, enabled: boolean) {
    return locked(id, async () => { await refresh(); const c = connections.value.find(c => c.id === id); if (!c) return; c.enabled = enabled; await save(); });
  }
  async function removeConnection(id: string) {
    return locked(id, async () => {
      await refresh();
      const connection = connections.value.find(c => c.id === id);
      if (!connection) return;
      for (const record of await records(connection.scope, connection.workspaceId)) {
        if (record.object.properties.syncConnection !== id || !record.object.properties.syncReadOnly) continue;
        const object = { ...record.object, properties: { ...record.object.properties, syncReadOnly: false } };
        if (connection.scope === 'personal') await plans.updatePersonal(record, object, plans.personalId);
        else await workspace.updateObject(record, object, connection.workspaceId!);
      }
      state.value.connections = connections.value.filter(c => c.id !== id); await save();
    });
  }
  async function removeAccount(id: string) {
    return locked(id, async () => {
      await refresh();
      if (connections.value.some(c => c.accountId === id)) throw new Error('请先断开此账号的日历与 Todo 连接');
      await invoke('plan_account_remove', { accountId: id }); await refresh();
    });
  }
  async function sync(id: string) {
    return locked(id, async () => {
      await refresh();
      const c = connections.value.find(c => c.id === id);
      if (!c) throw new Error('连接已移除');
      const account = accounts.value.find(a => a.id === c.accountId);
      if (!account) throw new Error('请重新连接账号');
      try {
        c.lastAttempt = new Date().toISOString();
        await save();
        await records(c.scope, c.workspaceId);
        const adapter = remoteAdapter(account, c.kind);
        const remote = await adapter.list(c.collection.id);
        if (account.provider === 'todoist') remote.push(...await readMissingTodoist(account, c.bindings.filter(b => !remote.some(r => r.id === b.remote.id)).map(b => b.remote.id)));
        const idempotentCreate = !['microsoft', 'google_tasks', 'dida365', 'ticktick'].includes(account.provider);
        await synchronize(c, adapter, port(c), save, remote, idempotentCreate);
      } catch (error) { c.error = String(error instanceof Error ? error.message : error); await save(); throw error; }
    });
  }
  async function importItems(items: RemoteItem[], kind: SyncKind, scope: 'personal' | 'workspace', workspaceId?: string) {
    return locked('import', async () => {
      const existing = await records(scope, workspaceId);
      const seen = new Set(existing.map(r => r.object.properties.importKey));
      let imported = 0, skipped = 0;
      for (const item of items) {
        const key = `${kind}:${item.id}`;
        if (seen.has(key) || item.value.archived) { skipped++; continue; }
        await records(scope, workspaceId); // A workspace switch during a batch must stop subsequent writes.
        await plans.create(draft(item.value, kind, { importKey: key }), scope, workspaceId);
        seen.add(key); imported++;
      }
      if (plans.view !== 'all') plans.view = scope;
      return { imported, skipped };
    });
  }
  async function keepRemote(connectionId: string, remoteId: string) {
    return locked(connectionId, async () => {
      await refresh();
      const c = connections.value.find(c => c.id === connectionId), conflict = c?.conflicts.find(v => v.remoteId === remoteId);
      if (!c || !conflict) return;
      const p = port(c), local = (await p.list()).find(r => r.object.id === conflict.localId);
      if (!local) throw new Error('本地事项已不存在，请先恢复该事项');
      // Preserve the user's version as an independent local copy before accepting the reviewed remote snapshot.
      const properties: Record<string, unknown> = { ...local.object.properties, syncConflictCopy: true };
      for (const key of ['syncConnection', 'syncRemoteId', 'syncReadOnly']) delete properties[key];
      const copy = { ...local.object, name: `${local.object.name.slice(0, 180)}（本地冲突副本）`, properties };
      await plans.create(copy, c.scope, c.workspaceId);
      await p.update(local, conflict.remote);
      const binding = c.bindings.find(b => b.remote.id === remoteId);
      if (binding) { binding.base = { ...conflict.remote, description: projectDescription(conflict.remote.description) }; binding.localDescription = conflict.remote.description; }
      c.conflicts = c.conflicts.filter(v => v.remoteId !== remoteId);
      await save();
    });
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  let backgroundStarted = false;
  function startBackground() {
    if (backgroundStarted) return;
    backgroundStarted = true;
    timer = setInterval(() => {
      if (!available || busy.value || !loaded.value || loadError.value || document.visibilityState !== 'visible') return;
      const candidate = connections.value.find(c => c.enabled && !c.conflicts.length && !c.pending?.uncertain && (c.scope === 'personal' || c.workspaceId === workspace.workspace?.id) && Date.now() - Date.parse(c.lastAttempt || c.lastSync || '1970-01-01') > 300000);
      if (candidate) void sync(candidate.id).catch(() => {});
    }, 60000);
    void refresh().catch(() => {});
  }
  function dispose() {
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    backgroundStarted = false;
    closeDialog();
  }
  if (getCurrentScope()) onScopeDispose(dispose);
  startBackground();
  return {
    available,
    accounts,
    connections,
    busy,
    loadError,
    loaded,
    dialogKind,
    syncSummary,
    hiddenSourceIds,
    workspaceOverlaySourceIds,
    openDialog,
    closeDialog,
    isSourceVisible,
    toggleSourceVisibility,
    visibleRecords,
    connectionOfRecord,
    colorOfConnection,
    sourceColorCssOfRecord,
    sourceLabelOfRecord,
    writableConnectionsFor,
    setConnectionColor,
    assignTargetConnection,
    refresh,
    sync,
    addConnection,
    changeConnection,
    removeConnection,
    removeAccount,
    importItems,
    keepRemote,
    startBackground,
    dispose,
  };
});
