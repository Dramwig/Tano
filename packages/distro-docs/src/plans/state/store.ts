import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import { isPlanObject, parseObject, validateObjectProperties } from '@tano.page/protocol';
import type { WorkspaceObject } from '@tano.page/protocol';
import { isNativeRuntime, nativeInvoke, type InvokeArgs } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { BrowserPersonalPlans, NativePersonalPlans, PERSONAL_PLANS_KEY } from '../personal-plans';
import { loadObjects, saveObject } from '@tano.page/workspace/workspace/objects/workspace-objects';
import type { ObjectRecord } from '@tano.page/workspace/stores/workspace-types';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { recordHelpPlanEdit } from '@tano.page/workbench/help/help-checklist';

const AGGREGATED_WORKSPACES_KEY = 'tano.plan.aggregatedWorkspaces';

function readAggregatedWorkspaceIds(): string[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(AGGREGATED_WORKSPACES_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeAggregatedWorkspaceIds(ids: string[]) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(AGGREGATED_WORKSPACES_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage errors.
  }
}

interface NativeWorkspacePlansSnapshot {
  workspaceId: string;
  workspaceName: string;
  workspacePath: string;
  objects: { path: string; content: string; hash: string; modified: number }[];
}

export type PlanScope = 'workspace' | 'personal';
export const usePlanStore = defineStore('plans', () => {
  const runtime = useWorkbenchRuntime();
  const workspace = useWorkspaceStore();
  const lifetime = new AbortController();
  const active = ref(true);
  const check = () => lifetime.signal.throwIfAborted();
  let bound = nativeInvoke;
  async function invoke<T>(command: string, args?: InvokeArgs) {
    check();
    const result = await bound<T>(command, args);
    check();
    return result;
  }
  const adapter =
    runtime.personalPlans ??
    (runtime.native ? new NativePersonalPlans(invoke) : new BrowserPersonalPlans(lifetime.signal));
  const view = ref<PlanScope | 'all'>('workspace');
  const personalId = ref('');
  const initializing = ref(true);
  const personal = shallowRef<ObjectRecord[]>([]);
  const aggregatedWorkspaceIds = ref<string[]>(readAggregatedWorkspaceIds());
  const externalWorkspaceRecords = shallowRef<Record<string, ObjectRecord[]>>({});
  const externalWorkspaceErrors = ref<Record<string, string>>({});
  const errors = ref<string[]>([]);
  const loadError = ref('');
  const requiresDesktopRestart = ref(false);
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(run: () => Promise<T>): Promise<T> {
    const task = queue.then(run);
    queue = task.catch(() => {});
    return task;
  }
  async function load() {
    check();
    const space = await adapter.refresh();
    check();
    const sameSpace = personalId.value === space.id;
    const loaded = await loadObjects(adapter, space, {
      previous: sameSpace ? personal.value : undefined,
    });
    check();
    personalId.value = space.id;
    const nextRecords = loaded.records.map((record) =>
      record.source?.scope === 'personal' && record.source.id === space.id
        ? record
        : { ...record, source: { scope: 'personal' as const, id: space.id, name: '个人' } },
    );
    const unchanged =
      sameSpace &&
      nextRecords.length === personal.value.length &&
      nextRecords.every((record, index) => record === personal.value[index]);
    if (!unchanged) personal.value = nextRecords;
    errors.value = loaded.errors;
    loadError.value = '';
    requiresDesktopRestart.value = false;
  }
  const refreshPersonal = () =>
    serial(async () => {
      try {
        await load();
      } catch (error) {
        if (!active.value) return;
        const message = String(error);
        requiresDesktopRestart.value = /command\s+personal_plans_\w+\s+not found/i.test(message);
        loadError.value = requiresDesktopRestart.value
          ? '当前桌面版本尚不支持个人计划，请更新并重启应用后重试。'
          : message;
      }
    });
  const personalWritable = computed(
    () => active.value && !!personalId.value && !loadError.value && !errors.value.length,
  );
  const workspaceId = computed(() => workspace.workspace?.id);
  const workspaceWritable = computed(
    () =>
      active.value && !!workspace.workspace &&
      !workspace.workspace.readOnly &&
      workspace.capabilities.features.objectReferences,
  );
  const defaultScope = computed<PlanScope>(() =>
    view.value === 'personal' || !workspace.workspace ? 'personal' : 'workspace',
  );
  const workspaceRecords = computed<ObjectRecord[]>(() =>
    workspace.workspace
      ? workspace.objects.map((record) => ({
          ...record,
          source: {
            scope: 'workspace',
            id: workspace.workspace!.id,
            name: workspace.workspace!.name,
          },
        }))
      : [],
  );
  const aggregatedExternalRecords = computed<ObjectRecord[]>(() => {
    const currentId = workspace.workspace?.id;
    const result: ObjectRecord[] = [];
    for (const id of aggregatedWorkspaceIds.value) {
      if (id === currentId || id === personalId.value) continue;
      const list = externalWorkspaceRecords.value[id];
      if (list?.length) result.push(...list);
    }
    return result;
  });
  async function refreshAggregatedWorkspace(id: string) {
    if (!runtime.native || runtime.mobile || id === workspace.workspace?.id) return;
    try {
      const snapshot = await invoke<NativeWorkspacePlansSnapshot>(
        'workspace_plans_read_recent',
        { workspaceId: id },
      );
      if (!active.value) return;
      const parsed: ObjectRecord[] = [];
      for (const item of snapshot.objects) {
        try {
          const object = parseObject(item.content);
          if (!isPlanObject(object)) continue;
          parsed.push({
            object,
            path: item.path,
            snapshot: { content: item.content, hash: item.hash, modified: item.modified },
            source: {
              scope: 'workspace',
              id: snapshot.workspaceId,
              name: snapshot.workspaceName,
            },
          });
        } catch {
          // Skip malformed objects in external read-only aggregation.
        }
      }
      externalWorkspaceRecords.value = { ...externalWorkspaceRecords.value, [id]: parsed };
      const nextErrors = { ...externalWorkspaceErrors.value };
      delete nextErrors[id];
      externalWorkspaceErrors.value = nextErrors;
    } catch (cause) {
      if (!active.value) return;
      externalWorkspaceErrors.value = {
        ...externalWorkspaceErrors.value,
        [id]: cause instanceof Error ? cause.message : String(cause),
      };
    }
  }
  async function refreshAggregatedWorkspaces() {
    if (!runtime.native || runtime.mobile || !aggregatedWorkspaceIds.value.length) return;
    await Promise.all(aggregatedWorkspaceIds.value.map((id) => refreshAggregatedWorkspace(id)));
  }
  function isWorkspaceAggregated(id: string) {
    return aggregatedWorkspaceIds.value.includes(id);
  }
  function toggleAggregatedWorkspace(id: string) {
    check();
    const enabled = aggregatedWorkspaceIds.value.includes(id);
    const next = enabled
      ? aggregatedWorkspaceIds.value.filter((item) => item !== id)
      : [...aggregatedWorkspaceIds.value, id];
    aggregatedWorkspaceIds.value = next;
    writeAggregatedWorkspaceIds(next);
    if (!enabled) {
      void refreshAggregatedWorkspace(id);
    }
  }
  const allRecords = computed(() => {
    const current = workspaceRecords.value;
    const seen = new Set(current.map((record) => record.object.id));
    const extra = personalId.value === workspaceId.value
      ? personal.value.filter((record) => !seen.has(record.object.id))
      : personal.value;
    return [...current, ...aggregatedExternalRecords.value, ...extra];
  });
  const recordsFor = (scope: PlanScope | 'all') =>
    scope === 'personal'
      ? personal.value
      : scope === 'workspace'
        ? workspaceRecords.value
        : allRecords.value;
  const records = computed(() => recordsFor(view.value));
  function canEdit(record: ObjectRecord) {
    if (record.object.properties.syncReadOnly === true) return false;
    return record.source?.scope === 'personal'
      ? personalWritable.value && record.source.id === personalId.value
      : workspaceWritable.value && (!record.source || record.source.id === workspace.workspace?.id);
  }
  async function createPersonal(
    value: Pick<WorkspaceObject, 'type' | 'name' | 'description' | 'properties' | 'archived'>,
  ) {
    return serial(async () => {
      await load();
      check();
      if (!personalWritable.value) throw new Error('请先修复个人计划存储');
      if (value.type !== 'event') throw new Error('个人计划仅支持事件');
      validateObjectProperties(value.type, value.properties);
      if (!adapter.reserveObjectId) throw new Error('个人计划存储尚未实现短 ID 分配');
      const id = await adapter.reserveObjectId(personal.value.map((record) => record.object.id));
      check();
      const object = parseObject(JSON.stringify({ ...value, version: 1, id }));
      const path = `.tano/objects/${id}.tano.json`;
      const content = JSON.stringify(object, null, 2) + '\n';
      await adapter.create(path, content);
      check();
      const snapshot = await adapter.read(path);
      check();
      const persisted = parseObject(snapshot.content);
      if (persisted.id !== id || persisted.type !== 'event')
        throw new Error('个人事项在创建后被外部修改，请重新加载');
      const record: ObjectRecord = {
        object: persisted,
        path,
        snapshot,
        source: { scope: 'personal', id: personalId.value, name: '个人' },
      };
      personal.value = [...personal.value, record];
      recordHelpPlanEdit(undefined, object);
      return record;
    });
  }
  async function updatePersonal(record: ObjectRecord, value: WorkspaceObject, expectedId: string) {
    return serial(async () => {
      check();
      if (
        expectedId !== personalId.value ||
        record.source?.scope !== 'personal' ||
        record.source.id !== expectedId
      )
        throw new Error('个人事项来源已变化，请重新打开');
      if (value.type !== 'event') throw new Error('个人计划仅支持事件');
      // Conditional saves may retry or create a conflict copy after an awaited write.
      const saved = { ...(await saveObject({
        write(...args) { check(); return adapter.write(...args); },
        create(...args) { check(); return adapter.create(...args); },
      }, record, value)), source: record.source };
      check();
      personal.value = personal.value.map((item) =>
        item.object.id === saved.object.id ? saved : item,
      );
      recordHelpPlanEdit(record.object, value);
      return saved;
    });
  }
  function create(
    value: Parameters<typeof createPersonal>[0],
    scope: PlanScope,
    expectedWorkspace?: string,
  ) {
    if (scope === 'personal') return createPersonal(value);
    check();
    if (!expectedWorkspace || workspace.workspace?.id !== expectedWorkspace)
      throw new Error('工作区已切换，请重新选择保存位置');
    return workspace.createObject(value);
  }
  function update(record: ObjectRecord, value: WorkspaceObject) {
    if (record.source?.scope === 'personal') return updatePersonal(record, value, record.source.id);
    check();
    const id = record.source?.id ?? workspace.workspace?.id;
    if (!id) throw new Error('工作区已关闭');
    return workspace.updateObject(record, value, id);
  }
  const onFocus = () => {
    if (!active.value) return;
    if (!requiresDesktopRestart.value) void refreshPersonal();
    void refreshAggregatedWorkspaces();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === PERSONAL_PLANS_KEY || event.key === null) onFocus();
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  let backgroundStarted = false;
  function startBackground(call = nativeInvoke) {
    check();
    if (backgroundStarted) return;
    bound = call;
    backgroundStarted = true;
    // External file edits and other windows are visible without changing workspaces.
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') onFocus();
    }, 15000);
    window.addEventListener('focus', onFocus);
    window.addEventListener('storage', onStorage);
    void refreshPersonal().finally(() => { if (active.value) initializing.value = false; });
    void refreshAggregatedWorkspaces();
  }
  function dispose() {
    if (lifetime.signal.aborted) return;
    lifetime.abort(new Error('计划模块已停用'));
    active.value = false;
    if (timer) {
      clearInterval(timer);
      timer = undefined;
    }
    if (backgroundStarted) {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('storage', onStorage);
      backgroundStarted = false;
    }
  }
  if (getCurrentScope()) onScopeDispose(dispose);
  if (!runtime.native || runtime.mobile || !isNativeRuntime()) startBackground();
  return {
    view,
    personalId,
    initializing,
    personal,
    aggregatedWorkspaceIds,
    aggregatedExternalRecords,
    externalWorkspaceErrors,
    errors,
    loadError,
    requiresDesktopRestart,
    records,
    recordsFor,
    defaultScope,
    workspaceId,
    personalWritable,
    workspaceWritable,
    refreshPersonal,
    refreshAggregatedWorkspace,
    refreshAggregatedWorkspaces,
    isWorkspaceAggregated,
    toggleAggregatedWorkspace,
    canEdit,
    create,
    update,
    createPersonal,
    updatePersonal,
    startBackground,
    dispose,
  };
});
