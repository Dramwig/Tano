// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { createPinia } from 'pinia';
import * as approval from './approval';
import { createCompositionSession } from './session';
import { createKernelRepository } from '@tano.page/kernel/dom';
import type { DistroManifest } from '../kernel-host/factory/distro-manifest-schema';
import {
  createBrowserProfileBackend, createProfileStore, readUpgradeSnapshot, type ProfileHost,
  type CompositionSelection, type BrowserProfileServices,
} from './index';

const product: DistroManifest = {
  manifestVersion: 1, id: 'test', name: 'test', version: '0.22.1', shell: ['shell'],
  modules: [
    { id: 'editor' }, { id: 'optional', enabledByDefault: false },
    { id: 'development', feature: 'test' }, { id: 'desktop', platforms: ['desktop'] },
    { id: 'sandbox', domain: 'sandboxed', sandboxLoader: {
      format: 'kernel-sandbox', lockedDigest: () => undefined,
      load: async () => { throw new Error('Never load during migration'); },
    } },
  ],
};
const context = { platform: 'web', isFeatureEnabled: () => false } as const;
const selection: CompositionSelection = { version: 1, distroId: 'test', suites: [], modules: { editor: true } };
const create = { op: 'create', id: 'new', name: '新档案', selection } as const;

function fixture() {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() { return map.size; },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => map.get(key) ?? null,
    setItem: (key, text) => { map.set(key, text); },
    removeItem: key => { map.delete(key); },
    clear: () => map.clear(),
  };
  let tail = Promise.resolve();
  const services: BrowserProfileServices = {
    storage, events: new EventTarget() as Window,
    locks: { request(_id: string, fn: () => Promise<unknown>) {
      const result = tail.then(fn);
      tail = result.then(() => undefined, () => undefined);
      return result;
    } } as BrowserProfileServices['locks'],
  };
  const backend = createBrowserProfileBackend(product.id, services);
  const store = createProfileStore(product.id, backend);
  const host: ProfileHost = {
    inspect: () => ({ product, context, manifestDigest: 'a'.repeat(64) }),
    prepare: vi.fn(async () => true), activate: vi.fn(async () => {}), restore: vi.fn(async () => {}),
  };
  return { storage, services, backend, store, host, map };
}

it('preserves an external session warning across queued invalidations and lets the user retry the latest revision', async () => {
  const { store, host } = fixture();
  const session = await createCompositionSession(product, context, [], store, 'test');
  let notify!: () => void;
  vi.spyOn(store, 'subscribe').mockImplementation(fn => { notify = fn; return () => {}; });
  const detach = session.bind(createPinia(), {
    list: () => [], load: vi.fn(), unload: vi.fn(),
    async startSwitch(target) {
      if (!target.resolved.includes('editor')) return;
      session.onRollback(async () => { throw Error('请手动重新连接'); });
      notify();
      throw Error('activation failed');
    },
  });
  try {
    await vi.waitFor(() => expect(session.busy.value).toBe(false));
    expect(await store.commit(await store.preview(create, host), host)).toBe('committed');
    notify();
    await vi.waitFor(() => expect(session.pendingRefresh.value).toBe(true));
    const update = { op: 'update', id: 'new', selection: { ...selection, modules: { editor: false } } } as const;
    expect(await store.commit(await store.preview(update, host), host)).toBe('committed');
    notify();
    expect(session.error.value).toContain('请手动重新连接');
    expect(session.revision).toBeNull();
    await session.retryRefresh();
    expect(session.revision?.document.revision).toBe(2);
    expect(session.pendingRefresh.value).toBe(false);
    expect(session.error.value).toBe('');
  } finally { detach(); }
});

it('distinguishes fresh, empty preference, manual, legacy session and disabled-seed states', () => {
  const { storage } = fixture();
  const trusted = 'tano.distro.trusted-modules.v1';
  expect(readUpgradeSnapshot(product, context, storage)).toBeUndefined();
  const defaults = { editor: true, optional: false, sandbox: true };
  expect(readUpgradeSnapshot(product, context, storage, { hasSession: true })).toEqual(defaults);
  storage.setItem(trusted, '{}');
  expect(readUpgradeSnapshot(product, context, storage)).toEqual(defaults);
  storage.setItem(trusted, '{"sandbox":false}');
  expect(readUpgradeSnapshot(product, context, storage)).toEqual({ ...defaults, sandbox: false });
  expect(readUpgradeSnapshot(product, context, storage, { sandboxStates: { sandbox: { enabled: true } } }))
    .toEqual(defaults);
  storage.setItem(trusted, '{"editor":false,"optional":true,"sandbox":true}');
  createKernelRepository(storage).moduleStore.save('sandbox', [], 'disabled');
  const history = storage.getItem('tano.kernel.modules.v1');
  expect(readUpgradeSnapshot(product, context, storage, { sandboxStates: { sandbox: { enabled: true } } }))
    .toEqual({ editor: false, optional: true, sandbox: false });
  expect(storage.getItem('tano.kernel.modules.v1')).toBe(history);
  storage.setItem(trusted, 'null');
  expect(() => readUpgradeSnapshot(product, context, storage)).toThrow();
});

