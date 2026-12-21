// SPDX-License-Identifier: Apache-2.0
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import type { ExecutionJobRequest } from '@tano.page/protocol/execution';
import { describe, expect, it, vi } from 'vitest';
import {
  BoundedExecutionLogBuffer,
  EXECUTION_CAPABILITIES,
  EXECUTION_MODULE_ID,
  createExecutionArtifactBridge,
  createExecutionController,
  createExecutionKernelModule,
  createMemoryArtifactStore,
  createMockExecutionBackend,
} from './index';

function sampleRequest(overrides: Partial<ExecutionJobRequest> = {}): ExecutionJobRequest {
  return {
    backendId: 'mock-container',
    backendKind: 'local-container',
    command: 'python3',
    args: ['train.py'],
    inputs: [{ fileId: 'f1', path: 'data/sample.csv', baseHash: 'hash-v1' }],
    workspaceAccess: 'read-only-mount',
    limits: {
      timeoutMs: 5_000,
      maxMemoryMb: 512,
      maxCpuCores: 2,
      networkPolicy: 'none',
      maxArtifactBytes: 1024 * 1024,
      maxLogBytes: 128,
    },
    workspaceTrusted: true,
    requestedBy: 'agent',
    agentId: 'assistant',
    ...overrides,
  };
}

