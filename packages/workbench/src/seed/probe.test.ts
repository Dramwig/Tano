// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { SandboxCall, SandboxExecutor, SandboxedModulePackage } from '@tano.page/kernel';
import { KERNEL_MODULES_PROBE_CAPABILITY, type ProbeResult } from '@tano.page/protocol/sandbox-probe';
import { createSandboxProbeGate, isProbeEligiblePackage } from './probe';

function makeApp(overrides: Partial<SandboxedModulePackage['manifest']> = {}): SandboxedModulePackage {
  return {
    manifest: {
      id: 'local.counter',
      version: '1.0.0',
      abi: 1,
      origin: 'user',
      domain: 'sandboxed',
      requires: [
        { name: 'workbench.views', optional: true, config: { views: [{ id: 'main', label: 'Counter' }] } },
        { name: 'workbench.autp', optional: true, config: {} },
        { name: 'app.data', optional: true },
      ],
      ...overrides,
    },
    worker: '// counter',
    ui: { html: '<div data-autp="count">0</div>', css: '', source: '' },
  };
}

function makeAgent(): SandboxedModulePackage {
  return {
    manifest: {
      id: 'agent.suite',
      version: '1.5.0',
      abi: 1,
      origin: 'user',
      domain: 'sandboxed',
      requires: [{ name: 'kernel.modules' }],
      provides: ['agent.harness'],
    },
    worker: '// agent',
  };
}

function makeFakeExecutor() {
  let capturedOnCall: ((call: SandboxCall) => Promise<unknown>) | undefined;
  const executor: SandboxExecutor = {
    start(_pkg, host) {
      capturedOnCall = host.onCall;
      return {
        ready: Promise.resolve(),
        call: async () => undefined,
        ping: async () => undefined,
        probe: async () => undefined,
        terminate() {},
      };
    },
  };
  return {
    executor,
    invoke: (call: SandboxCall) => {
      if (!capturedOnCall) throw new Error('Executor not started');
      return capturedOnCall(call);
    },
  };
}

