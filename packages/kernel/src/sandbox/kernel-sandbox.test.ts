// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { DEFAULT_OBSERVE_MS } from '../kernel';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createKernel, KERNEL_ABI_VERSION, SANDBOX_HEARTBEAT,
  type KernelOptions, type ModuleContext, type ModuleVersion, type SandboxedModulePackage,
  type SandboxHost,
} from '../index';

type Kernel = ReturnType<typeof createKernel>;
const noPing = () => new Promise<void>(() => {});
const missesMs = SANDBOX_HEARTBEAT.misses * (SANDBOX_HEARTBEAT.intervalMs + SANDBOX_HEARTBEAT.timeoutMs);

function modulePackage(id = 'test.board', version = '1', root = true): SandboxedModulePackage {
  return {
    manifest: { id, version, abi: KERNEL_ABI_VERSION, origin: 'user', domain: 'sandboxed', surfaces: root ? ['root'] : [] },
    worker: `// release ${version}`,
    ...(root && { ui: { html: '<h1>Board</h1>', css: '', source: '' } }),
  };
}

async function staging(kernel: Kernel, pkg: SandboxedModulePackage) {
  const stage = await kernel.stage(pkg);
  if (!stage.ok) throw new Error(stage.error);
  return stage;
}

async function install(kernel: Kernel, pkg: SandboxedModulePackage) {
  const { draftId } = await staging(kernel, pkg);
  const applying = kernel.install(draftId);
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  return applying;
}

async function fixture(options: KernelOptions = {}) {
  const root = document.createElement('div');
  document.body.append(root);
  const instances: Array<{ host: SandboxHost; ping: ReturnType<typeof vi.fn<() => Promise<void>>>; terminate: ReturnType<typeof vi.fn> }> = [];
  const started = vi.fn((pkg: SandboxedModulePackage, host: SandboxHost) => {
    if (host.uiHost) host.uiHost.textContent = pkg.manifest.id;
    const ping = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    if (pkg.worker === 'stuck') ping.mockImplementation(noPing);
    const terminate = vi.fn();
    instances.push({ host, ping, terminate });
    return {
      ready: Promise.resolve(), call: async () => null, ping,
      probe: async () => host.uiHost ? { emptyRender: false, rootRect: { width: 800, height: 500 } } : undefined,
      terminate,
    };
  });
  const records = new Map<string, readonly ModuleVersion[]>();
  const save = vi.fn((id: string, versions: readonly ModuleVersion[]) => { records.set(id, versions); });
  const markers = new Set<string>();
  const setPending = vi.fn((id: string, pending: boolean) => {
    if (pending) markers.add(id);
    else markers.delete(id);
  });
  const approve = vi.fn().mockResolvedValue(true);
  const notice = vi.fn();
  const factoryCleanup = vi.fn();
  const read = vi.fn(() => 'file');
  const write = vi.fn(() => ({ ok: true }));
  const unmarked = vi.fn(() => 'effect');
  const kernel = createKernel({
    sandboxExecutor: { start: started },
    bootGuard: { read: () => [...markers], setPending },
    moduleStore: { ids: () => [...records.keys()], history: id => records.get(id) ?? [], save },
    approve, onNotice: notice, ...options,
  });
  kernel.attachRoot(root);
  await kernel.load({
    manifest: { id: 'factory', version: '1', abi: KERNEL_ABI_VERSION, origin: 'factory', domain: 'trusted',
      surfaces: ['root'], provides: ['files'] },
    activate(ctx: ModuleContext) {
      ctx.mount('root', host => { host.textContent = 'factory'; return factoryCleanup; });
      ctx.provide('files', { read, write, unmarked }, { reads: ['read'], writes: ['write'] });
    },
  });
  return { root, kernel, instances, started, records, save, markers, setPending, approve, notice, factoryCleanup, read, write, unmarked };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

it('enables optional factory seeds with approval and preserves user history on disable', async () => {
  vi.useFakeTimers();
  const user = modulePackage('test.optional', '2', false);
  const seed = { ...user, manifest: { ...user.manifest, version: '1', origin: 'factory' as const } };
  const { kernel, approve, started, save } = await fixture({ factorySeeds: [seed] });
  await kernel.restoreAfterBoot();
  expect(started).not.toHaveBeenCalled();
  const enabling = kernel.enableFactorySeed('test.optional');
  await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  expect(await enabling).toMatchObject({ ok: true, version: '1' });
  expect(approve).toHaveBeenCalledBefore(started);
  expect(await install(kernel, user)).toMatchObject({ ok: true, version: '2' });
  const reverting = kernel.rollback('test.optional');
  await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(3));
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  expect(await reverting).toMatchObject({ ok: true, version: '1' });
  await kernel.disableFactorySeed('test.optional');
  expect(save).toHaveBeenLastCalledWith('test.optional', [expect.objectContaining({ pkg: user })], 'disabled');
});