const waitTick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('@tano.page/execution (ADR 0004 X1)', () => {
  it('enforces bounded ring log buffer truncation and cursor-based incremental reads', () => {
    const buf = new BoundedExecutionLogBuffer('job-1', 20);
    buf.append('stdout', '0123456789'); // 10 bytes, cursor 1
    buf.append('stdout', 'abcdefghij'); // 10 bytes, cursor 2
    buf.append('stderr', 'KLMNOPQRST'); // 10 bytes, evicts cursor 1, cursor 3

    expect(buf.isTruncated).toBe(true);
    const page1 = buf.read(0, 15, false);
    expect(page1.chunks.map((c) => c.cursor)).toEqual([2]);
    expect(page1.nextCursor).toBe(2);

    const page2 = buf.read(page1.nextCursor, 100, true);
    expect(page2.chunks.map((c) => c.cursor)).toEqual([3]);
    expect(page2.chunks[0].text).toBe('KLMNOPQRST');
    expect(page2.done).toBe(true);
  });

  it('runs approval -> queued -> running -> succeeded, rejection, cancellation, and timeout transitions', async () => {
    const encoder = new TextEncoder();
    const backend = createMockExecutionBackend({
      id: 'mock-container',
      kind: 'local-container',
      async handler(ctx) {
        if (ctx.request.args[0] === 'hang') {
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return { exitCode: 130 };
        }
        ctx.log('stdout', 'step 1\n');
        ctx.addArtifact(
          {
            relativePath: 'outputs/summary.md',
            mimeType: 'text/markdown',
            bytes: 12,
            sha256: 'deadbeef',
            previewKind: 'text-diff',
            textDiff: '+result: 42\n',
          },
          encoder.encode('# result: 42'),
        );
        return { exitCode: 0 };
      },
    });

    const completed: string[] = [];
    const controller = createExecutionController({
      platform: 'desktop',
      onJobCompleted: (job) => completed.push(`${job.jobId}:${job.state}`),
    });
    controller.registerBackend(backend);

    // 1. Approval -> succeeded with logs & artifact
    const pending = await controller.submit(sampleRequest());
    expect(pending.state).toBe('pending_approval');
    expect(pending.riskLevel).toBe('sandboxed_compute');

    const running = await controller.approve(pending.jobId, 'human');
    expect(running.state).toBe('running');
    await waitTick();
    const finished = await controller.refresh(pending.jobId);
    expect(finished.state).toBe('succeeded');
    expect(finished.receipt?.artifacts).toHaveLength(1);
    const logs = await controller.logs(pending.jobId, 0);
    expect(logs.chunks[0].text).toContain('step 1');

    // 2. Rejection -> cancelled
    const rejectedPending = await controller.submit(sampleRequest());
    const rejected = await controller.reject(rejectedPending.jobId, 'User declined');
    expect(rejected.state).toBe('cancelled');

    // 3. Running -> cancelled
    const cancelPending = await controller.submit(sampleRequest({ args: ['hang'] }));
    await controller.approve(cancelPending.jobId, 'human');
    const cancelled = await controller.cancel(cancelPending.jobId, 'Stop now');
    expect(cancelled.state).toBe('cancelled');

    // 4. Running -> timed_out
    const timeoutPending = await controller.submit(
      sampleRequest({
        args: ['hang'],
        limits: { ...sampleRequest().limits, timeoutMs: 30 },
      }),
    );
    await controller.approve(timeoutPending.jobId, 'human');
    await waitTick(60);
    const timedOut = await controller.refresh(timeoutPending.jobId);
    expect(timedOut.state).toBe('timed_out');

    expect(completed).toEqual([
      `${pending.jobId}:succeeded`,
      `${rejectedPending.jobId}:cancelled`,
      `${cancelPending.jobId}:cancelled`,
      `${timeoutPending.jobId}:timed_out`,
    ]);
  });

  it('rejects registering local backends on mobile platform', () => {
    const controller = createExecutionController({ platform: 'mobile' });
    const localBackend = createMockExecutionBackend({
      id: 'host-shell',
      kind: 'local-process',
    });
    expect(() => controller.registerBackend(localBackend)).toThrow(/forbidden on platform "mobile"/);
  });

  it('bridges artifact adoption with baseHash conflict preservation, provenance, and workspace-less degradation', async () => {
    const bytesMap = new Map<string, Uint8Array>([
      ['reports/ok.md', new TextEncoder().encode('ok')],
      ['reports/conflict.md', new TextEncoder().encode('new')],
    ]);
    const receipt = {
      jobId: 'job-art',
      backendId: 'mock-container',
      backendKind: 'local-container' as const,
      command: 'python3',
      args: ['run.py'],
      exitCode: 0,
      startedAt: '2026-12-17T00:00:00Z',
      finishedAt: '2026-12-17T00:00:01Z',
      inputs: [{ fileId: 'f1', path: 'data/in.csv', baseHash: 'h1' }],
      artifacts: [
        { relativePath: 'reports/ok.md', mimeType: 'text/markdown', bytes: 2, sha256: 'a', previewKind: 'text-diff' as const },
        { relativePath: 'reports/conflict.md', mimeType: 'text/markdown', bytes: 3, sha256: 'b', previewKind: 'text-diff' as const },
      ],
      usage: { cpuSeconds: 0.1, durationMs: 100 },
    };

    const recordRun = vi.fn(async () => ({ objectId: 'obj-run-1' }));
    const workspaceBridge = createExecutionArtifactBridge({
      workspaceWriter: {
        async writeIfMatch(relativePath, _bytes, expectedBaseHash) {
          if (relativePath === 'reports/conflict.md' && expectedBaseHash === 'stale-hash') {
            return {
              status: 'conflict',
              conflictPath: 'reports/conflict.conflict.md',
              reason: 'File changed externally while job ran',
            };
          }
          return { status: 'written', newHash: 'hash-v2' };
        },
      },
      provenanceRecorder: { recordRun },
    });

    const result = await workspaceBridge.adopt({
      receipt,
      selectedPaths: ['reports/ok.md', 'reports/conflict.md', '../escape.md', '.tano/config.json'],
      expectedHashes: { 'reports/conflict.md': 'stale-hash' },
      recordProvenance: true,
      readArtifactBytes: async (p) => bytesMap.get(p)!,
    });

    expect(result.outcomes).toEqual([
      { status: 'written', path: 'reports/ok.md', newHash: 'hash-v2' },
      {
        status: 'conflict',
        path: 'reports/conflict.md',
        conflictPath: 'reports/conflict.conflict.md',
        reason: 'File changed externally while job ran',
      },
      expect.objectContaining({ status: 'rejected', path: '../escape.md' }),
      expect.objectContaining({ status: 'rejected', path: '.tano/config.json' }),
    ]);
    expect(result.provenanceObjectId).toBe('obj-run-1');
    expect(recordRun).toHaveBeenCalledWith({ receipt, adoptedPaths: ['reports/ok.md'] });

    // Workspace-less degradation: stores cleanly in appDataStore without throwing
    const appDataStore = createMemoryArtifactStore();
    const standaloneBridge = createExecutionArtifactBridge({ appDataStore });
    const standaloneRes = await standaloneBridge.adopt({
      receipt,
      selectedPaths: ['reports/ok.md'],
      readArtifactBytes: async (p) => bytesMap.get(p)!,
    });
    expect(standaloneRes.outcomes).toEqual([
      {
        status: 'saved-app-data',
        path: 'reports/ok.md',
        storageKey: 'execution/jobs/job-art/artifacts/reports/ok.md',
      },
    ]);
    expect(appDataStore.entries.size).toBe(1);
  });

  it('integrates with kernel: bail before-submit, beforeDeactivate guard, and AUTP confirm-risk projection', async () => {
    const kernel = createKernel();
    const confirmDeactivate = vi
      .fn<() => 'veto' | 'cancel-running'>()
      .mockReturnValueOnce('veto')
      .mockReturnValueOnce('cancel-running');

    const backend = createMockExecutionBackend({
      id: 'mock-container',
      kind: 'local-container',
      async handler(ctx) {
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return { exitCode: 0 };
      },
    });

    const created = createExecutionKernelModule({
      platform: 'desktop',
      initialBackends: [backend],
      confirmDeactivate,
    });
    const detachPreflight = kernel.onBeforeDeactivate(created.beforeDeactivate);
    await kernel.load(created.module);

    // Attach a policy module subscribing to `before-submit` bail event
    await kernel.load({
      manifest: {
        id: 'policy.guard',
        version: '1.0.0',
        origin: 'factory',
        domain: 'trusted',
        abi: KERNEL_ABI_VERSION,
        requires: [{ name: EXECUTION_CAPABILITIES.runtime, intercepts: ['before-submit'] }],
      },
      activate(ctx) {
        ctx.onCapabilityEvent<{ request: ExecutionJobRequest }>(
          EXECUTION_CAPABILITIES.runtime,
          'before-submit',
          ({ request }) => {
            if (request.command === 'rm') return { deny: 'Destructive command blocked' };
            return undefined;
          },
        );
      },
    });

    const runtime = created.getRuntime()!;
    await expect(runtime.controller.submit(sampleRequest({ command: 'rm', args: ['-rf', '/'] }))).rejects.toThrow(
      /Destructive command blocked/,
    );

    const job = await runtime.controller.submit(sampleRequest());
    // AUTP projection marks approve action as confirm-risk & agentAllowed: false
    const autp = runtime.projectAutp();
    const approveBtn = autp.children?.[0].children?.find((n) => n.action?.id === 'execution.approve');
    expect(approveBtn?.action).toEqual({
      id: 'execution.approve',
      risk: 'confirm',
      agentAllowed: false,
    });

    await runtime.controller.approve(job.jobId, 'human');
    expect(runtime.controller.hasRunningJobs()).toBe(true);

    // First unload attempt is vetoed while job is running
    await expect(kernel.unload(EXECUTION_MODULE_ID, { reason: 'disable' })).rejects.toThrow(/while jobs are running/);
    expect(created.getRuntime()?.controller.hasRunningJobs()).toBe(true);

    // Second unload cancels running jobs and succeeds cleanly
    await kernel.unload(EXECUTION_MODULE_ID, { reason: 'disable' });
    expect(created.getRuntime()).toBeUndefined();
    detachPreflight();
  });
});