describe('sandbox probe Q7 security invariants', () => {
  it('enforces target whitelist: rejects agent.suite, factory, root surface, provides, and non-whitelisted capabilities', () => {
    expect(isProbeEligiblePackage(makeApp())).toBe(true);
    expect(isProbeEligiblePackage(makeApp(), 'local.counter')).toBe(true);
    expect(isProbeEligiblePackage(makeApp(), 'local.other')).toBe(false);
    expect(isProbeEligiblePackage(makeAgent())).toBe(false);
    expect(isProbeEligiblePackage(makeApp({ origin: 'factory' }))).toBe(false);
    expect(isProbeEligiblePackage(makeApp({ surfaces: ['root'] }))).toBe(false);
    expect(isProbeEligiblePackage(makeApp({ provides: ['some.cap'] }))).toBe(false);
    expect(isProbeEligiblePackage(makeApp({ requires: [{ name: 'kernel.modules' }] }))).toBe(false);
    expect(isProbeEligiblePackage(makeApp({ requires: [{ name: 'workspace.write' }] }))).toBe(false);
  });

  it('hides capability doc and rejects probe calls when sandboxProbe feature is disabled', async () => {
    const gate = createSandboxProbeGate({ doc: document, enabled: false });
    const fake = makeFakeExecutor();
    const wrapped = gate.wrapExecutor(fake.executor);
    const controller = new AbortController();
    wrapped.start(makeAgent(), {
      signal: controller.signal,
      onLog() {},
      onFailure() {},
      async onCall(call) {
        if (call.kind === 'capability' && call.method === 'listCapabilities') return [{ name: 'app.data' }];
        return { ok: true };
      },
    });

    const caps = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'listCapabilities', args: [],
    })) as Array<{ name: string }>;
    expect(caps.some(c => c.name === KERNEL_MODULES_PROBE_CAPABILITY)).toBe(false);

    const res = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'probe',
      args: ['draft-1', { id: 'local.counter', steps: [{ node: 'count', label: '0' }] }],
    })) as ProbeResult;
    expect(res.ok).toBe(false);
    expect(res.phase).toBe('security');
    expect(res.issue).toBe('disabled');
  });

  it('advertises kernel.modules.probe when enabled, rejects outside active turn, and enforces quota/plan/draft checks', async () => {
    const gate = createSandboxProbeGate({
      doc: document,
      enabled: true,
      maxCallsPerTurn: 2,
      expectedTargetId: () => 'local.counter',
    });
    const fake = makeFakeExecutor();
    const wrapped = gate.wrapExecutor(fake.executor);
    const controller = new AbortController();
    let stagedHash = '';
    wrapped.start(makeAgent(), {
      signal: controller.signal,
      onLog() {},
      onFailure() {},
      async onCall(call) {
        if (call.kind === 'capability' && call.method === 'listCapabilities') return [{ name: 'app.data' }];
        if (call.kind === 'capability' && call.method === 'stage') {
          return { ok: true, draftId: 'draft-1', hash: stagedHash };
        }
        return { ok: true };
      },
    });

    const caps = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'listCapabilities', args: [],
    })) as Array<{ name: string }>;
    expect(caps.some(c => c.name === KERNEL_MODULES_PROBE_CAPABILITY)).toBe(true);

    // Outside active turn -> rejected
    const outside = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'probe',
      args: ['draft-1', { id: 'local.counter', steps: [{ node: 'count', label: '0' }] }],
    })) as ProbeResult;
    expect(outside.ok).toBe(false);
    expect(outside.issue).toBe('no_active_turn');

    // Inside active turn: unknown draft (call 1)
    gate.beginTurn(controller.signal);
    const unknown = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'probe',
      args: ['missing-draft', { id: 'local.counter', steps: [{ node: 'count', label: '0' }] }],
    })) as ProbeResult;
    expect(unknown.ok).toBe(false);
    expect(unknown.phase).toBe('stage');
    expect(unknown.issue).toBe('unknown_draft');

    // Observe eligible stage + invalid plan (call 2)
    const app = makeApp();
    const { packageBytes } = await import('@tano.page/kernel');
    const { sha256HexBytes } = await import('../kernel-host/factory/sandbox-loader');
    stagedHash = await sha256HexBytes(packageBytes(app));
    await gate.observeStageCheck(app, { errors: [], warnings: [] });
    await fake.invoke({ kind: 'capability', name: 'kernel.modules', method: 'stage', args: [{ pkg: app }] });

    const badPlan = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'probe',
      args: ['draft-1', { id: 'local.other', steps: [{ node: 'count', label: '0' }] }],
    })) as ProbeResult;
    expect(badPlan.ok).toBe(false);
    expect(badPlan.phase).toBe('plan');
    expect(badPlan.issue).toBe('id_mismatch');

    // Call 3 exceeds maxCallsPerTurn=2 -> quota rejected
    const overQuota = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'probe',
      args: ['draft-1', { id: 'local.counter', steps: [{ node: 'count', label: '0' }] }],
    })) as ProbeResult;
    expect(overQuota.ok).toBe(false);
    expect(overQuota.phase).toBe('quota');
    expect(overQuota.issue).toBe('probe_quota_exceeded');

    expect(gate.telemetry()).toEqual({ calls: 2, passes: 0, failures: 2 });

    // End turn wipes staged drafts and rejects subsequent calls
    gate.endTurn();
    const afterEnd = (await fake.invoke({
      kind: 'capability', name: 'kernel.modules', method: 'probe',
      args: ['draft-1', { id: 'local.counter', steps: [{ node: 'count', label: '0' }] }],
    })) as ProbeResult;
    expect(afterEnd.ok).toBe(false);
    expect(afterEnd.issue).toBe('no_active_turn');
  });
});
