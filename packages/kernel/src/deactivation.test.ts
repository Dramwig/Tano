// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type KernelModule,
  type SandboxHost,
  type SandboxedModulePackage,
} from './index';

function mod(
  id: string,
  opts: {
    provides?: string[];
    requires?: KernelModule['manifest']['requires'];
    activate?: KernelModule['activate'];
  } = {},
): KernelModule {
  return {
    manifest: {
      id,
      version: '1.0.0',
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      ...(opts.provides ? { provides: opts.provides } : {}),
      ...(opts.requires ? { requires: opts.requires } : {}),
    },
    activate: opts.activate ?? (() => {}),
  };
}

describe('W35-04 vetoable cascade deactivation', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('calls beforeDeactivate once per batch for chains and diamonds, disposes in reverse topo order, and restores without duplicates', async () => {
    const events: string[] = [];
    const preflightCalls: Array<{ ids: readonly string[]; reason: string }> = [];
    const kernel = createKernel({
      beforeDeactivate(ids, reason) {
        preflightCalls.push({ ids: [...ids], reason });
        return { allow: true };
      },
    });

    let activeSubscriptions = 0;
    const makeNode = (id: string, provides?: string[], requires?: string[]) =>
      mod(id, {
        provides,
        requires: requires?.map((name) => ({ name })),
        activate(ctx) {
          events.push(`activate:${id}`);
          activeSubscriptions += 1;
          for (const cap of provides ?? []) ctx.provide(cap, { from: id });
          ctx.onDispose(() => {
            events.push(`dispose:${id}`);
            activeSubscriptions -= 1;
          });
        },
      });

    // Diamond: base <- mid-a, mid-b <- leaf
    await kernel.load(makeNode('base', ['cap.base']));
    await kernel.load(makeNode('mid-a', ['cap.mid-a'], ['cap.base']));
    await kernel.load(makeNode('mid-b', ['cap.mid-b'], ['cap.base']));
    await kernel.load(makeNode('leaf', undefined, ['cap.mid-a', 'cap.mid-b']));
    expect(activeSubscriptions).toBe(4);

    events.length = 0;
    await kernel.unload('base');

    // Preflight invoked exactly once with diamond shared node `leaf` included once in reverse topo order
    expect(preflightCalls).toHaveLength(1);
    expect(preflightCalls[0].reason).toBe('unload');
    expect(preflightCalls[0].ids).toEqual(['leaf', 'mid-b', 'mid-a', 'base']);

    // Reverse topological disposal, each module cleaned up once
    expect(events).toEqual(['dispose:leaf', 'dispose:mid-b', 'dispose:mid-a', 'dispose:base']);
    expect(activeSubscriptions).toBe(0);

    // Target stays disposed; desired dependents return to waiting
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'base')?.state).toBe('disposed');
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'mid-a')).toMatchObject({
      state: 'waiting',
      missing: ['cap.base'],
    });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'leaf')?.state).toBe('waiting');

    // Reloading base wakes the entire diamond cleanly with zero duplicate subscriptions
    events.length = 0;
    await kernel.load(makeNode('base', ['cap.base']));
    expect(events).toEqual(['activate:base', 'activate:mid-a', 'activate:mid-b', 'activate:leaf']);
    expect(activeSubscriptions).toBe(4);
  });

  it('disposes zero modules and preserves all capabilities when beforeDeactivate vetoes', async () => {
    const disposed = vi.fn();
    const kernel = createKernel({
      beforeDeactivate: () => ({ allow: false, reason: 'unsaved draft' }),
    });

    let readBase!: () => string;
    await kernel.load(
      mod('base', {
        provides: ['cap.base'],
        activate(ctx) {
          ctx.provide('cap.base', 'alive');
          ctx.onDispose(() => disposed('base'));
        },
      }),
    );
    await kernel.load(
      mod('child', {
        requires: [{ name: 'cap.base' }],
        activate(ctx) {
          readBase = () => ctx.capability<string>('cap.base');
          ctx.onDispose(() => disposed('child'));
        },
      }),
    );

    await expect(kernel.unload('base')).rejects.toThrow('unsaved draft');
    expect(disposed).not.toHaveBeenCalled();
    expect(readBase()).toBe('alive');
    expect(kernel.inspect().modules.every((m) => m.state === 'active')).toBe(true);
  });

  it('serializes concurrent unload attempts so none can bypass beforeDeactivate preflight', async () => {
    let releaseFirst!: () => void;
    let calls = 0;
    const kernel = createKernel({
      async beforeDeactivate() {
        calls += 1;
        if (calls === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
          return { allow: false, reason: 'first cancelled' };
        }
        return { allow: false, reason: 'second cancelled' };
      },
    });

    const disposed = vi.fn();
    await kernel.load(
      mod('base', {
        provides: ['cap.base'],
        activate(ctx) {
          ctx.provide('cap.base', 'v1');
          ctx.onDispose(disposed);
        },
      }),
    );

    const p1 = kernel.unload('base');
    const p2 = kernel.unload('base');
    await Promise.resolve();
    releaseFirst();

    await expect(p1).rejects.toThrow('first cancelled');
    await expect(p2).rejects.toThrow('second cancelled');
    expect(calls).toBe(2);
    expect(disposed).not.toHaveBeenCalled();
    expect(kernel.inspect().modules[0].state).toBe('active');
  });

  it('cascades blocking dependents to waiting when a sandbox provider crashes and recovers them on factory reload', async () => {
    let providerHost!: SandboxHost;
    const notices: Array<{ kind: string; id: string; message: string }> = [];
    const events: string[] = [];
    const crashFlushes: Array<{ ids: readonly string[]; reason: string }> = [];

    const kernel = createKernel({
      sandboxObserveMs: 0,
      bootGuard: { read: () => [], setPending: () => {} },
      onNotice: (notice) => notices.push(notice),
      beforeDeactivate(ids, reason) {
        crashFlushes.push({ ids: [...ids], reason });
        // Even if a preflight hook tries to veto, a crash cascade cannot be vetoed and must still flush & tear down.
        if (reason === 'crash') return { allow: false, reason: 'conflict preserved on disk' };
        return { allow: true };
      },
      sandboxExecutor: {
        start(pkg, host) {
          providerHost = host;
          events.push(`start:${pkg.manifest.id}`);
          return {
            ready: host.onCall({ kind: 'provide', name: 'cap.sb', methods: ['ping'] }).then(() => {}),
            call: async () => 'pong',
            ping: async () => {},
            probe: async () => undefined,
            terminate: () => {
              events.push(`terminate:${pkg.manifest.id}`);
            },
          };
        },
      },
    });

    const factorySandboxProvider: SandboxedModulePackage = {
      manifest: {
        id: 'sb.provider',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'sandboxed',
        provides: ['cap.sb'],
      },
      worker: '// factory sandbox provider',
    };

    await kernel.load(factorySandboxProvider);
    await kernel.load(
      mod('trusted.consumer', {
        requires: [{ name: 'cap.sb' }],
        provides: ['cap.mid'],
        activate(ctx) {
          events.push('activate:trusted.consumer');
          ctx.provide('cap.mid', 'alive');
          ctx.onDispose(() => {
            events.push('dispose:trusted.consumer');
          });
        },
      }),
    );
    await kernel.load(
      mod('trusted.leaf', {
        requires: [{ name: 'cap.mid' }],
        activate(ctx) {
          events.push('activate:trusted.leaf');
          ctx.onDispose(() => {
            events.push('dispose:trusted.leaf');
          });
        },
      }),
    );

    events.length = 0;

    // Simulate runtime crash of the sandbox provider
    providerHost.onFailure(new Error('worker OOM'));

    await vi.waitFor(() => {
      expect(notices).toContainEqual({
        kind: 'sandbox-failure',
        id: 'sb.provider',
        message: 'worker OOM',
      });
    });

    // Crash cascade ran non-vetoable best-effort beforeDeactivate('crash') once for the entire affected closure
    expect(crashFlushes).toEqual([
      {
        ids: ['trusted.leaf', 'trusted.consumer', 'sb.provider'],
        reason: 'crash',
      },
    ]);

    // Worker terminates on crash, then dependents are disposed in reverse topological order and returned to waiting
    expect(events).toEqual([
      'terminate:sb.provider',
      'dispose:trusted.leaf',
      'dispose:trusted.consumer',
    ]);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'trusted.consumer')).toMatchObject({
      state: 'waiting',
      missing: ['cap.sb'],
    });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'trusted.leaf')).toMatchObject({
      state: 'waiting',
      missing: ['cap.mid'],
    });
    expect(kernel.inspect().capabilities['cap.mid']).toBeUndefined();

    // Reloading the crashed factory sandbox provider succeeds and wakes all waiting dependents
    events.length = 0;
    await kernel.load(factorySandboxProvider);
    expect(events).toEqual([
      'start:sb.provider',
      'activate:trusted.consumer',
      'activate:trusted.leaf',
    ]);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'sb.provider')?.state).toBe('active');
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'trusted.consumer')?.state).toBe('active');
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'trusted.leaf')?.state).toBe('active');
  });
});