it('publishes migration only after verified storage and retries without reapplying changed old preferences', async () => {
  const { store, backend } = fixture();
  const snapshot = { editor: true, sandbox: false };
  expect(await store.initialize()).toBeNull();
  vi.spyOn(backend, 'read').mockResolvedValueOnce('damaged');
  await expect(store.initialize(snapshot)).rejects.toThrow(/damaged/);
  expect(await store.read()).toBeNull();
  vi.spyOn(backend, 'publish').mockRejectedValueOnce(new Error('power loss'));
  await expect(store.initialize(snapshot)).rejects.toThrow(/power loss/);
  expect(await store.read()).toBeNull();
  const current = await store.initialize(snapshot);
  expect(current?.current.upgradeSnapshot).toEqual(snapshot);
  expect(await store.initialize({ editor: false })).toEqual(current);
});

it('never reports a concurrent first publication as a successful explicit review', async () => {
  const { store } = fixture();
  const winner = await store.initialize({ editor: true }, true, { reviewed: true, verifySource() {} });
  await expect(store.initialize({ editor: false }, true, { reviewed: true, verifySource() {} })).rejects.toThrow(/changed/);
  expect(await store.read()).toEqual(winner);
  expect(await store.initialize({ editor: false }, true)).toEqual(winner);
});

it('checks the reviewed legacy state after staging and rejects lost publication races', async () => {
  const { store, backend } = fixture();
  const publish = vi.spyOn(backend, 'publish');
  await expect(store.initialize({ editor: true }, true, { reviewed: true, verifySource() { throw new Error('stale'); } })).rejects.toThrow('stale');
  expect(publish).not.toHaveBeenCalled();
  expect(await store.read()).toBeNull();
  publish.mockResolvedValueOnce(false);
  await expect(store.initialize({ editor: false }, true, { reviewed: true, verifySource() {} })).rejects.toThrow(/changed/);
  expect(await store.read()).toBeNull();
  expect(await store.conflicts()).toHaveLength(1);
  expect((await store.initialize({ editor: true }, true, { reviewed: true, verifySource() {} }))?.current.upgradeSnapshot).toEqual({ editor: true });
});

it('checks automatic upgrade inputs again after the final browser digest', async () => {
  const { store } = fixture();
  const verifySource = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => {
    throw new Error('changed after staging');
  });
  await expect(store.initialize({ editor: true }, true, { reviewed: false, verifySource }))
    .rejects.toThrow(/changed after staging/);
  expect(await store.read()).toBeNull();
  const winner = await store.initialize({ editor: false }, true);
  expect(await store.initialize({ editor: true }, true, { reviewed: false, verifySource })).toEqual(winner);
  expect(verifySource).toHaveBeenCalledTimes(2);
});

it('keeps both concurrent versions, rejects replay, and never activates a stale proposal', async () => {
  const { store, services, host } = fixture();
  const second = createProfileStore(product.id, createBrowserProfileBackend(product.id, services));
  const a = await store.preview(create, host);
  const b = await second.preview({ ...create, id: 'other' }, host);
  expect(await Promise.all([store.commit(a, host), second.commit(b, host)])).toEqual(['committed', 'conflict']);
  expect(host.activate).toHaveBeenCalledTimes(1);
  expect(await store.read()).toEqual(a.target);
  expect(await store.conflicts()).toEqual([b.target.hash]);
  expect(await second.read(b.target.hash)).toEqual(b.target);
  await expect(second.commit(b, host)).rejects.toThrow(/consumed/);
  await expect(store.preview({ op: 'rollback', hash: b.target.hash }, host)).rejects.toThrow(/committed/);
});

it('restores when an installation revision changes during activation without changing the visible set', async () => {
  const { store, host } = fixture();
  const original = await store.initialize({ editor: true });
  let revision = 'first';
  host.readInstallations = vi.fn(async () => ({ revision, records: [] }));
  const ticket = await store.preview(create, host);
  expect(ticket.installationDigest).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(ticket.target.document)).not.toContain('installationDigest');
  host.activate = vi.fn(async () => { revision = 'second'; });
  expect(await store.commit(ticket, host)).toBe('stale');
  expect(host.readInstallations).toHaveBeenCalledTimes(3);
  expect(host.restore).toHaveBeenCalledWith(original);
  expect(await store.read()).toEqual(original);
});

