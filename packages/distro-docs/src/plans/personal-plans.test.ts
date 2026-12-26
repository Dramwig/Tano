// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { BrowserPersonalPlans, PERSONAL_PLANS_KEY, planKey } from './personal-plans';
import { loadObjects, saveObject } from '@tano.page/workspace/workspace/objects/workspace-objects';
import type { ObjectStorage } from '@tano.page/protocol';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { usePlanSyncStore } from './sync/store';
import { usePlanStore } from './state/store';
import { createWorkspaceObjectsRuntime } from '../objects/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';

const value = (name = '个人计划') => ({
  version: 1 as const,
  id: 'a00001',
  type: 'event',
  name,
  description: '',
  archived: false,
  properties: { checkable: true, completed: false },
});
const path = '.tano/objects/a00001.tano.json';
const piniaInstances: ReturnType<typeof createPinia>[] = [];
beforeEach(() => {
  localStorage.clear();
  let queue = Promise.resolve<unknown>(undefined);
  vi.stubGlobal('navigator', {
    locks: {
      request: (_name: string, options: LockOptions | (() => unknown), callback?: () => unknown) => {
        const run = typeof options === 'function' ? options : callback!;
        const task = queue.then(run, run);
        queue = task.catch(() => {});
        return task;
      },
    },
  });
});
afterEach(() => {
  for (const pinia of piniaInstances.splice(0)) disposePinia(pinia);
  vi.unstubAllGlobals();
});
function stores(personalPlans?: ObjectStorage) {
  const pinia = createPinia();
  piniaInstances.push(pinia);
  configureWorkbench(pinia, {
    adapter: new DemoAdapter(),
    native: false,
    mobile: false,
    personalPlans,
  });
  setActivePinia(pinia);
  const workspace = useWorkspaceStore();
  workspace.attachObjectsRuntime(createWorkspaceObjectsRuntime());
  return { plans: usePlanStore(), workspace };
}
it('keeps personal data outside workspace files, after workspace close and after restarting the workbench', async () => {
  const first = stores();
  await first.workspace.openWorkspace();
  await first.plans.refreshPersonal();
  const record = await first.plans.create(value(), 'personal');
  expect(first.workspace.objects).toHaveLength(0);
  expect(first.workspace.workspace!.files.some((file) => file.path === record.path)).toBe(false);
  first.plans.view = 'personal';
  await first.workspace.leaveWorkspace();
  expect(first.plans.records.map((item) => item.object.name)).toEqual(['个人计划']);
  expect(first.plans.canEdit(first.plans.records[0]!)).toBe(true);
  first.workspace.dispose();
  const second = stores();
  await second.plans.refreshPersonal();
  expect(second.plans.personal[0]!.object.id).toBe(record.object.id);
  await second.plans.update(second.plans.personal[0]!, {
    ...record.object,
    name: '无需工作区也可编辑',
  });
  expect(second.plans.personal[0]!.object.name).toBe('无需工作区也可编辑');
  second.workspace.dispose();
});
it('merges independent edits between two windows and preserves both versions on a conflicting edit', async () => {
  const first = new BrowserPersonalPlans(),
    second = new BrowserPersonalPlans();
  await first.create(path, JSON.stringify(value()));
  const before = (await loadObjects(first, await first.refresh())).records[0]!;
  await second.write(
    path,
    JSON.stringify({ ...value(), description: '另一窗口修改' }),
    before.snapshot.hash,
  );
  const merged = await saveObject(first, before, { ...value(), name: '我的改名' });
  expect(merged.object.description).toBe('另一窗口修改');
  expect(merged.object.name).toBe('我的改名');
  const draft = { ...before.object, name: '冲突草稿' };
  await expect(saveObject(second, before, draft)).rejects.toThrow('冲突');
  expect(JSON.parse((await first.read(path)).content).name).toBe('我的改名');
  expect(draft.name).toBe('冲突草稿');
});
it('serializes competing browser writes without silently replacing the winner', async () => {
  const first = new BrowserPersonalPlans(),
    second = new BrowserPersonalPlans();
  await first.create(path, JSON.stringify(value()));
  const before = await first.read(path);
  const results = await Promise.all([
    first.write(path, JSON.stringify(value('窗口一')), before.hash),
    second.write(path, JSON.stringify(value('窗口二')), before.hash),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual(['conflict', 'saved']);
  expect(JSON.parse((await first.read(path)).content).name).toBe('窗口一');
});
it('preserves corrupt personal storage and refuses to create over it', async () => {
  localStorage.setItem(PERSONAL_PLANS_KEY, 'broken');
  const adapter = new BrowserPersonalPlans();
  await expect(adapter.refresh()).rejects.toThrow('原数据已保留');
  await expect(adapter.create(path, JSON.stringify(value()))).rejects.toThrow('原数据已保留');
  expect(localStorage.getItem(PERSONAL_PLANS_KEY)).toBe('broken');
});
it('rejects unsafe paths, mismatched identities and mutations without a browser lock', async () => {
  const adapter = new BrowserPersonalPlans();
  await expect(adapter.create('../outside', JSON.stringify(value()))).rejects.toThrow('路径');
  await expect(adapter.create(path, JSON.stringify({ ...value(), id: 'a00002' }))).rejects.toThrow(
    'ID',
  );
  vi.stubGlobal('navigator', {});
  await expect(adapter.create(path, JSON.stringify(value()))).rejects.toThrow('Web Locks');
  expect(localStorage.getItem(PERSONAL_PLANS_KEY)).toBeNull();
});
it('never routes stale workspace mutations into the newly selected workspace', async () => {
  const { plans, workspace } = stores();
  await workspace.openWorkspace();
  const shared = await workspace.createObject(value('工作区事项'));
  const captured = plans.records.find((record) => record.object.id === shared.object.id)!;
  workspace.workspace!.id = 'another-workspace';
  await expect(plans.update(captured, { ...captured.object, name: '旧界面保存' })).rejects.toThrow(
    '工作区已切换',
  );
  expect(() => plans.create(value(), 'workspace', 'demo')).toThrow('工作区已切换');
  expect(
    planKey({ ...captured, source: { scope: 'personal', id: 'private', name: '个人' } }),
  ).not.toBe(planKey(captured));
  workspace.dispose();
});

it('keeps the base object consistent with the file hash when an external edit follows creation', async () => {
  const adapter = new BrowserPersonalPlans();
  const create = adapter.create.bind(adapter);
  vi.spyOn(adapter, 'create').mockImplementation(async (path, content) => {
    await create(path, content);
    const snapshot = await adapter.read(path);
    await adapter.write(
      path,
      JSON.stringify({ ...JSON.parse(content), description: '创建之后的外部修改' }),
      snapshot.hash,
    );
  });
  const { plans, workspace } = stores(adapter);
  const created = await plans.createPersonal(value());
  expect(created.object).toEqual(JSON.parse(created.snapshot.content));
  expect(created.object.description).toBe('创建之后的外部修改');
  await plans.updatePersonal(
    created,
    { ...created.object, name: '保留外部描述' },
    plans.personalId,
  );
  expect(JSON.parse((await adapter.read(created.path)).content).description).toBe(
    '创建之后的外部修改',
  );
  workspace.dispose();
});

// A retained store reference must never reacquire an adapter on restart.
it('retires queued personal writes before the browser lock callback and cannot restart timers', async () => {
  const { plans } = stores();
  await plans.refreshPersonal();
  let unlock!: () => void;
  const lock = new Promise<void>(resolve => { unlock = resolve; });
  const waiting = vi.fn();
  vi.stubGlobal('navigator', { locks: { request: (_name: string, options: LockOptions, fn: () => unknown) => {
    waiting(options.signal); return lock.then(fn);
  } } });
  const first = plans.createPersonal(value('before'));
  const second = plans.createPersonal(value('queued'));
  await vi.waitFor(() => expect(waiting).toHaveBeenCalledOnce());
  plans.dispose();
  expect(waiting.mock.calls[0]![0].aborted).toBe(true);
  unlock();
  const outcomes = await Promise.allSettled([first, second]);
  expect(outcomes.map(result => result.status)).toEqual(['rejected', 'rejected']);
  expect(localStorage.getItem(PERSONAL_PLANS_KEY)).toBeNull();
  expect(plans.personalWritable).toBe(false);
  expect(() => plans.startBackground()).toThrow();
});

it('does not dispatch a create after retirement during ID reservation', async () => {
  const adapter = new BrowserPersonalPlans();
  const { plans } = stores(adapter);
  const create = vi.spyOn(adapter, 'create');
  vi.spyOn(adapter, 'reserveObjectId').mockImplementation(async () => {
    plans.dispose();
    return 'a00001';
  });
  const result = await Promise.allSettled([plans.createPersonal(value())]);
  expect(create).not.toHaveBeenCalled();
  expect(result[0].status).toBe('rejected');
  expect(localStorage.getItem(PERSONAL_PLANS_KEY)).toBeNull();
});

it('stops stale workspace operations and a sync import waiting for the lock', async () => {
  const { plans, workspace } = stores();
  await workspace.openWorkspace();
  const sync = usePlanSyncStore();
  const create = vi.spyOn(workspace, 'createObject');
  const id = workspace.workspace!.id;
  // Distinct Web Lock names can run concurrently (sync and object persistence).
  vi.stubGlobal('navigator', { locks: { request: (_name: string, options: LockOptions, run: () => unknown) => Promise.resolve().then(run) } });
  const task = sync.importItems([{ id:'remote', version:'1', value: value() }], 'todo', 'workspace', id);
  sync.dispose();
  const result = await Promise.allSettled([task]);
  expect(create).not.toHaveBeenCalled();
  expect(result[0].status).toBe('rejected');
  plans.dispose();
  await expect(async () => plans.create(value(), 'workspace', id)).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  expect(() => sync.openDialog()).toThrow();
  workspace.dispose();
});

it('does not issue a retry or conflict copy after a late conditional write result', async () => {
  const adapter = new BrowserPersonalPlans();
  const { plans } = stores(adapter);
  const record = await plans.createPersonal(value());
  const create = vi.spyOn(adapter, 'create');
  const write = vi.spyOn(adapter, 'write').mockImplementationOnce(async () => {
    plans.dispose();
    const content = JSON.stringify({ ...record.object, name: 'external' });
    return { status: 'conflict', snapshot: { ...record.snapshot, content, hash: 'external' } };
  });
  await expect(plans.update(record, { ...record.object, name: 'local' })).rejects.toThrow('已停用');
  expect(write).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
});

it('counts a unified event once while preserving independent workspace IDs', async () => {
  const { plans, workspace } = stores();
  await workspace.openWorkspace();
  const shared = await workspace.createObject(value());
  plans.personalId = workspace.workspace!.id;
  plans.personal = [shared];
  expect(plans.recordsFor('all')).toHaveLength(1);
  plans.personalId = 'another-space';
  expect(plans.recordsFor('all')).toHaveLength(2);
  workspace.dispose();
});
