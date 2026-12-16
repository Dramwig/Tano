// SPDX-License-Identifier: Apache-2.0
import type {
  ExecutionArtifact,
  ExecutionBackend,
  ExecutionBackendDescriptor,
  ExecutionBackendKind,
  ExecutionJobRequest,
  ExecutionJobState,
  ExecutionReceipt,
} from '@tano.page/protocol/execution';
import { BoundedExecutionLogBuffer } from './log-buffer';

export interface MockExecutionRunContext {
  readonly jobId: string;
  readonly request: ExecutionJobRequest;
  readonly signal: AbortSignal;
  log(stream: 'stdout' | 'stderr' | 'system', text: string): void;
  addArtifact(artifact: ExecutionArtifact, bytes: Uint8Array): void;
}

export interface MockExecutionRunResult {
  readonly exitCode: number;
  readonly error?: string;
  readonly inputHashDrifted?: readonly string[];
  readonly runtimeDigest?: string;
}

export interface MockExecutionBackendOptions {
  readonly id?: string;
  readonly kind?: ExecutionBackendKind;
  readonly label?: string;
  readonly platforms?: ExecutionBackendDescriptor['platforms'];
  readonly handler?: (ctx: MockExecutionRunContext) => Promise<MockExecutionRunResult>;
}

/**
 * Deterministic in-memory ExecutionBackend for unit tests and X1 end-to-end flows.
 */
export function createMockExecutionBackend(options: MockExecutionBackendOptions = {}): ExecutionBackend {
  const id = options.id ?? 'mock-container';
  const kind: ExecutionBackendKind = options.kind ?? 'local-container';

  const descriptor: ExecutionBackendDescriptor = {
    id,
    kind,
    label: options.label ?? 'Mock Container Backend',
    available: true,
    platforms: options.platforms ?? ['desktop', 'web', 'mobile'],
    capabilities: {
      gpu: false,
      networkPolicies: ['none', 'restricted'],
      workspaceAccessModes: ['none', 'read-only-snapshot', 'read-only-mount'],
      supportsReconnect: true,
      maxTimeoutMs: 300_000,
    },
  };

  interface JobRecord {
    state: ExecutionJobState;
    controller: AbortController;
    logs: BoundedExecutionLogBuffer;
    artifacts: Map<string, Uint8Array>;
    receipt?: ExecutionReceipt;
  }

  const jobs = new Map<string, JobRecord>();

  const defaultHandler = async (ctx: MockExecutionRunContext): Promise<MockExecutionRunResult> => {
    ctx.log('stdout', `Executed: ${ctx.request.command} ${ctx.request.args.join(' ')}\n`);
    return { exitCode: 0 };
  };

  return {
    descriptor,
    async submit(jobId, request) {
      const controller = new AbortController();
      const logs = new BoundedExecutionLogBuffer(jobId, request.limits.maxLogBytes);
      const artifacts = new Map<string, Uint8Array>();
      const artifactMeta: ExecutionArtifact[] = [];
      const record: JobRecord = {
        state: 'running',
        controller,
        logs,
        artifacts,
      };
      jobs.set(jobId, record);

      const startedAt = new Date().toISOString();
      const startedMs = Date.now();
      const handler = options.handler ?? defaultHandler;

      const timer = setTimeout(() => {
        if (record.state === 'running') {
          record.state = 'timed_out';
          logs.append('system', `Job ${jobId} timed out after ${request.limits.timeoutMs}ms\n`);
          controller.abort(new Error('Execution timed out'));
        }
      }, request.limits.timeoutMs);

      void (async () => {
        try {
          const result = await handler({
            jobId,
            request,
            signal: controller.signal,
            log(stream, text) {
              logs.append(stream, text);
            },
            addArtifact(artifact, bytes) {
              artifactMeta.push(artifact);
              artifacts.set(artifact.relativePath, new Uint8Array(bytes));
            },
          });
          clearTimeout(timer);
          if (record.state !== 'running') return;
          record.state = result.exitCode === 0 ? 'succeeded' : 'failed';
          record.receipt = {
            jobId,
            backendId: id,
            backendKind: kind,
            ...(result.runtimeDigest ? { runtimeDigest: result.runtimeDigest } : {}),
            ...(request.workdir ? { workdir: request.workdir } : {}),
            command: request.command,
            args: request.args,
            exitCode: result.exitCode,
            startedAt,
            finishedAt: new Date().toISOString(),
            inputs: request.inputs,
            ...(result.inputHashDrifted?.length ? { inputHashDrifted: result.inputHashDrifted } : {}),
            artifacts: artifactMeta,
            usage: {
              cpuSeconds: 0.1,
              durationMs: Math.max(0, Date.now() - startedMs),
            },
            ...(result.error ? { error: result.error } : {}),
          };
        } catch (error) {
          clearTimeout(timer);
          if (record.state !== 'running') return;
          record.state = controller.signal.aborted ? 'cancelled' : 'failed';
          record.receipt = {
            jobId,
            backendId: id,
            backendKind: kind,
            ...(request.workdir ? { workdir: request.workdir } : {}),
            command: request.command,
            args: request.args,
            exitCode: null,
            startedAt,
            finishedAt: new Date().toISOString(),
            inputs: request.inputs,
            artifacts: artifactMeta,
            usage: {
              cpuSeconds: 0,
              durationMs: Math.max(0, Date.now() - startedMs),
            },
            error: error instanceof Error ? error.message : String(error),
          };
        }
      })();
    },

    async status(jobId) {
      const record = jobs.get(jobId);
      if (!record) throw new Error(`Unknown mock execution job: ${jobId}`);
      return { state: record.state, ...(record.receipt ? { receipt: record.receipt } : {}) };
    },

    async logs(jobId, afterCursor, maxBytes) {
      const record = jobs.get(jobId);
      if (!record) throw new Error(`Unknown mock execution job: ${jobId}`);
      const done = record.state !== 'running' && record.state !== 'queued';
      return record.logs.read(afterCursor, maxBytes, done);
    },

    async cancel(jobId, reason) {
      const record = jobs.get(jobId);
      if (!record) return;
      if (record.state === 'running' || record.state === 'queued') {
        record.state = 'cancelled';
        record.logs.append('system', `Cancelled${reason ? `: ${reason}` : ''}\n`);
        record.controller.abort(new Error(reason ?? 'Cancelled'));
      }
    },

    async readArtifact(jobId, relativePath) {
      const record = jobs.get(jobId);
      const bytes = record?.artifacts.get(relativePath);
      if (!bytes) throw new Error(`Mock artifact not found: ${jobId}/${relativePath}`);
      return new Uint8Array(bytes);
    },
  };
}