it('never dispatches a pending approval to a replacement registration with the same id', async () => {
  const controller = createExecutionController({ platform: 'desktop' });
  const backend = createMockExecutionBackend({ id: 'mock-container', kind: 'local-container' });
  const submit = vi.fn(async () => {});
  const shared = { ...backend, submit };
  const remove = controller.registerBackend(shared);
  const job = await controller.submit(sampleRequest());
  remove();
  controller.registerBackend(shared);
  const result = await controller.approve(job.jobId, 'human');
  expect(result.state).toBe('cancelled');
  expect(submit).not.toHaveBeenCalled();
});

it('cancels a dispatch still awaiting acceptance and never routes old jobs to a replacement', async () => {
  const controller = createExecutionController({ platform: 'desktop' });
  const backend = createMockExecutionBackend({ id: 'mock-container', kind: 'local-container' });
  let accept!: () => void;
  let running = false;
  const submit = async () => {
    await new Promise<void>(resolve => { accept = resolve; });
    running = true;
  };
  const cancel = vi.fn(async () => { running = false; });
  const remove = controller.registerBackend({ ...backend, submit, cancel });
  const job = await controller.submit(sampleRequest());
  const dispatch = controller.approve(job.jobId, 'human');
  const retire = controller.cancelAllActive();
  accept();
  await Promise.all([dispatch, retire]);
  expect(controller.getJob(job.jobId)?.state).toBe('cancelled');
  expect(running).toBe(false);
  remove();
  const logs = vi.fn(backend.logs);
  controller.registerBackend({ ...backend, logs });
  await controller.logs(job.jobId);
  expect(logs).not.toHaveBeenCalled();
});

