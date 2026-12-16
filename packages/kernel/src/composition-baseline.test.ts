// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type KernelModule,
  type ModuleContext,
} from './index';

export interface CounterService {
  readonly version: number;
  read(): number;
  subscribe(listener: (value: number) => void): () => void;
  emit(value: number): void;
}

export interface CompositionProbe {
  activations: number;
  cleanups: number;
  subscriptions: number;
  unsubscriptions: number;
  receivedEvents: number[];
  cachedService?: CounterService;
  latestContext?: ModuleContext;
  readCached(): number | undefined;
  readDynamic(): number;
}

export function createProviderModule(
  version: number,
  options: { failActivation?: boolean } = {},
): KernelModule {
  return {
    manifest: {
      id: 'test.provider',
      version: `${version}.0.0`,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      provides: ['test.counter'],
    },
    activate(ctx) {
      if (options.failActivation) {
        throw new Error(`provider v${version} activation failed`);
      }
      const listeners = new Set<(value: number) => void>();
      ctx.provide<CounterService>('test.counter', {
        version,
        read: () => version,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        emit(value) {
          for (const listener of listeners) listener(value);
        },
      });
    },
  };
}

export function createConsumerFixture(): { module: KernelModule; probe: CompositionProbe } {
  const probe: CompositionProbe = {
    activations: 0,
    cleanups: 0,
    subscriptions: 0,
    unsubscriptions: 0,
    receivedEvents: [],
    readCached() {
      return probe.cachedService?.read();
    },
    readDynamic() {
      if (!probe.latestContext) throw new Error('Consumer has not activated');
      return probe.latestContext.capability<CounterService>('test.counter').read();
    },
  };

  const module: KernelModule = {
    manifest: {
      id: 'test.consumer',
      version: '1.0.0',
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      requires: [{ name: 'test.counter' }],
    },
    activate(ctx) {
      probe.activations += 1;
      probe.latestContext = ctx;
      probe.cachedService = ctx.capability<CounterService>('test.counter');
      probe.subscriptions += 1;
      const off = probe.cachedService.subscribe((value) => {
        probe.receivedEvents.push(value);
      });
      ctx.onDispose(() => {
        probe.cleanups += 1;
        probe.unsubscriptions += 1;
        off();
      });
    },
  };

  return { module, probe };
}

describe('W35-01 composition baseline (pre-D9 behavior)', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('moves consumer to waiting with cleanup on unload V1 and auto-reactivates with V2 on reload (D9)', async () => {
    const kernel = createKernel();
    const { module: consumer, probe } = createConsumerFixture();

    await kernel.load(createProviderModule(1));
    await kernel.load(consumer);

    expect(probe.activations).toBe(1);
    expect(probe.cleanups).toBe(0);
    expect(probe.subscriptions).toBe(1);
    expect(probe.readCached()).toBe(1);
    expect(probe.readDynamic()).toBe(1);

    // Row 1 (D9): Unload V1 -> consumer is cleanly disposed and enters waiting
    await kernel.unload('test.provider');
    const afterUnload = kernel.inspect().modules.find((m) => m.manifest.id === 'test.consumer');
    expect(afterUnload?.state).toBe('waiting');
    expect(afterUnload?.missing).toEqual(['test.counter']);
    expect(probe.cleanups).toBe(1);
    expect(probe.unsubscriptions).toBe(1);
    expect(() => probe.readDynamic()).toThrow(/aborted/i);

    // Row 2 (D9): Reload V2 -> consumer auto-activates with fresh scope reading 2
    await kernel.load(createProviderModule(2));
    const afterReload = kernel.inspect().modules.find((m) => m.manifest.id === 'test.consumer');
    expect(afterReload?.state).toBe('active');
    expect(probe.activations).toBe(2);
    expect(probe.cleanups).toBe(1);
    expect(probe.readCached()).toBe(2);
    expect(probe.readDynamic()).toBe(2);
  });

  it('restarts trusted dependent on direct swap V1 -> V2 so cached and dynamic handles both read 2 (D9)', async () => {
    vi.useFakeTimers();
    const kernel = createKernel();
    const { module: consumer, probe } = createConsumerFixture();

    await kernel.load(createProviderModule(1));
    await kernel.load(consumer);

    const swapping = kernel.swap('test.provider', createProviderModule(2), { observeMs: 20 });
    await vi.advanceTimersByTimeAsync(20);
    await expect(swapping).resolves.toEqual({
      ok: true,
      migrated: false,
      dependents: [{ id: 'test.consumer', status: 'cold-restarted', migrated: false }],
    });

    const consumerState = kernel.inspect().modules.find((m) => m.manifest.id === 'test.consumer');
    expect(consumerState?.state).toBe('active');
    expect(probe.activations).toBe(2);
    expect(probe.cleanups).toBe(1);
    expect(probe.subscriptions).toBe(2);
    expect(probe.unsubscriptions).toBe(1);
    expect(probe.readCached()).toBe(2);
    expect(probe.readDynamic()).toBe(2);
  });

  it('keeps V1 and consumer completely untouched when swap candidate fails activation', async () => {
    vi.useFakeTimers();
    const kernel = createKernel();
    const { module: consumer, probe } = createConsumerFixture();

    await kernel.load(createProviderModule(1));
    await kernel.load(consumer);

    const result = await kernel.swap(
      'test.provider',
      createProviderModule(2, { failActivation: true }),
      { observeMs: 20 },
    );
    expect(result.ok).toBe(false);

    const providerState = kernel.inspect().modules.find((m) => m.manifest.id === 'test.provider');
    const consumerState = kernel.inspect().modules.find((m) => m.manifest.id === 'test.consumer');
    expect(providerState?.manifest.version).toBe('1.0.0');
    expect(providerState?.state).toBe('active');
    expect(consumerState?.state).toBe('active');
    expect(probe.activations).toBe(1);
    expect(probe.cleanups).toBe(0);
    expect(probe.readCached()).toBe(1);
    expect(probe.readDynamic()).toBe(1);
  });
});
