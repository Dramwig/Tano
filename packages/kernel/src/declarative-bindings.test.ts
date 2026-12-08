// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { DEFAULT_OBSERVE_MS } from './kernel';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createKernel, KERNEL_ABI_VERSION,
  type ModuleApproval, type ModuleVersion, type SandboxedModulePackage,
} from './index';

const id = 'test.declarative';
const owner = 'test.binding-provider';
const names = ['fixture.first', 'fixture.second'] as const;
const issue = { code: 'fixture-label', location: 'label', message: 'Use a nonempty label' };

function pkg(version = '1', label = 'first') {
  return {
    manifest: {
      id, version, abi: KERNEL_ABI_VERSION, origin: 'user', domain: 'sandboxed',
      requires: names.map(name => ({ name, config: { label } })),
    },
    worker: '// fixture ' + version,
  } satisfies SandboxedModulePackage;
}

async function fixture() {
  vi.useFakeTimers();
  const active = new Map<string, string[]>();
  const trace: string[] = [];
  const history = new Map<string, readonly ModuleVersion[]>();
  const approve = vi.fn(async (_: ModuleApproval) => true);
  const start = vi.fn(() => ({
    ready: Promise.resolve(),
    call: async () => null,
    ping: async () => {},
    probe: async () => undefined,
    terminate() {},
  }));
  const save = vi.fn((id: string, versions: readonly ModuleVersion[]) => { history.set(id, versions); });
  const stageCheck = vi.fn(() => ({ errors: [], warnings: [{ code: 'fixture-warning', location: 'worker', message: 'Existing warning' }] }));
  const kernel = createKernel({
    sandboxExecutor: { start },
    bootGuard: { read: () => [], setPending() {} },
    moduleStore: { ids: () => [...history.keys()], history: id => history.get(id) ?? [], save },
    approve, stageCheck,
  });
  await kernel.load({
    manifest: { id: owner, version: '1', abi: KERNEL_ABI_VERSION, origin: 'factory', domain: 'trusted', provides: names },
    activate(ctx) {
      for (const name of names) {
        ctx.provide(name, {}, { binding: {
          validate(config) {
            const { label } = config as { label: string };
            return { errors: label ? [] : [issue], warnings: [] };
          },
          describe(config) { return [name + ': ' + (config as { label: string }).label]; },
          bind(moduleId, config) {
            expect(moduleId).toBe(id);
            const { label } = config as { label: string };
            trace.push('bind ' + name + ' ' + label);
            if (name === names[1] && label === 'reject') throw new Error('Fixture bind failed');
            const versions = active.get(name) ?? [];
            active.set(name, [...versions, label]);
            return () => {
              trace.push('withdraw ' + name + ' ' + label);
              active.set(name, (active.get(name) ?? []).filter(value => value !== label));
            };
          },
        } });
      }
    },
  });
  async function prepare(candidate = pkg()) {
    const draft = await kernel.stage(candidate);
    if (!draft.ok) throw new Error(draft.error);
    return draft;
  }
  async function install(candidate = pkg()) {
    const { draftId } = await prepare(candidate);
    const installing = kernel.install(draftId);
    await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
    return installing;
  }
  return { kernel, active, trace, approve, save, history, start, prepare, install };
}

afterEach(() => vi.useRealTimers());