it('loads a user package through the executor only after approval and supervises its scope', async () => {
  vi.useFakeTimers();
  const { kernel, started, approve, instances, setPending } = await fixture();
  const loading = kernel.load(modulePackage());
  await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
  expect(approve).toHaveBeenCalledBefore(started);
  expect(setPending).toHaveBeenCalledExactlyOnceWith('test.board', true);
  expect(instances[0].host.uiHost?.closest('[inert]')).not.toBeNull();
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  await loading;
  expect(setPending).toHaveBeenLastCalledWith('test.board', false);
  expect(kernel.inspect().rootStack).toEqual(['factory', 'test.board']);
  await kernel.unload('test.board');
  expect(instances[0].terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('pushes root owners and restores mounted predecessors on exit', async () => {
  vi.useFakeTimers();
  const { kernel, root, factoryCleanup } = await fixture();
  const factory = root.firstElementChild;
  await install(kernel, modulePackage());
  await install(kernel, modulePackage('test.other'));
  expect(root.querySelector('[data-kernel-takeover="test.other"] button')?.textContent).toContain('Exit');
  expect(factory?.hasAttribute('inert')).toBe(true);
  expect(kernel.inspect().rootStack).toEqual(['factory', 'test.board', 'test.other']);
  await expect(kernel.exitTakeover()).resolves.toMatchObject({ id: 'test.other' });
  expect(root.querySelector('[data-kernel-takeover="test.board"]')?.hasAttribute('inert')).toBe(false);
  await expect(kernel.exitTakeover()).resolves.toMatchObject({ id: 'test.board' });
  expect(kernel.inspect().rootStack).toEqual(['factory']);
  expect(root.firstElementChild).toBe(factory);
  expect(factory?.hasAttribute('inert')).toBe(false);
  expect(factoryCleanup).not.toHaveBeenCalled();
});

it('returns a failed heartbeat for a candidate and leaves the known-good module mounted', async () => {
  vi.useFakeTimers();
  const { kernel, root, save, instances, markers } = await fixture();
  await install(kernel, modulePackage());
  const old = root.querySelector('[data-kernel-takeover="test.board"]');
  const draft = await staging(kernel, { ...modulePackage('test.board', '2'), worker: 'stuck' });
  const replacing = kernel.install(draft.draftId);
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS + SANDBOX_HEARTBEAT.timeoutMs);
  await expect(replacing).resolves.toEqual({ ok: false, phase: 'observe', error: 'Sandbox heartbeat timed out' });
  expect(save).toHaveBeenCalledOnce();
  expect(instances[1].terminate).toHaveBeenCalledOnce();
  expect(root.querySelector('[data-kernel-takeover="test.board"]')).toBe(old);
  expect(markers.size).toBe(0);
});

it('terminates an active worker after consecutive timeouts and exits takeover', async () => {
  vi.useFakeTimers();
  const { kernel, instances, notice, factoryCleanup } = await fixture();
  await install(kernel, modulePackage());
  const instance = instances[0];
  instance.ping.mockImplementation(noPing);
  await vi.advanceTimersByTimeAsync(missesMs - SANDBOX_HEARTBEAT.intervalMs - SANDBOX_HEARTBEAT.timeoutMs);
  expect(instance.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(SANDBOX_HEARTBEAT.intervalMs + SANDBOX_HEARTBEAT.timeoutMs);
  expect(instance.terminate).toHaveBeenCalledOnce();
  expect(kernel.inspect().rootStack).toEqual(['factory']);
  expect(factoryCleanup).not.toHaveBeenCalled();
  expect(notice).toHaveBeenCalledWith({ kind: 'sandbox-failure', id: 'test.board', message: 'Sandbox heartbeat timed out' });
});

it('permits declared reads and blocks all other methods until commit', async () => {
  vi.useFakeTimers();
  const { kernel, instances, write, unmarked } = await fixture();
  const pkg = modulePackage();
  const { draftId } = await staging(kernel, { ...pkg, manifest: { ...pkg.manifest, requires: [{ name: 'files' }] } });
  const applying = kernel.install(draftId);
  await vi.advanceTimersByTimeAsync(0);
  const call = (method: string) => instances[0].host.onCall({ kind: 'capability', name: 'files', method, args: [] });
  await expect(call('read')).resolves.toBe('file');
  for (const name of ['write', 'unmarked']) await expect(call(name)).resolves.toEqual({ ok: false, reason: 'staged' });
  expect(write).not.toHaveBeenCalled();
  expect(unmarked).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  expect(await applying).toMatchObject({ ok: true });
  await expect(call('write')).resolves.toEqual({ ok: true });
  await expect(call('unmarked')).resolves.toBe('effect');
});

it('skips execution on a boot with an interrupted activation and reports the module', async () => {
  const { root, kernel, started, notice, markers, setPending } = await fixture();
  markers.add('test.board');
  const original = root.firstElementChild;
  await kernel.restoreAfterBoot();
  expect(started).not.toHaveBeenCalled();
  expect(root.firstElementChild).toBe(original);
  expect(notice).toHaveBeenCalledWith(expect.objectContaining({ kind: 'boot-skip', id: 'test.board' }));
  expect(setPending).toHaveBeenCalledExactlyOnceWith('test.board', false);
});

it('keeps staging and denied approval out of the module store and live state', async () => {
  const { kernel, started, approve, save, setPending } = await fixture();
  const before = kernel.inspect();
  const { draftId } = await staging(kernel, modulePackage());
  approve.mockResolvedValue(false);
  await expect(kernel.install(draftId)).resolves.toMatchObject({ ok: false, phase: 'approval' });
  expect(kernel.inspect()).toEqual(before);
  expect(started).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(setPending).not.toHaveBeenCalled();
});

it('returns stage issues and never requests approval for a rejected package', async () => {
  const issue = { code: 'syntax', location: 'worker', message: 'Unexpected import' };
  const { kernel, approve, started } = await fixture({ stageCheck: () => ({ errors: [issue], warnings: [] }) });
  await expect(kernel.stage(modulePackage())).resolves.toMatchObject({ ok: false, phase: 'stage', report: { errors: [issue] } });
  expect(approve).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
});

it('only stores the last five healthy versions and rolls back with a fresh approval', async () => {
  vi.useFakeTimers();
  const { kernel, approve, records } = await fixture();
  for (let version = 1; version <= 6; version++) {
    expect(await install(kernel, modulePackage('test.board', String(version)))).toMatchObject({ ok: true });
  }
  expect(records.get('test.board')?.map(entry => entry.pkg.manifest.version)).toEqual(['6', '5', '4', '3', '2']);
  const rollingBack = kernel.rollback('test.board');
  await vi.waitFor(() => expect(approve).toHaveBeenCalledTimes(7));
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS);
  await expect(rollingBack).resolves.toMatchObject({ ok: true, version: '5' });
  expect(approve).toHaveBeenLastCalledWith(expect.objectContaining({
    operation: 'rollback', hash: expect.stringMatching(/^[0-9a-f]{64}$/), diff: expect.stringContaining('+// release 5'),
  }), undefined);
  expect(kernel.inspect().moduleHistory[0].versions[0].version).toBe('5');
});
