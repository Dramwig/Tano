// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type KernelModule,
} from './index';

describe('W35-05 hot-swap dependent restart and SwapResult.dependents', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('restarts forCaller consumers with state migration and delivers events exactly once on V2', async () => {
    vi.useFakeTimers();
    const kernel = createKernel();
    const listenersByVersion = new Map<number, Set<(msg: string) => void>>();

    const makeProvider = (ver: number): KernelModule => ({
      manifest: {
        id: 'prov',
        version: `${ver}.0.0`,
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['bus'],
      },
      activate(ctx) {
        const listeners = new Set<(msg: string) => void>();
        listenersByVersion.set(ver, listeners);
        ctx.provide('bus', {
          forCaller: (caller) => ({
            version: ver,
            callerId: caller.manifest.id,
            subscribe: (fn: (msg: string) => void) => {
              listeners.add(fn);
              return () => listeners.delete(fn);
            },
          }),
        });
      },
    });

    let count = 0;
    const received: string[] = [];
    let currentBusVersion = 0;
    const consumer: KernelModule = {
      manifest: {
        id: 'cons',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'bus' }],
      },
      activate(ctx) {
        const bus = ctx.capability<{ version: number; subscribe(fn: (m: string) => void): () => void }>('bus');
        currentBusVersion = bus.version;
        const off = bus.subscribe((m) => received.push(`${bus.version}:${m}`));
        ctx.onDispose(off);
      },
      snapshotState: () => ({ count }),
      migrate(prev) {
        count = (prev as { count: number }).count;
      },
    };

    await kernel.load(makeProvider(1));
    await kernel.load(consumer);
    count = 42;
    expect(currentBusVersion).toBe(1);

    const swapPromise = kernel.swap('prov', makeProvider(2), { observeMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    await expect(swapPromise).resolves.toEqual({
      ok: true,
      migrated: false,
      dependents: [{ id: 'cons', status: 'restarted', migrated: true }],
    });

    expect(currentBusVersion).toBe(2);
    expect(count).toBe(42);
    // V1 listeners must be empty; V2 must have exactly 1 subscriber
    expect(listenersByVersion.get(1)?.size).toBe(0);
    expect(listenersByVersion.get(2)?.size).toBe(1);
    for (const fn of listenersByVersion.get(2)!) fn('hello');
    expect(received).toEqual(['2:hello']);
  });

  it('keeps provider on V2 and reports failed dependent cleanly when dependent migrate throws, allowing retry', async () => {
    vi.useFakeTimers();
    const kernel = createKernel();

    const makeProvider = (ver: number): KernelModule => ({
      manifest: {
        id: 'prov',
        version: `${ver}.0.0`,
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['svc'],
      },
      activate(ctx) {
        ctx.provide('svc', { ver });
      },
    });

    let failMigrate = true;
    const consumer: KernelModule = {
      manifest: {
        id: 'cons',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'svc' }],
      },
      activate(ctx) {
        ctx.capability('svc');
      },
      snapshotState: () => ({ ok: true }),
      migrate() {
        if (failMigrate) throw new Error('migrate failed');
      },
    };

    await kernel.load(makeProvider(1));
    await kernel.load(consumer);

    const swapPromise = kernel.swap('prov', makeProvider(2), { observeMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    await expect(swapPromise).resolves.toEqual({
      ok: true,
      migrated: false,
      dependents: [{ id: 'cons', status: 'failed', error: 'migrate failed' }],
    });

    // Provider stays on V2; consumer is failed and retryable
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'prov')).toMatchObject({
      manifest: { version: '2.0.0' },
      state: 'active',
    });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'cons')).toMatchObject({
      state: 'failed',
      lastError: 'migrate failed',
    });

    failMigrate = false;
    await kernel.load(consumer);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'cons')?.state).toBe('active');
  });

  it('aborts swap with zero dependent restarts when beforeDeactivate vetoes', async () => {
    vi.useFakeTimers();
    const kernel = createKernel({
      beforeDeactivate: (_ids, reason) =>
        reason === 'swap' ? { allow: false, reason: 'busy editing' } : { allow: true },
    });

    const makeProvider = (ver: number): KernelModule => ({
      manifest: {
        id: 'prov',
        version: `${ver}.0.0`,
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['svc'],
      },
      activate(ctx) {
        ctx.provide('svc', { ver });
      },
    });

    const activations = vi.fn();
    await kernel.load(makeProvider(1));
    await kernel.load({
      manifest: {
        id: 'cons',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'svc' }],
      },
      activate() {
        activations();
      },
    });

    const swapPromise = kernel.swap('prov', makeProvider(2), { observeMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    await expect(swapPromise).resolves.toMatchObject({ ok: false, phase: 'commit', error: 'busy editing' });
    expect(activations).toHaveBeenCalledOnce();
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'prov')?.manifest.version).toBe('1.0.0');
  });
});