it('rejects configs exceeding the UTF-8 byte budget before starting or approving a package', async () => {
  const { kernel, approve, start } = await fixture();
  const candidate = pkg('1', '汉'.repeat(30_000));
  const result = await kernel.stage(candidate);
  expect(result).toMatchObject({ ok: false, phase: 'stage' });
  expect(approve).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it('merges provider validation with preflight and rejects configured missing providers', async () => {
  const { kernel, approve, start } = await fixture();
  const candidate = pkg('1', '');
  const result = await kernel.stage(candidate);
  expect(result).toMatchObject({ ok: false, phase: 'stage', report: {
    errors: expect.arrayContaining([expect.objectContaining({ code: issue.code, message: issue.message })]),
    warnings: [expect.objectContaining({ code: 'fixture-warning' })],
  } });
  const missing = { ...candidate, manifest: { ...candidate.manifest, requires: [{ name: 'fixture.missing', optional: true, config: { label: 'present' } }] } };
  await expect(kernel.stage(missing)).resolves.toMatchObject({ ok: false, phase: 'stage' });
  expect(approve).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it('describes binds for approval but waits for commit before publishing them', async () => {
  const { kernel, active, trace, approve, prepare, start } = await fixture();
  const { draftId } = await prepare();
  expect(trace).toEqual([]);
  const installing = kernel.install(draftId);
  await vi.advanceTimersByTimeAsync(0);
  expect(start).toHaveBeenCalledOnce();
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({ bindings: ['fixture.first: first', 'fixture.second: first'] }), undefined);
  expect(trace).toEqual([]);
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  await expect(installing).resolves.toMatchObject({ ok: true });
  expect(trace).toEqual(['bind fixture.first first', 'bind fixture.second first']);
  expect(active.get(names[0])).toEqual(['first']);
  expect(kernel.inspect().bindings).toEqual(names.map(capability => ({ moduleId: id, capability })));
  await kernel.unload(id);
  expect(active.get(names[0])).toEqual([]);
  expect(active.get(names[1])).toEqual([]);
  expect(kernel.inspect().bindings).toEqual([]);
});

it('rolls back partial binds when replacement fails and never removes the previous bindings', async () => {
  const { kernel, active, trace, save, history, install } = await fixture();
  await expect(install()).resolves.toMatchObject({ ok: true });
  trace.length = 0;
  await expect(install(pkg('2', 'reject'))).resolves.toMatchObject({ ok: false, phase: 'commit' });
  expect(trace).toEqual(['bind fixture.first reject', 'bind fixture.second reject', 'withdraw fixture.first reject']);
  expect(active.get(names[0])).toEqual(['first']);
  expect(active.get(names[1])).toEqual(['first']);
  expect(save).toHaveBeenCalledOnce();
  expect(history.get(id)?.[0]?.pkg.manifest.version).toBe('1');
  await kernel.unload(id);
});

it('binds all replacements before withdrawing old versions', async () => {
  const { kernel, active, trace, install } = await fixture();
  await expect(install()).resolves.toMatchObject({ ok: true });
  trace.length = 0;
  await expect(install(pkg('2', 'updated'))).resolves.toMatchObject({ ok: true });
  expect(trace.slice(0, 2)).toEqual(['bind fixture.first updated', 'bind fixture.second updated']);
  expect(trace.slice(2)).toEqual(expect.arrayContaining(['withdraw fixture.first first', 'withdraw fixture.second first']));
  expect(active.get(names[0])).toEqual(['updated']);
  expect(active.get(names[1])).toEqual(['updated']);
  await kernel.unload(id);
});

it('rejects stale preflight before presenting approval and withdraws bindings with their provider', async () => {
  const { kernel, install, prepare, approve, active } = await fixture();
  await expect(install()).resolves.toMatchObject({ ok: true });
  const stale = await prepare(pkg('2', 'updated'));
  await kernel.unload(owner);
  expect(kernel.inspect().bindings).toEqual([]);
  expect(active.get(names[0])).toEqual([]);
  expect(active.get(names[1])).toEqual([]);
  await expect(kernel.install(stale.draftId)).resolves.toMatchObject({ ok: false, phase: 'stage' });
  expect(approve).toHaveBeenCalledOnce();
  await kernel.unload(id);
});

it('rejects non-JSON data and detaches valid staged config from caller mutations', async () => {
  const { kernel, prepare, approve } = await fixture();
  const cyclic = { label: 'cycle', value: {} };
  cyclic.value = cyclic;
  for (const config of [cyclic, { label: 'date', value: new Date(0) }, { label: 'bad number', value: Infinity }]) {
    const candidate = pkg();
    await expect(kernel.stage({ ...candidate, manifest: {
      ...candidate.manifest, requires: [{ name: names[0], config }],
    } })).resolves.toMatchObject({ ok: false, phase: 'stage' });
  }
  const candidate = pkg();
  const draft = await prepare(candidate);
  candidate.manifest.requires[0]!.config.label = 'changed after stage';
  const installing = kernel.install(draft.draftId);
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  await expect(installing).resolves.toMatchObject({ ok: true });
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({
    bindings: ['fixture.first: first', 'fixture.second: first'],
  }), undefined);
  await kernel.unload(id);
});
