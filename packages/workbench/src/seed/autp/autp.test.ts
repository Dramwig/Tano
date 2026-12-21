// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, type ModuleVersion, type SandboxedModulePackage, type SandboxHost } from '@tano.page/kernel';
import { expect, it, vi } from 'vitest';
import { createSeedAutp, SEED_AUTP } from './index';

function pkg(id: string, version = '1'): SandboxedModulePackage {
  return {
    manifest: {
      id, abi: 1, version, origin: 'user', domain: 'sandboxed',
      requires: [
        { name: 'workbench.views', config: { views: [{ id: 'main', label: 'test' }] }, optional: true },
        { name: SEED_AUTP, config: {}, optional: true },
      ],
    },
    worker: '// test ' + id,
    ui: { html: '<button>test</button>', css: '', source: '' },
  };
}

const nodes = [{ id: 'add', label: '新增', kind: 'button', actions: ['press'] }];
const approved = { access: 'write' as const, allowConfirmed: true };

async function fixture() {
  const { host, provide, wrapExecutor } = createSeedAutp();
  const history = new Map<string, readonly ModuleVersion[]>();
  const approve = vi.fn(async () => true);
  const staged: unknown[] = [];
  const channels = new Map<string, SandboxHost>();
  const emit = vi.fn((_owner: string, _name: string, _payload: unknown) => {});
  const kernel = createKernel({
    sandboxExecutor: wrapExecutor({
      start(pkg, channel) {
        channels.set(pkg.manifest.id, channel);
        const ready = channel.onCall({ kind: 'capability', name: SEED_AUTP, method: 'publish', args: [nodes] })
          .then(value => { staged.push(value); });
        return {
          ready, call: async () => null, ping: async () => {},
          probe: async () => ({ emptyRender: false, rootRect: { width: 120, height: 40 } }),
          terminate() {}, emitEvent: (name, payload) => emit(pkg.manifest.id, name, payload),
        };
      },
    }),
    bootGuard: { read: () => [], setPending() {} },
    sandboxObserveMs: 0,
    moduleStore: { ids: () => [...history.keys()], history: id => history.get(id) ?? [], save(id, versions) { history.set(id, versions); } },
    approve, stageCheck: () => ({ errors: [], warnings: [] }),
  });
  await kernel.load({
    manifest: { id: 'seed.shell', version: '1', abi: 1, origin: 'factory', domain: 'trusted', provides: ['workbench.views', SEED_AUTP] },
    activate(ctx) {
      ctx.provide('workbench.views', {}, { binding: { validate() {}, describe: () => ['test'], bind: () => () => {} } });
      provide(ctx);
    },
  });
  function api(owner: string) {
    const channel = channels.get(owner)!;
    const invoke = (method: string, ...args: unknown[]) => channel.onCall({ kind: 'capability', name: SEED_AUTP, method, args });
    return {
      publish: (tree: unknown) => invoke('publish', tree),
      finish: (id: string, accepted: boolean) => invoke('finish', id, accepted),
    };
  }
  async function install(candidate: SandboxedModulePackage) {
    const stage = await kernel.stage(candidate);
    if (!stage.ok) throw new Error(stage.error);
    return kernel.install(stage.draftId);
  }
  return { host, kernel, approve, staged, api, emit, install };
}

