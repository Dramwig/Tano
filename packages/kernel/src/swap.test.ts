// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_OBSERVE_MS } from './kernel';
import { createKernel, KERNEL_ABI_VERSION, type KernelModule, type ModuleContext } from './index';

function versioned(version: string, activate: KernelModule['activate']): KernelModule {
  return {
    manifest: {
      id: 'example', version, abi: KERNEL_ABI_VERSION, origin: 'factory', domain: 'trusted',
      surfaces: ['root'], provides: ['search'],
    },
    activate,
  };
}

async function runningModule() {
  const kernel = createKernel();
  const root = document.createElement('div');
  document.body.append(root);
  kernel.attachRoot(root);
  const cleanup = vi.fn();
  let signal!: AbortSignal;
  const current = versioned('1.0.0', ctx => {
    signal = ctx.signal;
    ctx.provide('search', 'old provider');
    ctx.mount('root', host => {
      host.textContent = 'old DOM';
      return cleanup;
    });
  });
  current.snapshotState = vi.fn(() => ({ draft: 'old state' }));
  await kernel.load(current);
  return { kernel, root, oldMount: root.firstElementChild, cleanup, current, signal };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

it('allows a leaf module to veto replacement before its old scope is released', async () => {
  const { kernel, root, oldMount, cleanup, signal } = await runningModule();
  const veto = vi.fn(() => false);
  kernel.onBeforeDeactivate(veto);
  const next = versioned('2.0.0', ctx => {
    ctx.provide('search', 'new provider');
    ctx.mount('root', host => { host.textContent = 'candidate'; });
  });
  expect(await kernel.swap('example', next, { observeMs: 0 })).toMatchObject({ ok: false, phase: 'commit' });
  expect(veto).toHaveBeenCalledExactlyOnceWith(['example'], 'swap');
  expect(root.firstElementChild).toBe(oldMount);
  expect(signal.aborted).toBe(false);
  expect(cleanup).not.toHaveBeenCalled();
});

it('commits the candidate DOM and capabilities after migration and observation', async () => {
  vi.useFakeTimers();
  const { kernel, root, oldMount, cleanup, current, signal } = await runningModule();
  let readSearch!: () => string;
  await kernel.load({
    manifest: {
      id: 'consumer', version: '1', abi: KERNEL_ABI_VERSION, origin: 'factory', domain: 'trusted',
      requires: [{ name: 'search' }],
    },
    activate(ctx) { readSearch = () => ctx.capability<string>('search'); },
  });
  let newMount: HTMLElement | undefined;
  const next = versioned('2.0.0', ctx => {
    ctx.provide('search', 'new provider');
    ctx.mount('root', host => {
      expect(host.isConnected).toBe(true);
      expect(host.hasAttribute('inert')).toBe(true);
      expect(host.style.visibility).toBe('hidden');
      newMount = host;
      host.textContent = 'new DOM';
    });
  });
  next.migrate = vi.fn((previous: unknown, oldVersion: string) => {
    expect(root.firstElementChild).toBe(oldMount);
    expect(newMount?.textContent).toBe('new DOM');
    expect(readSearch()).toBe('old provider');
    expect(previous).toEqual({ draft: 'old state' });
    expect(oldVersion).toBe('1.0.0');
  });

  const swapping = kernel.swap('example', next, { observeMs: 25 });
  await vi.advanceTimersByTimeAsync(24);
  expect(root.firstElementChild).toBe(oldMount);
  expect(oldMount?.textContent).toBe('old DOM');
  expect(cleanup).not.toHaveBeenCalled();
  expect(readSearch()).toBe('old provider');
  expect(current.snapshotState).toHaveBeenCalledOnce();
  expect(next.migrate).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  await expect(swapping).resolves.toEqual({
    ok: true,
    migrated: true,
    dependents: [{ id: 'consumer', status: 'cold-restarted', migrated: false }],
  });

  expect(root.firstElementChild).toBe(newMount);
  expect(root.textContent).toBe('new DOM');
  expect(cleanup).toHaveBeenCalledOnce();
  expect(signal.aborted).toBe(true);
  expect(readSearch()).toBe('new provider');
  expect(kernel.inspect()).toMatchObject({
    modules: [
      { manifest: { version: '2.0.0' }, state: 'active' },
      { manifest: { id: 'consumer' }, state: 'active' },
    ],
    recentErrors: [],
    surfaces: { root: 'example' },
  });
});

it('rolls back throwing activation without changing the old module or DOM', async () => {
  const { kernel, root, oldMount, cleanup, signal } = await runningModule();
  const oldHtml = root.innerHTML;
  const discarded = vi.fn();
  const next = versioned('2.0.0', ctx => {
    ctx.mount('root', host => {
      host.textContent = 'broken DOM';
      return discarded;
    });
    throw new Error('bad activation');
  });
  await expect(kernel.swap('example', next, { observeMs: 0 })).resolves.toEqual({
    ok: false, phase: 'activate', error: 'bad activation',
  });
  expect(discarded).toHaveBeenCalledOnce();
  expect(cleanup).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  expect(root.firstElementChild).toBe(oldMount);
  expect(root.innerHTML).toBe(oldHtml);
  expect(kernel.inspect()).toMatchObject({
    modules: [{ manifest: { version: '1.0.0' }, state: 'active' }],
    capabilities: { search: 'example' },
    surfaces: { root: 'example' },
  });
});

it.each([
  ['error log', (ctx: ModuleContext) => ctx.log('error', 'candidate failed')],
  ['failure report', (ctx: ModuleContext) => ctx.reportFailure(new Error('candidate failed'))],
] as const)('rolls back a candidate on a scoped %s during the default observation window', async (_, report) => {
  vi.useFakeTimers();
  const { kernel, root, oldMount, cleanup } = await runningModule();
  const discarded = vi.fn();
  const next = versioned('2.0.0', ctx => {
    ctx.mount('root', () => discarded);
    const timer = setTimeout(() => report(ctx), DEFAULT_OBSERVE_MS - 1);
    ctx.onDispose(() => clearTimeout(timer));
  });
  const swapping = kernel.swap('example', next);
  await vi.advanceTimersByTimeAsync(DEFAULT_OBSERVE_MS - 1);
  expect(discarded).not.toHaveBeenCalled();
  expect(root.firstElementChild).toBe(oldMount);
  await vi.advanceTimersByTimeAsync(1);
  await expect(swapping).resolves.toEqual({
    ok: false, phase: 'observe', error: 'candidate failed',
  });
  expect(discarded).toHaveBeenCalledOnce();
  expect(cleanup).not.toHaveBeenCalled();
  expect(root.firstElementChild).toBe(oldMount);
  expect(kernel.inspect().recentErrors).toContainEqual({ moduleId: 'example', message: 'candidate failed' });
});

it('rolls back when migration throws or a declared surface never mounts', async () => {
  const { kernel, root, oldMount } = await runningModule();
  const next = versioned('2.0.0', () => {});
  next.migrate = () => { throw new Error('migration failed'); };
  await expect(kernel.swap('example', next, { observeMs: 0 })).resolves.toEqual({
    ok: false, phase: 'migrate', error: 'migration failed',
  });
  delete next.migrate;
  await expect(kernel.swap('example', next, { observeMs: 0 })).resolves.toEqual({
    ok: false, phase: 'observe', error: 'Candidate did not mount declared surface "root"',
  });
  expect(root.firstElementChild).toBe(oldMount);
});

it('revalidates staged declarations against other modules before committing', async () => {
  vi.useFakeTimers();
  const { kernel, root, oldMount } = await runningModule();
  const next = versioned('2.0.0', ctx => {
    ctx.mount('root', () => {});
    ctx.provide('extra', 1);
  });
  next.manifest = { ...next.manifest, provides: ['extra'] };
  const swapping = kernel.swap('example', next, { observeMs: 25 });
  await kernel.load({
    manifest: { ...next.manifest, id: 'provider', surfaces: [] },
    activate(ctx) { ctx.provide('extra', 2); },
  });
  await vi.advanceTimersByTimeAsync(25);
  await expect(swapping).resolves.toEqual({
    ok: false, phase: 'commit', error: 'Capability "extra" is already provided by provider',
  });
  expect(root.firstElementChild).toBe(oldMount);
  expect(kernel.inspect().capabilities).toEqual({ search: 'example', extra: 'provider' });
});

it('cancels an observing candidate when its module is unloaded', async () => {
  vi.useFakeTimers();
  const { kernel, root, cleanup } = await runningModule();
  const discarded = vi.fn();
  const swapping = kernel.swap('example', versioned('2.0.0', ctx => {
    ctx.mount('root', () => discarded);
  }));
  await vi.advanceTimersByTimeAsync(0);
  await kernel.unload('example');
  await expect(swapping).resolves.toMatchObject({ ok: false, phase: 'observe' });
  expect(vi.getTimerCount()).toBe(0);
  expect(discarded).toHaveBeenCalledOnce();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(root.childNodes).toHaveLength(0);
  expect(kernel.inspect().modules[0].state).toBe('disposed');
});

it('reports a cold start and withdraws resources omitted by the replacement', async () => {
  const { kernel, root } = await runningModule();
  const next = versioned('2.0.0', () => {});
  next.manifest = { ...next.manifest, surfaces: [], provides: [] };
  await expect(kernel.swap('example', next, { observeMs: 0 })).resolves.toEqual({ ok: true, migrated: false });
  expect(root.childNodes).toHaveLength(0);
  expect(kernel.inspect()).toMatchObject({ capabilities: {}, surfaces: {} });
});
