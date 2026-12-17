// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION, type KernelModule } from '@tano.page/kernel';
import { createPinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
  type FactoryContributionDefinition,
} from '../../shell/contributions';
import { DISTRO_MANIFEST_VERSION, type DistroManifest } from './distro-manifest-schema';
import { createFactoryModulesController } from './module-controller';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from './modules';

describe('W35-06 topological boot, settled lifecycle, diagnostics, and anti-thrashing', () => {
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('boots a reverse-ordered manifest in topological order, emits settled, and reports missing/possible providers & retry', async () => {
    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const activationOrder: string[] = [];
    const consumerDef: FactoryContributionDefinition = {
      id: 'consumer',
      requires: ['demo.provider'],
      create: () => undefined,
      activate: () => {
        activationOrder.push('tano.consumer');
      },
    };
    const providerDef: FactoryContributionDefinition = {
      id: 'provider',
      provides: ['demo.provider'],
      create: () => undefined,
      activate: (_ctx, moduleCtx) => {
        activationOrder.push('tano.provider');
        moduleCtx?.provide('demo.provider', { ready: true });
      },
    };
    const waitingDef: FactoryContributionDefinition = {
      id: 'waiter',
      requires: ['demo.disabled-cap'],
      create: () => undefined,
      activate: () => {
        activationOrder.push('tano.waiter');
      },
    };
    const disabledProviderDef: FactoryContributionDefinition = {
      id: 'disabled-provider',
      provides: ['demo.disabled-cap'],
      create: () => undefined,
      activate: (_ctx, moduleCtx) => {
        activationOrder.push('tano.disabled-provider');
        moduleCtx?.provide('demo.disabled-cap', { ok: true });
      },
    };

    // Declare consumer BEFORE provider to verify topological sorting
    const manifest: DistroManifest = {
      manifestVersion: DISTRO_MANIFEST_VERSION,
      id: 'test.reverse',
      name: 'Reverse Order Distro',
      version: '1.0.0',
      shell: ['tano.workbench'],
      modules: [
        { id: 'tano.consumer', groupId: 'consumer', requires: ['demo.provider'] },
        { id: 'tano.waiter', groupId: 'waiter', requires: ['demo.disabled-cap'] },
        { id: 'tano.provider', groupId: 'provider', provides: ['demo.provider'] },
        {
          id: 'tano.disabled-provider',
          groupId: 'disabled-provider',
          provides: ['demo.disabled-cap'],
          enabledByDefault: false,
        },
      ],
    };

    const onSettled = vi.fn();
    const onError = vi.fn();
    const pinia = createPinia();
    const context = { pinia, native: false, mobile: false } as FactoryContributionContext;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      manifest,
      loaders: {
        'tano.consumer': async () => consumerDef,
        'tano.provider': async () => providerDef,
        'tano.waiter': async () => waitingDef,
        'tano.disabled-provider': async () => disabledProviderDef,
      },
      onSettled,
      onError,
    });

    await loader.start();
    expect(onError).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledOnce();
    expect(loader.settled).toBe(true);
    expect(activationOrder).toEqual(['tano.provider', 'tano.consumer']);

    const controller = createFactoryModulesController({
      list: loader.list,
      load: loader.load,
      unload: loader.unload,
    });
    const list = controller.list();
    expect(list.find((m) => m.id === 'tano.waiter')).toMatchObject({
      active: false,
      state: 'waiting',
      inactiveReason: 'no-provider',
      missing: ['demo.disabled-cap'],
      possibleProviders: { 'demo.disabled-cap': ['tano.disabled-provider'] },
    });
    expect(list.find((m) => m.id === 'tano.disabled-provider')).toMatchObject({
      active: false,
      inactiveReason: 'user-disabled',
    });

    // An explicitly disabled waiter must not reactivate when the provider arrives.
    await controller.setEnabled('tano.waiter', false);
    await controller.setEnabled('tano.disabled-provider', true);
    expect(controller.list().find(m => m.id === 'tano.waiter')?.state).toBe('disposed');
    expect(activationOrder).not.toContain('tano.waiter');
    await controller.setEnabled('tano.disabled-provider', false);
    await controller.setEnabled('tano.waiter', true);
    expect(controller.list().find(m => m.id === 'tano.waiter')?.state).toBe('waiting');

    // Enabling the disabled provider wakes the waiter automatically!
    await controller.setEnabled('tano.disabled-provider', true);
    expect(activationOrder).toEqual([
      'tano.provider',
      'tano.consumer',
      'tano.disabled-provider',
      'tano.disabled-provider',
      'tano.waiter',
    ]);
    expect(controller.list().find((m) => m.id === 'tano.waiter')?.active).toBe(true);
    await loader.stop();
  });

  it('halts automatic dependency restarts after 3 within 60s, resets on window expiry, manual retry, or provider version change', async () => {
    vi.useFakeTimers();
    const kernel = createKernel();
    const makeProvider = (ver: string): KernelModule => ({
      manifest: {
        id: 'prov',
        version: ver,
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['cap.p'],
      },
      activate(ctx) {
        ctx.provide('cap.p', { ver });
      },
    });
    let activations = 0;
    const consumer: KernelModule = {
      manifest: {
        id: 'cons',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'cap.p' }],
      },
      activate() {
        activations += 1;
      },
    };

    await kernel.load(makeProvider('1.0.0'));
    await kernel.load(consumer);
    expect(activations).toBe(1);

    // 3 rapid unload/reload cycles within 60s -> all 3 auto-restarts allowed
    for (let i = 1; i <= 3; i++) {
      await kernel.unload('prov');
      await kernel.load(makeProvider('1.0.0'));
      expect(kernel.inspect().modules.find((m) => m.manifest.id === 'cons')?.state).toBe('active');
    }
    expect(activations).toBe(4);

    // 4th restart within 60s -> auto-restart halted (anti-thrashing)
    await kernel.unload('prov');
    await kernel.load(makeProvider('1.0.0'));
    const halted = kernel.inspect().modules.find((m) => m.manifest.id === 'cons');
    expect(halted?.state).toBe('failed');
    expect(halted?.lastError).toMatch(/Auto-restart halted/i);
    expect(activations).toBe(4);

    // Manual retry clears the throttle and activates immediately
    await kernel.load(consumer);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'cons')?.state).toBe('active');
    expect(activations).toBe(5);

    // Burn 3 restarts again, then advance past 60s window -> 4th succeeds after window expires
    for (let i = 1; i <= 3; i++) {
      await kernel.unload('prov');
      await kernel.load(makeProvider('1.0.0'));
    }
    expect(activations).toBe(8);
    vi.advanceTimersByTime(61_000);
    await kernel.unload('prov');
    await kernel.load(makeProvider('1.0.0'));
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'cons')?.state).toBe('active');
    expect(activations).toBe(9);

    // Burn 2 more (now 3 in current window), then change provider version -> fingerprint changes, auto-restart allowed
    for (let i = 1; i <= 2; i++) {
      await kernel.unload('prov');
      await kernel.load(makeProvider('1.0.0'));
    }
    await kernel.unload('prov');
    await kernel.load(makeProvider('2.0.0'));
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'cons')?.state).toBe('active');
  });

  it('activates same-layer modules in parallel across topological levels and isolates sibling errors (ADR 0003 Q7)', async () => {
    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };

    const events: string[] = [];
    let inFlightMid = 0;
    let peakMidConcurrency = 0;
    const midAGate = deferred<void>();
    const midBGate = deferred<void>();

    const makeDef = (
      id: string,
      opts: {
        requires?: string[];
        provides?: string[];
        gate?: Promise<void>;
        fail?: boolean;
      } = {},
    ): FactoryContributionDefinition => ({
      id,
      ...(opts.requires ? { requires: opts.requires } : {}),
      ...(opts.provides ? { provides: opts.provides } : {}),
      create: () => undefined,
      activate: (_ctx, moduleCtx) => {
        if (opts.fail) throw new Error(`${id} failed`);
        events.push(`activate:${id}`);
        for (const cap of opts.provides ?? []) {
          moduleCtx?.provide(cap, { from: id });
        }
      },
    });

    const manifest: DistroManifest = {
      manifestVersion: DISTRO_MANIFEST_VERSION,
      id: 'test.parallel-levels',
      name: 'Parallel Levels Distro',
      version: '1.0.0',
      shell: ['tano.workbench'],
      modules: [
        { id: 'tano.leaf', groupId: 'leaf', requires: ['cap.mid-a', 'cap.mid-b'] },
        { id: 'tano.mid-a', groupId: 'mid-a', requires: ['cap.base'], provides: ['cap.mid-a'] },
        { id: 'tano.mid-b', groupId: 'mid-b', requires: ['cap.base'], provides: ['cap.mid-b'] },
        { id: 'tano.mid-broken', groupId: 'mid-broken', requires: ['cap.base'] },
        { id: 'tano.base', groupId: 'base', provides: ['cap.base'] },
        { id: 'tano.solo', groupId: 'solo' },
      ],
    };

    const onError = vi.fn();
    const pinia = createPinia();
    const context = { pinia, native: false, mobile: false } as FactoryContributionContext;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      manifest,
      loaders: {
        'tano.base': async () => makeDef('base', { provides: ['cap.base'] }),
        'tano.solo': async () => makeDef('solo'),
        'tano.mid-a': async () => {
          inFlightMid += 1;
          peakMidConcurrency = Math.max(peakMidConcurrency, inFlightMid);
          await midAGate.promise;
          inFlightMid -= 1;
          return makeDef('mid-a', { requires: ['cap.base'], provides: ['cap.mid-a'] });
        },
        'tano.mid-b': async () => {
          inFlightMid += 1;
          peakMidConcurrency = Math.max(peakMidConcurrency, inFlightMid);
          await midBGate.promise;
          inFlightMid -= 1;
          return makeDef('mid-b', { requires: ['cap.base'], provides: ['cap.mid-b'] });
        },
        'tano.mid-broken': async () => makeDef('mid-broken', { requires: ['cap.base'], fail: true }),
        'tano.leaf': async () => makeDef('leaf', { requires: ['cap.mid-a', 'cap.mid-b'] }),
      },
      onError,
    });

    const startPromise = loader.start();
    // Wait a tick for level 0 (base, solo) to complete and level 1 (mid-a, mid-b, mid-broken) to launch in parallel
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toContain('activate:base');
    expect(events).toContain('activate:solo');
    expect(peakMidConcurrency).toBe(2);
    expect(events).not.toContain('activate:leaf');

    // Release mid-b first, then mid-a; leaf must wait until BOTH resolve
    midBGate.resolve();
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toContain('activate:mid-b');
    expect(events).not.toContain('activate:leaf');

    midAGate.resolve();
    await startPromise;

    expect(events).toContain('activate:mid-a');
    expect(events.at(-1)).toBe('activate:leaf');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toBe('tano.mid-broken');
    expect(loader.list().find((m) => m.id === 'tano.leaf')?.active).toBe(true);
    await loader.stop();
  });
});
