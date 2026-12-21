// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApprovalPresenter } from './dom/approval';
import {
  createKernel,
  KERNEL_ABI_VERSION,
  SANDBOX_LIMITS,
  type KernelNotice,
  type ModuleContext,
  type ModuleVersion,
  type SandboxExecutor,
  type SandboxHost,
  type SandboxedModulePackage,
} from './index';

function createSandboxHarness(
  onDispatch?: (
    id: string,
    capability: string,
    event: string,
    payload: unknown,
    deadlineMs: number,
  ) => Promise<unknown>,
  options: { omitDispatch?: boolean } = {},
) {
  const hosts = new Map<string, SandboxHost>();
  const history = new Map<string, readonly ModuleVersion[]>();
  const notices: KernelNotice[] = [];

  const sandboxExecutor: SandboxExecutor = {
    start(pkg, host) {
      const id = pkg.manifest.id;
      hosts.set(id, host);
      return {
        ready: Promise.resolve(),
        call: async () => null,
        ping: async () => {},
        probe: async () => undefined,
        emitCapabilityEvent() {},
        ...(!options.omitDispatch
          ? {
              dispatchCapabilityEvent: (capability, event, payload, deadlineMs) =>
                onDispatch ? onDispatch(id, capability, event, payload, deadlineMs) : Promise.resolve(undefined),
            }
          : {}),
        terminate() {
          hosts.delete(id);
        },
      };
    },
  };

  const kernel = createKernel({
    sandboxExecutor,
    bootGuard: { read: () => [], setPending() {} },
    moduleStore: {
      ids: () => [...history.keys()],
      history: (id) => history.get(id) ?? [],
      save: (id, versions) => history.set(id, versions),
    },
    sandboxObserveMs: 0,
    approve: async () => true,
    onNotice: (notice) => notices.push(notice),
  });

  const installSandbox = async (
    id: string,
    requires: SandboxedModulePackage['manifest']['requires'],
  ) => {
    const staged = await kernel.stage({
      manifest: {
        id,
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        ...(requires ? { requires } : {}),
      },
      worker: '// ok',
    });
    if (!staged.ok) return staged;
    const installed = await kernel.install(staged.draftId);
    if (!installed.ok) throw new Error(installed.error);
    return staged;
  };

  return { kernel, hosts, notices, installSandbox };
}

