// SPDX-License-Identifier: Apache-2.0
import type { ExecutionJobRequest, ExecutionLogPage } from '@tano.page/protocol/execution';
import { describe, expect, it, vi } from 'vitest';
import {
  createExecutionArtifactBridge,
  createExecutionController,
  createNativeExecutionBackend,
  createRemoteSshExecutionBackend,
  listNativeExecutionBackends,
  type SshExecutionTransport,
} from './index';

function sshRequest(overrides: Partial<ExecutionJobRequest> = {}): ExecutionJobRequest {
  return {
    backendId: 'remote-ssh:gpu-node-1',
    backendKind: 'remote-ssh',
    command: 'python3',
    args: ['plot.py'],
    inputs: [{ fileId: 'f-csv', path: 'data/metrics.csv', baseHash: 'sha256:metrics-v1' }],
    workspaceAccess: 'read-only-snapshot',
    limits: {
      timeoutMs: 60_000,
      maxMemoryMb: 4096,
      maxCpuCores: 4,
      gpu: true,
      networkPolicy: 'none',
      maxArtifactBytes: 5 * 1024 * 1024,
      maxLogBytes: 64 * 1024,
    },
    workspaceTrusted: true,
    requestedBy: 'human',
    ...overrides,
  };
}

describe('ADR 0004 X2/X3: Native adapter & Remote SSH execution backend', () => {
  it('degrades gracefully when native host returns [tano-host:capability-absent]', async () => {
    const absentInvoke = vi.fn(async () => {
      throw new Error('[tano-host:capability-absent] native.execution is not compiled');
    });
    const list = await listNativeExecutionBackends(absentInvoke);
    expect(list).toEqual([]);
  });

  it('forwards native backend commands cleanly through invoke', async () => {
    const calls: string[] = [];
    const invoke = vi.fn(async (cmd: string) => {
      calls.push(cmd);
      if (cmd === 'execution_status') return { state: 'succeeded' };
      if (cmd === 'execution_logs') return { jobId: 'j1', chunks: [], nextCursor: 0, done: true };
      if (cmd === 'execution_read_artifact') return [65, 66, 67];
      return undefined;
    }) as unknown as import('./index').NativeExecutionInvoke;
    const backend = createNativeExecutionBackend({
      descriptor: {
        id: 'local-process',
        kind: 'local-process',
        label: 'Local Process',
        available: true,
        platforms: ['desktop'],
        capabilities: {
          gpu: false,
          networkPolicies: ['full'],
          workspaceAccessModes: ['none', 'read-only-mount'],
          supportsReconnect: true,
        },
      },
      invoke,
      resolveWorkspaceRoot: () => 'C:/ws',
    });

    await backend.submit('j1', sshRequest({ backendId: 'local-process', backendKind: 'local-process' }));
    const status = await backend.status('j1');
    const logs = await backend.logs('j1', 0);
    const bytes = await backend.readArtifact!('j1', 'out.txt');
    await backend.cancel('j1', 'done');

    const ids = vi.mocked(invoke).mock.calls.map(([, args]) => args?.submissionId);
    expect(ids[0]).toEqual(expect.any(String));
    expect(new Set(ids).size).toBe(1);
    expect(status.state).toBe('succeeded');
    expect(logs.done).toBe(true);
    expect(new TextDecoder().decode(bytes)).toBe('ABC');
    expect(calls).toEqual([
      'execution_submit',
      'execution_status',
      'execution_logs',
      'execution_read_artifact',
      'execution_cancel',
    ]);
  });

  it('maps native pending confirmation state to queued until the native OS dialog resolves', async () => {
    let nativeState: 'pending' | 'running' | 'cancelled' = 'pending';
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'execution_status') {
        return { state: nativeState };
      }
      return undefined;
    }) as unknown as import('./index').NativeExecutionInvoke;

    const backend = createNativeExecutionBackend({
      descriptor: {
        id: 'local-process',
        kind: 'local-process',
        label: 'Local Process',
        available: true,
        platforms: ['desktop'],
        capabilities: {
          gpu: false,
          networkPolicies: ['full'],
          workspaceAccessModes: ['none', 'read-only-mount'],
          supportsReconnect: true,
        },
      },
      invoke,
    });

    const controller = createExecutionController({
      platform: 'desktop',
      createJobId: () => 'native-pending-1',
    });
    controller.registerBackend(backend);

    const pendingUx = await controller.submit(
      sshRequest({ backendId: 'local-process', backendKind: 'local-process' }),
    );
    expect(pendingUx.state).toBe('pending_approval');

    // Frontend UX approval dispatches to native; refresh observes native `pending` mapped to `queued`
    await controller.approve('native-pending-1', 'human');
    const queuedInNative = await controller.refresh('native-pending-1');
    expect(queuedInNative.state).toBe('queued');

    // User denies in native OS dialog -> transitions cleanly from `queued` to `cancelled`
    nativeState = 'cancelled';
    const rejectedInNative = await controller.refresh('native-pending-1');
    expect(rejectedInNative.state).toBe('cancelled');
  });

  it('runs remote-ssh jobs with reconnect cursor resume, remote cancel, and safe artifact write-back', async () => {
    const remoteLogs: ExecutionLogPage['chunks'] = [
      { jobId: 'ssh-1', cursor: 1, stream: 'stdout', text: 'epoch 1\n', timestamp: '2026-12-17T00:00:01Z' },
      { jobId: 'ssh-1', cursor: 2, stream: 'stdout', text: 'epoch 2\n', timestamp: '2026-12-17T00:00:02Z' },
    ];
    let remoteState: 'running' | 'succeeded' | 'cancelled' = 'running';
    const cancelledCalls: Array<{ hostId: string; jobId: string }> = [];

    const transport: SshExecutionTransport = {
      async startRemoteCommand() {
        remoteState = 'running';
      },
      async pollRemoteStatus() {
        return {
          state: remoteState,
          exitCode: remoteState === 'succeeded' ? 0 : null,
          gpuSeconds: 1.5,
          durationMs: 2500,
          artifacts:
            remoteState === 'succeeded'
              ? [
                  {
                    relativePath: 'figures/loss.png',
                    mimeType: 'image/png',
                    bytes: 4,
                    sha256: 'img-sha',
                    previewKind: 'image',
                  },
                  {
                    relativePath: '../malicious.sh',
                    mimeType: 'text/plain',
                    bytes: 10,
                    sha256: 'bad',
                    previewKind: 'text-diff',
                  },
                ]
              : [],
        };
      },
      async readRemoteLogs(_hostId, jobId, afterCursor) {
        const chunks = remoteLogs.filter((c) => c.cursor > afterCursor);
        const nextCursor = chunks.length ? chunks[chunks.length - 1].cursor : afterCursor;
        return { jobId, chunks, nextCursor, done: remoteState !== 'running' };
      },
      async sendRemoteCancel(hostId, jobId) {
        cancelledCalls.push({ hostId, jobId });
        remoteState = 'cancelled';
      },
      async pullRemoteArtifact(_hostId, _jobId, relativePath) {
        if (relativePath === 'figures/loss.png') return new Uint8Array([137, 80, 78, 71]);
        throw new Error('not found');
      },
    };

    const sshBackend = createRemoteSshExecutionBackend({
      host: {
        hostId: 'gpu-node-1',
        label: 'Lab GPU',
        hostname: '10.0.0.8',
        username: 'researcher',
        gpu: true,
      },
      transport,
    });

    const controller = createExecutionController({
      platform: 'desktop',
      createJobId: () => 'ssh-1',
    });
    controller.registerBackend(sshBackend);

    const pending = await controller.submit(sshRequest());
    await controller.approve(pending.jobId, 'human');

    // Read initial cursor = 1, simulate reconnect from cursor 1 after job finishes
    const firstLogs = await controller.logs('ssh-1', 0);
    expect(firstLogs.nextCursor).toBe(2);

    remoteState = 'succeeded';
    const reconnected = await sshBackend.reconnect('ssh-1', 1);
    expect(reconnected.status.state).toBe('succeeded');
    // Unsafe `../malicious.sh` filtered out from receipt automatically
    expect(reconnected.status.receipt?.artifacts.map((a) => a.relativePath)).toEqual([
      'figures/loss.png',
    ]);
    expect(reconnected.logs.chunks.map((c) => c.cursor)).toEqual([2]);

    const finished = await controller.refresh('ssh-1');
    expect(finished.receipt?.usage.gpuSeconds).toBe(1.5);

    // Pull artifact & write back conditionally via workspace bridge
    const bridge = createExecutionArtifactBridge({
      workspaceWriter: {
        async writeIfMatch() {
          return { status: 'written', newHash: 'sha256:loss-v1' };
        },
      },
    });
    const adopted = await bridge.adopt({
      receipt: finished.receipt!,
      selectedPaths: ['figures/loss.png'],
      readArtifactBytes: (p) => controller.readArtifact('ssh-1', p),
    });
    expect(adopted.outcomes).toEqual([
      { status: 'written', path: 'figures/loss.png', newHash: 'sha256:loss-v1' },
    ]);

    // Unsafe path directly on backend is rejected
    await expect(sshBackend.readArtifact!('ssh-1', '../malicious.sh')).rejects.toThrow(
      /Unsafe remote artifact path/,
    );

    // Cancel propagates to transport
    const job2 = await createExecutionController({
      platform: 'mobile',
      createJobId: () => 'ssh-2',
    });
    job2.registerBackend(sshBackend);
    const p2 = await job2.submit(sshRequest());
    await job2.approve(p2.jobId, 'human');
    await job2.cancel('ssh-2', 'abort');
    expect(cancelledCalls).toEqual([{ hostId: 'gpu-node-1', jobId: 'ssh-2' }]);
  });
});

