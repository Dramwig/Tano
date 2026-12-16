// SPDX-License-Identifier: Apache-2.0
import {
  validateArtifactRelativePath,
  type ExecutionArtifact,
  type ExecutionBackend,
  type ExecutionBackendDescriptor,
  type ExecutionJobRequest,
  type ExecutionJobState,
  type ExecutionLogPage,
  type ExecutionReceipt,
} from '@tano.page/protocol/execution';

export interface SshExecutionHostConfig {
  readonly hostId: string;
  readonly label: string;
  readonly hostname: string;
  readonly port?: number;
  readonly username: string;
  readonly remoteStagingBase?: string;
  readonly gpu?: boolean;
  readonly available?: boolean;
  readonly unavailableReason?: string;
}

export interface SshRemoteStatus {
  readonly state: ExecutionJobState;
  readonly exitCode?: number | null;
  readonly artifacts?: readonly ExecutionArtifact[];
  readonly runtimeDigest?: string;
  readonly error?: string;
  readonly cpuSeconds?: number;
  readonly gpuSeconds?: number;
  readonly durationMs?: number;
}

/**
 * Transport port reusing `tano.ssh` authenticated host sessions and credentials.
 */
export interface SshExecutionTransport {
  startRemoteCommand(params: {
    readonly hostId: string;
    readonly jobId: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly workdir?: string;
    readonly stagingDir: string;
    readonly envAllowlist?: readonly string[];
    readonly timeoutMs: number;
  }): Promise<void>;
  pollRemoteStatus(hostId: string, jobId: string): Promise<SshRemoteStatus>;
  readRemoteLogs(
    hostId: string,
    jobId: string,
    afterCursor: number,
    maxBytes?: number,
  ): Promise<ExecutionLogPage>;
  sendRemoteCancel(hostId: string, jobId: string, reason?: string): Promise<void>;
  pullRemoteArtifact(hostId: string, jobId: string, relativePath: string): Promise<Uint8Array>;
}

export interface RemoteSshExecutionBackendOptions {
  readonly host: SshExecutionHostConfig;
  readonly transport: SshExecutionTransport;
}

/**
 * ADR 0004 X3: Remote SSH execution backend (`remote-ssh`).
 * Reuses `tano.ssh` hosts/credentials, supports cursor-based reconnect,
 * remote cancel signals, and safe staging artifact pull-back.
 */
export function createRemoteSshExecutionBackend(
  options: RemoteSshExecutionBackendOptions,
): ExecutionBackend & {
  reconnect(jobId: string, lastCursor: number, maxBytes?: number): Promise<{
    readonly status: { state: ExecutionJobState; receipt?: ExecutionReceipt };
    readonly logs: ExecutionLogPage;
  }>;
} {
  const { host, transport } = options;
  const backendId = `remote-ssh:${host.hostId}`;
  const stagingBase = host.remoteStagingBase ?? '~/.cache/tano-execution/jobs';

  const descriptor: ExecutionBackendDescriptor = {
    id: backendId,
    kind: 'remote-ssh',
    label: `${host.label} (${host.username}@${host.hostname})`,
    available: host.available ?? true,
    ...(host.unavailableReason ? { unavailableReason: host.unavailableReason } : {}),
    platforms: ['desktop', 'web', 'mobile'],
    capabilities: {
      gpu: Boolean(host.gpu),
      networkPolicies: ['none', 'restricted', 'full'],
      workspaceAccessModes: ['none', 'read-only-snapshot', 'read-only-mount'],
      supportsReconnect: true,
      maxTimeoutMs: 24 * 3_600_000,
    },
  };

  interface RemoteMeta {
    readonly request: ExecutionJobRequest;
    readonly startedAt: string;
    readonly stagingDir: string;
  }
  const jobMeta = new Map<string, RemoteMeta>();

  async function buildStatus(jobId: string): Promise<{ state: ExecutionJobState; receipt?: ExecutionReceipt }> {
    const remote = await transport.pollRemoteStatus(host.hostId, jobId);
    const meta = jobMeta.get(jobId);
    const isTerminal =
      remote.state === 'succeeded' ||
      remote.state === 'failed' ||
      remote.state === 'cancelled' ||
      remote.state === 'timed_out';
    if (!isTerminal) {
      return { state: remote.state };
    }
    const receipt: ExecutionReceipt = {
      jobId,
      backendId,
      backendKind: 'remote-ssh',
      ...(remote.runtimeDigest ? { runtimeDigest: remote.runtimeDigest } : {}),
      ...(meta?.request.workdir ? { workdir: meta.request.workdir } : {}),
      command: meta?.request.command ?? 'remote',
      args: meta?.request.args ?? [],
      exitCode: remote.exitCode ?? null,
      startedAt: meta?.startedAt ?? new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      inputs: meta?.request.inputs ?? [],
      artifacts: (remote.artifacts ?? []).filter((a) => validateArtifactRelativePath(a.relativePath).ok),
      usage: {
        cpuSeconds: remote.cpuSeconds ?? 0,
        ...(remote.gpuSeconds !== undefined ? { gpuSeconds: remote.gpuSeconds } : {}),
        durationMs: remote.durationMs ?? 0,
      },
      ...(remote.error ? { error: remote.error } : {}),
    };
    return { state: remote.state, receipt };
  }

  return {
    descriptor,
    async submit(jobId, request) {
      const stagingDir = `${stagingBase}/${jobId}/staging`;
      jobMeta.set(jobId, {
        request,
        startedAt: new Date().toISOString(),
        stagingDir,
      });
      await transport.startRemoteCommand({
        hostId: host.hostId,
        jobId,
        command: request.command,
        args: request.args,
        workdir: request.workdir,
        stagingDir,
        envAllowlist: request.envAllowlist,
        timeoutMs: request.limits.timeoutMs,
      });
    },
    status: buildStatus,
    async logs(jobId, afterCursor, maxBytes) {
      return transport.readRemoteLogs(host.hostId, jobId, afterCursor, maxBytes);
    },
    async cancel(jobId, reason) {
      await transport.sendRemoteCancel(host.hostId, jobId, reason);
    },
    async readArtifact(jobId, relativePath) {
      const check = validateArtifactRelativePath(relativePath);
      if (!check.ok) {
        throw new Error(`Unsafe remote artifact path "${relativePath}": ${check.errors.join('; ')}`);
      }
      return transport.pullRemoteArtifact(host.hostId, jobId, relativePath);
    },
    async reconnect(jobId, lastCursor, maxBytes) {
      const [status, logs] = await Promise.all([
        buildStatus(jobId),
        transport.readRemoteLogs(host.hostId, jobId, lastCursor, maxBytes),
      ]);
      return { status, logs };
    },
  };
}