it('revalidates manifest and approval context, rolls back failed activation or publication', async () => {
  const { store, backend, host } = fixture();
  const original = await store.initialize({ editor: true });
  const preview = () => store.preview(create, host);
  expect(await store.commit(await preview(), { ...host, prepare: async () => false })).toBe('cancelled');
  const stale = { ...host, inspect: () => ({ ...host.inspect(), manifestDigest: 'b'.repeat(64) }) };
  expect(await store.commit(await preview(), stale)).toBe('stale');
  const changed = { ...host, inspect: () => ({ ...host.inspect(), context: { ...context, denied: ['editor'] } }) };
  expect(await store.commit(await preview(), changed)).toBe('stale');
  expect(host.activate).not.toHaveBeenCalled();
  vi.mocked(host.activate).mockRejectedValueOnce(new Error('failed activation'));
  await expect(store.commit(await preview(), host)).rejects.toThrow(/failed activation/);
  vi.spyOn(backend, 'publish').mockRejectedValueOnce(new Error('quota'));
  await expect(store.commit(await preview(), host)).rejects.toThrow(/quota/);
  expect(host.restore).toHaveBeenCalledTimes(2);
  expect(host.restore).toHaveBeenCalledWith(original);
  expect(await store.read()).toEqual(original);
});

it('supports create, copy, rename, adoption, switch and whole revision rollback without grants', async () => {
  const { store, host } = fixture();
  const base = (await store.initialize({ editor: false }))!;
  const apply = async (change: Parameters<typeof store.preview>[0]) => {
    const ticket = await store.preview(change, host);
    expect(await store.commit(ticket, host)).toBe('committed');
    return (await store.read())!;
  };
  await apply(create);
  expect((await apply({ op: 'copy', from: 'new', id: 'copy', name: '副本' })).current.selection).toEqual(selection);
  expect((await apply({ op: 'rename', id: 'copy', name: '改名' })).current.name).toBe('改名');
  await apply({ op: 'switch', id: 'upgrade' });
  expect((await apply({ op: 'update', id: 'upgrade', selection, adoptSuites: true })).current.upgradeSnapshot)
    .toBeUndefined();
  const rollback = await apply({ op: 'rollback', hash: base.hash });
  expect(rollback.current).toEqual(base.current);
  expect(rollback.document.profiles).toHaveLength(1);
  expect(rollback.document.revision).toBe(7);
  expect(JSON.stringify(rollback)).not.toContain('permissions');
});

it('never applies a D11 preview after an approved installation changed version', async () => {
  const { store, host } = fixture();
  let digest = 'a'.repeat(64);
  const installed = { ...host, inspect: () => ({
    ...host.inspect(), context: {
      ...context, installations: [{ id: 'board', version: '1', digest, enabled: true }],
    },
  }) };
  const ticket = await store.preview({ ...create, selection: { ...selection, modules: { board: false } } }, installed);
  expect(ticket.composition.installations[0]).toMatchObject({ id: 'board', enabled: true, preference: false });
  digest = 'b'.repeat(64);
  expect(await store.commit(ticket, installed)).toBe('stale');
  expect(host.activate).not.toHaveBeenCalled();
  expect(await store.read()).toBeNull();
});

it('does not prompt again for an already inactive sandbox when restoring a failed switch', async () => {
  const { store, host } = fixture();
  await store.initialize({ sandbox: true, editor: false });
  const session = await createCompositionSession(product, context, [], store, 'test');
  let notify!: () => void;
  vi.spyOn(store, 'subscribe').mockImplementation(fn => { notify = fn; return () => {}; });
  const load = vi.fn(async (id: string) => { if (id === 'sandbox') throw Error('approval declined'); });
  const undo = vi.fn(async () => {});
  const detach = session.bind(createPinia(), {
    list: () => [], load, unload: vi.fn(),
    async startSwitch(target) {
      if (target.resolved.includes('editor')) session.onRollback(undo);
    },
  });
  try {
    await vi.waitFor(() => expect(session.busy.value).toBe(false));
    expect(session.enabled).toContain('sandbox');
    const next = { ...create, selection: { ...selection, modules: { sandbox: true, editor: true } } };
    expect(await store.commit(await store.preview(next, host), host)).toBe('committed');
    notify();
    await vi.waitFor(() => expect(session.pendingRefresh.value).toBe(true));
    expect(session.error.value).toContain('approval declined');
    expect(load.mock.calls.filter(([id]) => id === 'sandbox')).toHaveLength(1);
    expect(undo).toHaveBeenCalledTimes(1);
  } finally { detach(); }
});

it('does not restore or request approval when new work prevents activation after preparation', async () => {
  const { store } = fixture();
  const previous = await store.initialize({ sandbox: true, editor: false });
  const session = await createCompositionSession(product, context, [], store, 'test');
  const load = vi.fn(async (_id: string) => {});
  const startSwitch = vi.fn(async () => {});
  const detach = session.bind(createPinia(), {
    list: () => [], load, unload: vi.fn(), startSwitch,
    async beforeSwitch() {
      session.trackWork('editor', () => true);
      return true;
    },
  });
  const confirm = vi.spyOn(approval, 'confirmProfileChange').mockResolvedValue(true);
  try {
    await vi.waitFor(() => expect(session.busy.value).toBe(false));
    await expect(session.apply(create, 'test')).rejects.toThrow('请等待运行任务结束');
    expect(confirm).toHaveBeenCalledOnce();
    expect(startSwitch).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(await store.read()).toEqual(previous);
  } finally { confirm.mockRestore(); detach(); }
});