it.each(['Duplicate native execution jobId: shared', '[tano-execution:not-accepted] invalid staging'])(
  'never cancels or reads another job on explicit refusal: %s', async reason => {
    const invoke = vi.fn(async () => { throw reason; });
    const backend = createNativeExecutionBackend({
      descriptor: {
        id: 'local-process',
        kind: 'local-process',
        label: 'Local Process',
        available: true,
        platforms: ['desktop'],
        capabilities: {
          gpu: false,
          networkPolicies: ['full'],
          workspaceAccessModes: ['none', 'read-only-mount'],
          supportsReconnect: true,
        },
      },
      invoke,
    });
    const controller = createExecutionController({ platform: 'desktop', createJobId: () => 'shared' });
    controller.registerBackend(backend);
    await controller.submit(sshRequest({ backendId: 'local-process', backendKind: 'local-process' }));
    await controller.logs('shared');
    const approved = controller.approve('shared', 'human');
    const cancelled = controller.cancelAllActive();
    await cancelled;
    expect((await approved).state).toBe('failed');
    await controller.logs('shared');
    await expect(controller.readArtifact('shared', 'out')).rejects.toThrow();
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenCalledWith('execution_submit', expect.anything());
  },
);

it('binds compensating cancellation to its own submission across adapters and retries', async () => {
  const descriptor = {
    id: 'local-process', kind: 'local-process', label: 'Local Process', available: true, platforms: ['desktop'],
    capabilities: { gpu: false, networkPolicies: ['full'], workspaceAccessModes: ['none'], supportsReconnect: true },
  } as const;
  let owner: unknown;
  const attempts: unknown[] = [];
  const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
    expect(args.submissionId).toEqual(expect.any(String));
    if (command === 'execution_submit') {
      if (owner) throw new Error('IPC reply lost');
      owner = args.submissionId;
    } else if (command === 'execution_cancel') {
      attempts.push(args.submissionId);
      if (args.submissionId !== owner) throw new Error('Execution submission does not match');
    } else throw new Error('Unexpected command');
  }) as unknown as import('./index').NativeExecutionInvoke;
  const first = createNativeExecutionBackend({ descriptor, invoke });
  const second = createNativeExecutionBackend({ descriptor, invoke });
  const request = sshRequest({ backendId: descriptor.id, backendKind: descriptor.kind });
  await first.submit('same', request);
  await expect(first.submit('same', request)).rejects.toThrow('Duplicate');
  await expect(second.cancel('same')).rejects.toThrow('Unknown');
  const c = createExecutionController({ platform: 'desktop', createJobId: () => 'same' });
  c.registerBackend(second);
  await c.submit(request);
  await expect(c.approve('same', 'human')).rejects.toThrow('does not match');
  await expect(c.cancel('same')).rejects.toThrow('does not match');
  expect(c.getJob('same')?.state).toBe('queued');
  await first.cancel('same');
  expect(attempts).toHaveLength(3);
  expect(attempts[0]).not.toBe(owner);
  expect(attempts).toEqual([attempts[0], attempts[0], owner]);
});
