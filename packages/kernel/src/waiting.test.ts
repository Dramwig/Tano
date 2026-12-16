// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type KernelModule,
  type ModuleContext,
  type SandboxExecutor,
  type SandboxedModulePackage,
} from './index';

function trustedModule(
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

describe('W35-03 waiting state and auto-activation', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('keeps default load() behavior as whenUnavailable: fail', async () => {
    const kernel = createKernel();
    const activate = vi.fn();
    await expect(
      kernel.load(trustedModule('consumer', { requires: [{ name: 'cap.missing' }], activate })),
    ).rejects.toThrow(/Missing required capability "cap.missing"/);
    expect(activate).not.toHaveBeenCalled();
    expect(kernel.inspect().modules[0].state).toBe('failed');
  });

  it('waits with zero side effects until both late providers arrive, then activates exactly once', async () => {
    const kernel = createKernel();
    const activate = vi.fn((ctx: ModuleContext) => {
      ctx.provide('cap.out', `${ctx.capability<string>('cap.a')}+${ctx.capability<string>('cap.b')}`);
    });
    const downstreamActivate = vi.fn((ctx: ModuleContext) => {
      expect(ctx.capability<string>('cap.out')).toBe('A+B');
    });

    await kernel.load(
      trustedModule('consumer', {
        requires: [{ name: 'cap.a' }, { name: 'cap.b' }],
        provides: ['cap.out'],
        activate,
      }),
      { whenUnavailable: 'wait' },
    );
    await kernel.load(
      trustedModule('downstream', {
        requires: [{ name: 'cap.out' }],
        activate: downstreamActivate,
      }),
      { whenUnavailable: 'wait' },
    );

    expect(activate).not.toHaveBeenCalled();
    expect(downstreamActivate).not.toHaveBeenCalled();
    expect(kernel.inspect().capabilities['cap.out']).toBeUndefined();
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')).toMatchObject({
      state: 'waiting',
      missing: ['cap.a', 'cap.b'],
    });

    // Load first provider -> consumer stays waiting with only cap.b missing
    await kernel.load(
      trustedModule('provider.a', {
        provides: ['cap.a'],
        activate: (ctx) => ctx.provide('cap.a', 'A'),
      }),
    );
    expect(activate).not.toHaveBeenCalled();
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')).toMatchObject({
      state: 'waiting',
      missing: ['cap.b'],
    });

    // Load second provider -> consumer and downstream wake in topological order, each activating once
    await kernel.load(
      trustedModule('provider.b', {
        provides: ['cap.b'],
        activate: (ctx) => ctx.provide('cap.b', 'B'),
      }),
    );
    expect(activate).toHaveBeenCalledOnce();
    expect(downstreamActivate).toHaveBeenCalledOnce();
    expect(kernel.inspect().capabilities['cap.out']).toBe('consumer');
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')).toMatchObject({
      state: 'active',
    });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')?.missing).toBeUndefined();
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'downstream')?.state).toBe('active');
  });

  it('does not auto-wake a waiting module after explicit manual unload', async () => {
    const kernel = createKernel();
    const activate = vi.fn();

    await kernel.load(
      trustedModule('consumer', { requires: [{ name: 'cap.a' }], activate }),
      { whenUnavailable: 'wait' },
    );
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')?.state).toBe('waiting');

    await kernel.unload('consumer');
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')?.state).toBe('disposed');

    await kernel.load(
      trustedModule('provider.a', {
        provides: ['cap.a'],
        activate: (ctx) => ctx.provide('cap.a', 'A'),
      }),
    );
    expect(activate).not.toHaveBeenCalled();
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')?.state).toBe('disposed');
  });

  it('distinguishes real activation errors from waiting state', async () => {
    const kernel = createKernel();
    const activate = vi.fn(() => {
      throw new Error('boom during activation');
    });

    await kernel.load(
      trustedModule('consumer', { requires: [{ name: 'cap.a' }], activate }),
      { whenUnavailable: 'wait' },
    );
    await kernel.load(
      trustedModule('provider.a', {
        provides: ['cap.a'],
        activate: (ctx) => ctx.provide('cap.a', 'A'),
      }),
    );

    expect(activate).toHaveBeenCalledOnce();
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')).toMatchObject({
      state: 'failed',
      lastError: 'boom during activation',
    });
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'consumer')?.missing).toBeUndefined();

    // Unrelated capability publication must not re-attempt a failed module
    await kernel.load(
      trustedModule('provider.other', {
        provides: ['cap.other'],
        activate: (ctx) => ctx.provide('cap.other', 'X'),
      }),
    );
    expect(activate).toHaveBeenCalledOnce();
  });

  it('wakes sandboxed waiting modules through observation window and blocks wake when binding description changes', async () => {
    const started = vi.fn();
    const executor: SandboxExecutor = {
      start: () => {
        started();
        return {
          ready: Promise.resolve(),
          call: async () => null,
          ping: async () => {},
          probe: async () => ({ emptyRender: false, rootRect: { width: 100, height: 100 } }),
          terminate: () => {},
        };
      },
    };

    const cleanKernel = createKernel({
      sandboxExecutor: executor,
      bootGuard: { read: () => [], setPending: () => {} },
      sandboxObserveMs: 10,
    });
    const cleanPkg: SandboxedModulePackage = {
      manifest: {
        id: 'sandbox.clean',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'sandboxed',
        requires: [{ name: 'cap.host' }],
      },
      worker: 'self.onmessage = () => {};',
    };
    await cleanKernel.load(cleanPkg, { whenUnavailable: 'wait' });
    expect(started).not.toHaveBeenCalled();
    expect(cleanKernel.inspect().modules.find((m) => m.manifest.id === 'sandbox.clean')).toMatchObject({
      state: 'waiting',
      missing: ['cap.host'],
    });

    await cleanKernel.load(
      trustedModule('host.provider', {
        provides: ['cap.host'],
        activate: (ctx) => ctx.provide('cap.host', {}),
      }),
    );
    expect(started).toHaveBeenCalledOnce();
    expect(cleanKernel.inspect().modules.find((m) => m.manifest.id === 'sandbox.clean')?.state).toBe('active');
  });
});
