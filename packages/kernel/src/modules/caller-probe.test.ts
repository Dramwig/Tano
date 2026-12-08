// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';
import { createKernel, SANDBOX_LIMITS, type CapabilityCaller, type KernelModule, type StageReport } from '../index';

afterEach(() => vi.useRealTimers());

async function setup(probe: (id: string) => Promise<StageReport | void>) {
  vi.useFakeTimers();
  const kernel = createKernel();
  const calls: string[] = [];
  const factory = vi.fn((caller: CapabilityCaller) => ({
    read: () => caller.phase,
    write: () => calls.push(caller.manifest.id),
  }));
  const manifest = { abi: 1, origin: 'factory', domain: 'trusted', version: '1' } as const;
  await kernel.load({
    manifest: { ...manifest, id: 'test.provider', provides: ['test.handle'] },
    activate(ctx) {
      ctx.provide('test.handle', { forCaller: factory }, {
        reads: ['read'], writes: ['write'],
        binding: { validate() {}, describe: () => [], bind: () => () => {}, probe },
      });
    },
  });
  type Handle = { read(): string; write(): unknown };
  let handle!: Handle;
  function consumer(id: string, configured = true): KernelModule {
    return {
      manifest: { ...manifest, id, requires: [{ name: 'test.handle', ...(configured && { config: {} }) }] },
      activate(ctx) {
        handle = ctx.capability<Handle>('test.handle');
        expect(ctx.capability<Handle>('test.handle').read()).toBe(handle.read());
        if (handle.read() === 'candidate') expect(handle.write()).toEqual({ ok: false, reason: 'staged' });
      },
    };
  }
  await kernel.load(consumer('test.one'));
  await kernel.load(consumer('test.two'));
  return { kernel, consumer, calls, factory, handle: () => handle };
}

it('allocates one handle per scope, stages writes, and publishes the same implementation', async () => {
  const probe = vi.fn(async () => {});
  const f = await setup(probe);
  expect(f.factory).toHaveBeenCalledTimes(2);
  const result = await f.kernel.swap('test.one', f.consumer('test.one'), { observeMs: 0 });
  expect(result.ok).toBe(true);
  expect(probe).toHaveBeenCalledOnce();
  expect(f.factory).toHaveBeenCalledTimes(3);
  expect(f.calls).toEqual([]);
  expect(f.handle().read()).toBe('active');
  f.handle().write();
  expect(f.calls).toEqual(['test.one']);
  await f.kernel.swap('test.one', f.consumer('test.one', false), { observeMs: 0 });
  expect(probe).toHaveBeenCalledOnce();
});

it.each(['timeout', 'throw', 'report'])('preserves the old scope on probe %s', async kind => {
  const f = await setup(async () => {
    if (kind === 'timeout') return new Promise<void>(() => {});
    if (kind === 'throw') throw new Error('probe exception');
    return { errors: [{ code: 'missing_step', location: 'fixture', message: 'missing send' }], warnings: [] };
  });
  const old = f.factory.mock.calls[0][0];
  const pending = f.kernel.swap('test.one', f.consumer('test.one'), { observeMs: 0 });
  await vi.advanceTimersByTimeAsync(SANDBOX_LIMITS.probeMs);
  expect(await pending).toMatchObject({ ok: false, phase: 'probe', report: { errors: [expect.anything()] } });
  expect(old.signal.aborted).toBe(false);
  expect(f.factory.mock.calls.at(-1)![0].signal.aborted).toBe(true);
});