describe('W35-08..10 D10 capability events (intercepts, apiVersion, bail, waterfall)', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it('validates intercepts, domain restrictions, and capability apiVersion at stage and subscribe time (W35-08)', async () => {
    const { kernel, hosts, installSandbox } = createSandboxHarness();

    await kernel.load({
      manifest: {
        id: 'prov',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['tools'],
      },
      activate(ctx) {
        ctx.provide(
          'tools',
          {},
          {
            apiVersion: 2,
            events: [
              'changed',
              { name: 'before-execute', mode: 'bail', deadlineMs: 100 },
              { name: 'transform', mode: 'waterfall' },
            ],
          },
        );
      },
    });

    // Incompatible apiVersion (default 1 vs provider 2)
    const badVer = await installSandbox('mod.bad-ver', [{ name: 'tools' }]);
    expect(badVer.ok).toBe(false);
    expect(badVer.report.errors.some((e) => e.code === 'incompatible_capability_version')).toBe(true);

    // Unknown intercept event
    const badEvent = await installSandbox('mod.bad-evt', [
      { name: 'tools', apiVersion: 2, intercepts: ['nonexistent'] },
    ]);
    expect(badEvent.ok).toBe(false);
    expect(badEvent.report.errors.some((e) => e.code === 'unknown_intercept_event')).toBe(true);

    // Sandbox cannot intercept waterfall
    const badWaterfall = await installSandbox('mod.bad-wf', [
      { name: 'tools', apiVersion: 2, intercepts: ['transform'] },
    ]);
    expect(badWaterfall.ok).toBe(false);
    expect(badWaterfall.report.errors.some((e) => e.code === 'sandbox_waterfall_disallowed')).toBe(true);

    // Module without intercepts can subscribe to notify, but is rejected on bail
    const plainOk = await installSandbox('mod.plain', [{ name: 'tools', apiVersion: 2 }]);
    expect(plainOk.ok).toBe(true);
    await expect(
      hosts.get('mod.plain')!.onCall({ kind: 'subscribe', name: 'tools', event: 'changed' }),
    ).resolves.toBeNull();
    await expect(
      hosts.get('mod.plain')!.onCall({ kind: 'subscribe', name: 'tools', event: 'before-execute' }),
    ).rejects.toThrow(/did not declare intercept permission/);
  });

  it('dispatches cross-domain bail trusted-first, preserves falsy replies, handles timeouts & auto-unsubscribes after 3 timeouts (W35-09)', async () => {
    const order: string[] = [];
    let sandboxBehavior: 'pass' | 'deny' | 'zero' | 'false' | 'null' | 'timeout' | 'oversized' = 'pass';

    const { kernel, hosts, notices, installSandbox } = createSandboxHarness(async (id, _cap, _evt, payload) => {
      order.push(`sandbox:${id}`);
      if (sandboxBehavior === 'deny') return { deny: `blocked:${(payload as { name: string }).name}` };
      if (sandboxBehavior === 'zero') return 0;
      if (sandboxBehavior === 'false') return false;
      if (sandboxBehavior === 'null') return null;
      if (sandboxBehavior === 'oversized') return 'x'.repeat(SANDBOX_LIMITS.messageBytes + 10);
      if (sandboxBehavior === 'timeout') {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { deny: 'late' };
      }
      return undefined;
    });

    let provCtx!: ModuleContext;
    await kernel.load({
      manifest: {
        id: 'prov',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['tools'],
      },
      activate(ctx) {
        provCtx = ctx;
        ctx.provide(
          'tools',
          {},
          {
            events: [{ name: 'before-execute', mode: 'bail', deadlineMs: 25, onTimeout: 'pass' }],
          },
        );
      },
    });

    let trustedReply: unknown = undefined;
    await kernel.load({
      manifest: {
        id: 'trusted.guard',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'tools', intercepts: ['before-execute'] }],
      },
      activate(ctx) {
        ctx.onCapabilityEvent('tools', 'before-execute', () => {
          order.push('trusted:guard');
          return trustedReply;
        });
      },
    });

    const installed = await installSandbox('sandbox.guard', [
      { name: 'tools', intercepts: ['before-execute'] },
    ]);
    expect(installed.ok).toBe(true);
    await hosts.get('sandbox.guard')!.onCall({ kind: 'subscribe', name: 'tools', event: 'before-execute' });

    // Trusted runs before sandbox; pass-through reaches sandbox
    sandboxBehavior = 'deny';
    const res1 = await provCtx.dispatchCapabilityEvent('tools', 'before-execute', { name: 'rm' });
    expect(res1).toEqual({ deny: 'blocked:rm' });
    expect(order).toEqual(['trusted:guard', 'sandbox:sandbox.guard']);

    // Trusted short-circuits before sandbox runs
    order.length = 0;
    trustedReply = { deny: 'trusted-veto' };
    expect(await provCtx.dispatchCapabilityEvent('tools', 'before-execute', { name: 'rm' })).toEqual({
      deny: 'trusted-veto',
    });
    expect(order).toEqual(['trusted:guard']);
    trustedReply = undefined;

    // Preserves falsy non-undefined replies: 0, false, null
    for (const [mode, expected] of [['zero', 0], ['false', false], ['null', null]] as const) {
      sandboxBehavior = mode;
      expect(await provCtx.dispatchCapabilityEvent('tools', 'before-execute', { name: 'x' })).toBe(expected);
    }

    // Oversized reply is rejected and falls back to onTimeout ('pass' -> undefined)
    sandboxBehavior = 'oversized';
    expect(await provCtx.dispatchCapabilityEvent('tools', 'before-execute', { name: 'x' })).toBeUndefined();

    // 3 consecutive timeouts auto-unsubscribe the sandbox subscriber and emit a notice
    sandboxBehavior = 'timeout';
    for (let i = 0; i < 3; i++) {
      expect(await provCtx.dispatchCapabilityEvent('tools', 'before-execute', { name: 'slow' })).toBeUndefined();
    }
    expect(
      notices.some(
        (n) =>
          n.id === 'sandbox.guard' &&
          n.message.includes('3 consecutive timeouts') &&
          !/[\u4e00-\u9fff]/.test(n.message),
      ),
    ).toBe(true);

    // 4th dispatch no longer invokes the unsubscribed sandbox guard
    order.length = 0;
    sandboxBehavior = 'deny';
    expect(await provCtx.dispatchCapabilityEvent('tools', 'before-execute', { name: 'after' })).toBeUndefined();
    expect(order).toEqual(['trusted:guard']);
  });

  it('handles legacy executors without dispatchCapabilityEvent using onTimeout policy (W35-09)', async () => {
    const { kernel, hosts, installSandbox } = createSandboxHarness(undefined, { omitDispatch: true });
    let provCtx!: ModuleContext;
    await kernel.load({
      manifest: {
        id: 'prov',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['gate'],
      },
      activate(ctx) {
        provCtx = ctx;
        ctx.provide('gate', {}, {
          events: [{ name: 'check', mode: 'bail', onTimeout: { bail: { deny: 'fail-closed' } } }],
        });
      },
    });
    await installSandbox('legacy.mod', [{ name: 'gate', intercepts: ['check'] }]);
    await hosts.get('legacy.mod')!.onCall({ kind: 'subscribe', name: 'gate', event: 'check' });
    expect(await provCtx.dispatchCapabilityEvent('gate', 'check', {})).toEqual({ deny: 'fail-closed' });
  });

  it('runs trusted waterfall middleware with entry/exit ordering, short-circuiting, and duplicate-next protection (W35-10)', async () => {
    const kernel = createKernel();
    let provCtx!: ModuleContext;
    await kernel.load({
      manifest: {
        id: 'prov',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['pipeline'],
      },
      activate(ctx) {
        provCtx = ctx;
        ctx.provide('pipeline', {}, { events: [{ name: 'transform', mode: 'waterfall' }] });
      },
    });

    const trace: string[] = [];
    let shortCircuit = false;
    let callNextTwice = false;

    await kernel.load({
      manifest: {
        id: 'mw.one',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'pipeline', intercepts: ['transform'] }],
      },
      activate(ctx) {
        ctx.onCapabilityEvent<string, string>('pipeline', 'transform', async (input, next) => {
          trace.push(`enter:1:${input}`);
          if (shortCircuit) return `short:${input}`;
          const out = await next!(`${input}+1`);
          if (callNextTwice) await next!(`${input}+again`);
          trace.push(`exit:1:${out}`);
          return `[${out}]`;
        });
      },
    });

    await kernel.load({
      manifest: {
        id: 'mw.two',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'pipeline', intercepts: ['transform'] }],
      },
      activate(ctx) {
        ctx.onCapabilityEvent<string, string>('pipeline', 'transform', async (input, next) => {
          trace.push(`enter:2:${input}`);
          const out = await next!(`${input}+2`);
          trace.push(`exit:2:${out}`);
          return `(${out})`;
        });
      },
    });

    // Normal entry & exit order
    const result = await provCtx.dispatchCapabilityEvent<string, string>('pipeline', 'transform', 'start');
    expect(result).toBe('[(start+1+2)]');
    expect(trace).toEqual([
      'enter:1:start',
      'enter:2:start+1',
      'exit:2:start+1+2',
      'exit:1:(start+1+2)',
    ]);

    // Short-circuit skips downstream
    trace.length = 0;
    shortCircuit = true;
    expect(await provCtx.dispatchCapabilityEvent<string, string>('pipeline', 'transform', 'x')).toBe('short:x');
    expect(trace).toEqual(['enter:1:x']);

    // Duplicate next() throws
    shortCircuit = false;
    callNextTwice = true;
    await expect(provCtx.dispatchCapabilityEvent('pipeline', 'transform', 'y')).rejects.toThrow(
      /called multiple times/,
    );
  });

  it('orders bail and waterfall subscribers within the same domain by topological rank before subscription time', async () => {
    const kernel = createKernel();
    let provCtx!: ModuleContext;
    let subscribeUpstream!: () => void;
    const order: string[] = [];

    await kernel.load({
      manifest: {
        id: 'prov',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['bus'],
      },
      activate(ctx) {
        provCtx = ctx;
        ctx.provide('bus', {}, {
          events: [{ name: 'gate', mode: 'bail' }],
        });
      },
    });

    await kernel.load({
      manifest: {
        id: 'upstream',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'bus', intercepts: ['gate'] }],
        provides: ['cap.up'],
      },
      activate(ctx) {
        ctx.provide('cap.up', {});
        subscribeUpstream = () => {
          ctx.onCapabilityEvent('bus', 'gate', () => {
            order.push('upstream');
            return undefined;
          });
        };
      },
    });

    await kernel.load({
      manifest: {
        id: 'downstream',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'cap.up' }, { name: 'bus', intercepts: ['gate'] }],
      },
      activate(ctx) {
        // Downstream subscribes BEFORE upstream!
        ctx.onCapabilityEvent('bus', 'gate', () => {
          order.push('downstream');
          return undefined;
        });
      },
    });

    subscribeUpstream();
    await provCtx.dispatchCapabilityEvent('bus', 'gate', {});
    expect(order).toEqual(['upstream', 'downstream']);
  });

  it('renders declared capability intercepts in the reference @tano.page/kernel/dom approval dialog', async () => {
    const presenter = createApprovalPresenter({ document });
    const pending = presenter({
      operation: 'install',
      manifest: {
        id: 'guard.mod',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        requires: [{ name: 'workbench.agent-tools', intercepts: ['before-execute'] }],
      },
      takesRoot: false,
      bytes: 256,
      hash: 'a'.repeat(64),
      diff: '',
      report: { errors: [], warnings: [] },
      bindings: [],
    });

    const host = document.querySelector('[data-kernel-chrome="approval"]') as HTMLElement;
    expect(host).toBeTruthy();
    const text = host.shadowRoot?.textContent ?? '';
    expect(text).toContain('Participates in decisions for: workbench.agent-tools:before-execute');

    const buttons = host.shadowRoot?.querySelectorAll('button');
    buttons?.[1]?.click();
    expect(host.isConnected).toBe(true);
    buttons?.[0]?.click();
    await expect(pending).resolves.toBe(false);
  });
});
