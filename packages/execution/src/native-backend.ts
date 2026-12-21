// SPDX-License-Identifier: Apache-2.0
import { ExecutionSubmissionRejected } from './controller';
import type {
  ExecutionBackend,
  ExecutionBackendDescriptor,
  ExecutionJobRequest,
  ExecutionJobState,
  ExecutionLogPage,
  ExecutionReceipt,
} from '@tano.page/protocol/execution';

export type NativeExecutionInvoke = <T = unknown>(
  command: string,
  args?: Record<string, unknown>,
) => Promise<T>;

const CAPABILITY_ABSENT_MARKER = '[tano-host:capability-absent]';

export function isCapabilityAbsentError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes(CAPABILITY_ABSENT_MARKER);
}

/**
 * Lists desktop native execution backends (`local-container` and `local-process`).
 * Gracefully degrades to an empty list when the host was built without the `execution` feature.
 */
export async function listNativeExecutionBackends(
  invoke: NativeExecutionInvoke,
): Promise<readonly ExecutionBackendDescriptor[]> {
  try {
    return await invoke<ExecutionBackendDescriptor[]>('execution_list_backends');
  } catch (error) {
    if (isCapabilityAbsentError(error)) return [];
    throw error;
  }
}

export interface NativeExecutionBackendOptions {
  readonly descriptor: ExecutionBackendDescriptor;
  readonly invoke: NativeExecutionInvoke;
  readonly resolveWorkspaceRoot?: () => string | undefined;
  readonly resolveImage?: (request: ExecutionJobRequest) => string | undefined;
}

/**
 * Adapts a desktop native Tauri execution backend (`tano-native` `execution` feature)
 * to the standard `ExecutionBackend` contract.
 */
export function createNativeExecutionBackend(
  options: NativeExecutionBackendOptions,
): ExecutionBackend {
  const { descriptor, invoke } = options;
  // Keep the identity even if the IPC reply is lost. A retry of cancellation
  // must target the same submission and never adopt another adapter's job.
  const submissions = new Map<string, string>();
  function owner(jobId: string) {
    const submissionId = submissions.get(jobId);
    if (!submissionId) throw new Error('Unknown native execution submission');
    return submissionId;
  }

  return {
    descriptor,
    async submit(jobId, request) {
      if (submissions.has(jobId)) throw new ExecutionSubmissionRejected('Duplicate native execution jobId: ' + jobId);
      const submissionId = crypto.randomUUID();
      submissions.set(jobId, submissionId);
      await invoke<void>('execution_submit', {
        submissionId,
        request: {
          jobId,
          backendId: descriptor.id,
          backendKind: descriptor.kind,
          image: options.resolveImage?.(request),
          command: request.command,
          args: [...request.args],
          workdir: request.workdir,
          workspaceRoot: options.resolveWorkspaceRoot?.(),
          envAllowlist: request.envAllowlist ? [...request.envAllowlist] : undefined,
          inputs: [...request.inputs],
          workspaceAccess: request.workspaceAccess,
          limits: request.limits,
        },
      }).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        if (message.startsWith('[tano-execution:not-accepted] ') ||
            message === 'Duplicate native execution jobId: ' + jobId) {
          throw new ExecutionSubmissionRejected(message);
        }
        throw error;
      });
    },
    async status(jobId) {
      const res = await invoke<{ state: ExecutionJobState | 'pending'; receipt?: ExecutionReceipt }>(
        'execution_status',
        { jobId, submissionId: owner(jobId) },
      );
      return {
        state: res.state === 'pending' ? 'queued' : res.state,
        ...(res.receipt ? { receipt: res.receipt } : {}),
      };
    },
    async logs(jobId, afterCursor, maxBytes) {
      return invoke<ExecutionLogPage>('execution_logs', {
        jobId,
        submissionId: owner(jobId),
        afterCursor,
        maxBytes,
      });
    },
    async cancel(jobId, reason) {
      await invoke<void>('execution_cancel', { jobId, reason, submissionId: owner(jobId) });
    },
    async readArtifact(jobId, relativePath) {
      const bytes = await invoke<number[]>('execution_read_artifact', { jobId, relativePath, submissionId: owner(jobId) });
      return new Uint8Array(bytes);
    },
  };
}