it('keeps a terminal status and the latest log cursor when reads overlap', async () => {
  const controller = createExecutionController({ platform: 'desktop' });
  const backend = createMockExecutionBackend({ id: 'mock-container', kind: 'local-container' });
  let finish!: () => void;
  controller.registerBackend({
    ...backend, submit: async () => {},
    status: async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { state: 'succeeded' };
    },
    logs: async jobId => ({ jobId, chunks: [], nextCursor: 9, done: false }),
  });
  const job = await controller.submit(sampleRequest());
  await controller.approve(job.jobId, 'human');
  const reading = controller.refresh(job.jobId);
  await controller.logs(job.jobId);
  finish();
  expect(await reading).toMatchObject({ state: 'succeeded', cursor: 9 });
});

it.each([false, true])('cleans up a lost submit receipt and surfaces unconfirmed cancellation (%s)', async unavailable => {
  const controller = createExecutionController({ platform: 'desktop' });
  const backend = createMockExecutionBackend({ id: 'mock-container', kind: 'local-container' });
  let running = false;
  let lose!: () => void;
  const submit = async () => {
    running = true;
    await new Promise<void>(resolve => { lose = resolve; });
    throw Error('lost receipt');
  };
  const cancel = vi.fn(async () => {
    if (unavailable) throw Error('unreachable');
    running = false;
  });
  controller.registerBackend({ ...backend, submit, cancel });
  const job = await controller.submit(sampleRequest());
  const dispatch = controller.approve(job.jobId, 'human');
  const retiring = controller.cancelAllActive();
  const duplicate = controller.cancel(job.jobId);
  lose();
  const results = await Promise.allSettled([dispatch, retiring, duplicate]);
  expect(cancel).toHaveBeenCalledOnce();
  expect(running).toBe(unavailable);
  expect(controller.hasRunningJobs()).toBe(unavailable);
  expect(results.every(r => r.status === (unavailable ? 'rejected' : 'fulfilled'))).toBe(true);
  if (unavailable) {
    cancel.mockImplementation(async () => { running = false; });
    await controller.cancelAllActive();
    expect(running).toBe(false);
  }
  expect(controller.getJob(job.jobId)?.state).toBe('cancelled');
});

it('allocates distinct IDs across two controllers submitting in the same millisecond', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1234567890);
  try {
    const jobs = await Promise.all([0, 1].map(async () => {
      const controller = createExecutionController({ platform: 'desktop' });
      controller.registerBackend(createMockExecutionBackend({ id: 'mock-container', kind: 'local-container' }));
      return controller.submit(sampleRequest());
    }));
    expect(jobs[0].jobId).not.toBe(jobs[1].jobId);
  } finally { clock.mockRestore(); }
});
