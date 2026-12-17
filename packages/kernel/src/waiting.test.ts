// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type KernelModule,
  type ModuleContext,
  type ModuleVersion,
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

    // Verify binding describe() change blocks wake with needsReapproval = true until re-approved
    let bindingText = 'Register command "alpha"';
    const history = new Map<string, readonly ModuleVersion[]>();
    let sandboxStarts = 0;
    const guardKernel = createKernel({
      sandboxObserveMs: 0,
      approve: async () => true,
      bootGuard: { read: () => [], setPending: () => {} },
      moduleStore: {
        ids: () => [...history.keys()],
        history: (id) => history.get(id) ?? [],
        save: (id, versions) => {
          history.set(id, versions);
        },
      },
      sandboxExecutor: {
        start: () => {
          sandboxStarts += 1;
          return {
            ready: Promise.resolve(),
            call: async () => null,
            ping: async () => {},
            probe: async () => undefined,
            terminate: () => {},
          };
        },
      },
    });

    const makeBindingProvider = () =>
      trustedModule('cmd.provider', {
        provides: ['cap.commands'],
        activate: (ctx) => {
          ctx.provide('cap.commands', {}, {
            binding: {
              validate: () => undefined,
              describe: () => [bindingText],
              bind: () => () => {},
            },
          });
        },
      });

    await guardKernel.load(makeBindingProvider());

    const userPkg: SandboxedModulePackage = {
      manifest: {
        id: 'user.plugin',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        requires: [{ name: 'cap.commands', config: { id: 'alpha' } }],
      },
      worker: 'self.onmessage = () => {};',
    };
    await guardKernel.load(userPkg);
    expect(sandboxStarts).toBe(1);
    expect(history.get('user.plugin')?.[0]?.approvedBindings).toEqual(['Register command "alpha"']);

    await guardKernel.unload('cmd.provider');
    expect(guardKernel.inspect().modules.find((m) => m.manifest.id === 'user.plugin')?.state).toBe('waiting');

    bindingText = 'Register elevated administrative command "alpha"';
    await guardKernel.load(makeBindingProvider());

    expect(sandboxStarts).toBe(1);
    expect(guardKernel.inspect().modules.find((m) => m.manifest.id === 'user.plugin')).toMatchObject({
      state: 'waiting',
      needsReapproval: true,
    });

    // Re-installing with user approval clears needsReapproval and activates
    await guardKernel.load(userPkg);
    expect(sandboxStarts).toBe(2);
    expect(guardKernel.inspect().modules.find((m) => m.manifest.id === 'user.plugin')).toMatchObject({
      state: 'active',
    });
    expect(guardKernel.inspect().modules.find((m) => m.manifest.id === 'user.plugin')?.needsReapproval).toBeUndefined();
  });

  it('migrates legacy stored records without approvedBindings once, blocks on later describe() drift, and recovers via kernel.reapprove()', async () => {
    let bindingText = 'Read notes';
    const saved = new Map<string, readonly ModuleVersion[]>();
    let starts = 0;
    let approvalDecision = true;
    const approvalCalls: Array<{ id: string; operation: string; bindings: readonly string[] }> = [];

    const makeProvider = () =>
      trustedModule('notes.provider', {
        provides: ['cap.notes'],
        activate: (ctx) => {
          ctx.provide('cap.notes', {}, {
            binding: {
              validate: () => undefined,
              describe: () => [bindingText],
              bind: () => () => {},
            },
          });
        },
      });

    const createBootKernel = () =>
      createKernel({
        sandboxObserveMs: 0,
        approve: async (req) => {
          approvalCalls.push({
            id: req.manifest.id,
            operation: req.operation,
            bindings: req.bindings,
          });
          return approvalDecision;
        },
        bootGuard: { read: () => [], setPending: () => {} },
        moduleStore: {
          ids: () => [...saved.keys()],
          history: (id) => saved.get(id) ?? [],
          save: (id, versions) => {
            saved.set(id, versions);
          },
        },
        sandboxExecutor: {
          start: () => {
            starts += 1;
            return {
              ready: Promise.resolve(),
              call: async () => null,
              ping: async () => {},
              probe: async () => undefined,
              terminate: () => {},
            };
          },
        },
      });

    const plainPkg: SandboxedModulePackage = {
      manifest: {
        id: 'user.plain',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
      },
      worker: '// plain',
    };
    const userPkg: SandboxedModulePackage = {
      manifest: {
        id: 'user.reader',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        requires: [{ name: 'cap.notes', config: { scope: 'notes' } }],
      },
      worker: '// reader',
    };

    const k1 = createBootKernel();
    await k1.load(makeProvider());
    await k1.load(plainPkg);
    await k1.load(userPkg);
    expect(starts).toBe(2);
    approvalCalls.length = 0;

    // Simulate upgrading from 0.20 / 0.21 where neither record had `approvedBindings` persisted.
    for (const id of ['user.plain', 'user.reader']) {
      saved.set(
        id,
        saved.get(id)!.map(({ approvedBindings: _omit, ...rest }) => rest),
      );
    }

    // Boot 2: `user.plain` restores immediately (`missing === []`), `user.reader` enters `waiting`
    // and wakes when `notes.provider` loads — neither prompts, both activate and backfill `approvedBindings`!
    const k2 = createBootKernel();
    await k2.restoreAfterBoot();
    expect(k2.inspect().modules.find((m) => m.manifest.id === 'user.plain')?.state).toBe('active');
    expect(saved.get('user.plain')?.[0]?.approvedBindings).toEqual([]);
    expect(k2.inspect().modules.find((m) => m.manifest.id === 'user.reader')).toMatchObject({
      state: 'waiting',
      missing: ['cap.notes'],
    });
    await k2.load(makeProvider());
    expect(k2.inspect().modules.find((m) => m.manifest.id === 'user.reader')?.state).toBe('active');
    expect(saved.get('user.reader')?.[0]?.approvedBindings).toEqual(['Read notes']);
    expect(approvalCalls).toHaveLength(0);
    expect(starts).toBe(4);

    // Boot 3: now that `approvedBindings` has been backfilled, a real `describe()` change blocks wake
    // with `needsReapproval: true`, and `kernel.reapprove()` provides an interactive exit path!
    bindingText = 'Read and delete all notes';
    const k3 = createBootKernel();
    await k3.restoreAfterBoot();
    await k3.load(makeProvider());
    expect(starts).toBe(5); // only user.plain started
    expect(k3.inspect().modules.find((m) => m.manifest.id === 'user.reader')).toMatchObject({
      state: 'waiting',
      needsReapproval: true,
    });

    // Declining re-approval keeps the module safely in waiting + needsReapproval
    approvalDecision = false;
    const declined = await k3.reapprove('user.reader');
    expect(declined).toEqual({ ok: false, phase: 'approval', error: 'Module approval declined' });
    expect(approvalCalls).toEqual([
      { id: 'user.reader', operation: 'reapprove', bindings: ['Read and delete all notes'] },
    ]);
    expect(k3.inspect().modules.find((m) => m.manifest.id === 'user.reader')).toMatchObject({
      state: 'waiting',
      needsReapproval: true,
    });

    // Approving re-approval activates the module, clears needsReapproval, and updates persisted approvedBindings
    approvalCalls.length = 0;
    approvalDecision = true;
    const approved = await k3.reapprove('user.reader');
    expect(approved).toMatchObject({ ok: true, id: 'user.reader', version: '1.0.0' });
    expect(approvalCalls).toEqual([
      { id: 'user.reader', operation: 'reapprove', bindings: ['Read and delete all notes'] },
    ]);
    expect(k3.inspect().modules.find((m) => m.manifest.id === 'user.reader')).toMatchObject({
      state: 'active',
    });
    expect(k3.inspect().modules.find((m) => m.manifest.id === 'user.reader')?.needsReapproval).toBeUndefined();
    expect(saved.get('user.reader')?.[0]?.approvedBindings).toEqual(['Read and delete all notes']);
  });
});