it('installs only approved projections and dispatches a confirmed action to one live generation', async () => {
  const { host, kernel, approve, staged, api, emit, install } = await fixture();
  approve.mockResolvedValueOnce(false);
  expect((await install(pkg('test.one'))).ok).toBe(false);
  expect(emit).not.toHaveBeenCalled();
  expect((await host.query({ kind: 'plugin_tab' })).totalMatched).toBe(0);
  for (const id of ['test.one', 'test.two']) {
    expect(await install(pkg(id))).toMatchObject({ ok: true });
    expect(emit).toHaveBeenCalledWith(id, 'autp.ready', {});
    await api(id).publish(nodes);
  }
  expect(staged).toHaveLength(2);
  for (const result of staged) expect(result).toEqual({ ok: false, reason: 'staged' });
  const snapshot = await host.query({ kind: 'plugin:button' });
  expect(snapshot.matches.map(n => [n.id, n.untrustedSource])).toEqual([
    ['seed:test.one:add', 'test.one'], ['seed:test.two:add', 'test.two'],
  ]);
  const act = { nodeId: 'seed:test.one:add', action: 'press', expectedRevision: snapshot.revision, args: { value: 'new' } };
  expect(await host.act(act, { access: 'read', allowConfirmed: true })).toMatchObject({ code: 'access_denied' });
  expect(await host.act(act, { access: 'write' })).toMatchObject({ code: 'confirmation_required' });
  expect(await host.act({ ...act, args: { value: 3 } }, approved)).toMatchObject({ code: 'invalid_args' });
  emit.mockClear();
  const result = host.act(act, approved);
  await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(1));
  const [owner, event, data] = emit.mock.calls[0];
  expect([owner, event]).toEqual(['test.one', 'autp.action']);
  expect(data).toMatchObject({ nodeId: 'add', action: 'press', args: { value: 'new' } });
  const requestId = (data as { requestId: string }).requestId;
  await expect(api('test.two').finish(requestId, true)).rejects.toThrow();
  const original = api('test.one');
  await original.publish([{ id: 'new', kind: 'item', label: '已添加', state: { done: false } }]);
  await original.finish(requestId, true);
  expect(await result).toMatchObject({ ok: true });
  expect(await host.act(act, approved)).toMatchObject({ code: 'stale_revision' });
  expect((await host.query({ labelContains: '已添加' })).totalMatched).toBe(1);
  await expect(original.finish(requestId, true)).rejects.toThrow();
  expect((await install(pkg('test.one', '2'))).ok).toBe(true);
  await expect(original.publish(nodes)).rejects.toThrow();
  expect((await host.query({ labelContains: '已添加' })).totalMatched).toBe(0);
  await kernel.unload('test.one');
  await kernel.unload('test.two');
  expect((await host.query({ kind: 'plugin_tab' })).totalMatched).toBe(0);
});

it('rejects escalation, forged node IDs, deep trees, excessive message size and publication floods', async () => {
  const { host, kernel, api, install } = await fixture();
  const bad = pkg('test.invalid');
  const manifest = { ...bad.manifest, requires: [{ name: SEED_AUTP, optional: true, config: { allowed: true } }] };
  expect((await kernel.stage({ ...bad, manifest })).ok).toBe(false);
  expect((await install(pkg('test.one'))).ok).toBe(true);
  const { publish } = api('test.one');
  let nested = nodes as unknown[];
  for (let i = 0; i < 7; i++) nested = [{ id: 'nest' + i, kind: 'item', children: nested }];
  for (const invalid of [
    [...nodes, ...nodes], [{ ...nodes[0], id: 'other:add' }], [{ ...nodes[0], untrustedSource: 'host' }],
    [{ ...nodes[0], actions: [{ name: 'press', risk: 'read' }] }], [{ ...nodes[0], label: 'x'.repeat(33000) }],
    nested, Array.from({ length: 101 }, (_, i) => ({ id: 'item' + i, kind: 'item' })),
  ]) await expect(publish(invalid)).rejects.toThrow();
  expect((await host.query({ kind: 'plugin:button' })).totalMatched).toBe(0);
  for (let i = 0; i < 23; i++) await publish(nodes);
  await expect(publish([])).rejects.toThrow(/过快/);
  await kernel.unload('test.one');
});

it('aborts pending actions on unload and does not replay on timeout', async () => {
  const { host, kernel, api, emit, install } = await fixture();
  expect((await install(pkg('test.one'))).ok).toBe(true);
  await api('test.one').publish(nodes);
  emit.mockClear();
  const act = { nodeId: 'seed:test.one:add', action: 'press', expectedRevision: host.getRevision() };
  vi.useFakeTimers();
  try {
    const expired = host.act(act, approved);
    await vi.advanceTimersByTimeAsync(3001);
    expect(await expired).toMatchObject({ ok: false, code: 'provider_error' });
    expect(emit).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
  const pending = host.act(act, approved);
  await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
  await kernel.unload('test.one');
  expect(await pending).toMatchObject({ ok: false, code: 'provider_error' });
  expect((await host.query({ hasAction: 'press' })).totalMatched).toBe(0);
});
