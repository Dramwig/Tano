// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type KernelModule,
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
});
