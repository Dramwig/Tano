// SPDX-License-Identifier: Apache-2.0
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

  return {
    descriptor,
    async submit(jobId, request) {
      await invoke<void>('execution_submit', {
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
      });
    },
    async status(jobId) {
      const res = await invoke<{ state: ExecutionJobState | 'pending'; receipt?: ExecutionReceipt }>(
        'execution_status',
        { jobId },
      );
      return {
        state: res.state === 'pending' ? 'queued' : res.state,
        ...(res.receipt ? { receipt: res.receipt } : {}),
      };
    },
    async logs(jobId, afterCursor, maxBytes) {
      return invoke<ExecutionLogPage>('execution_logs', {
        jobId,
        afterCursor,
        maxBytes,
      });
    },
    async cancel(jobId, reason) {
      await invoke<void>('execution_cancel', { jobId, reason });
    },
    async readArtifact(jobId, relativePath) {
      const bytes = await invoke<number[]>('execution_read_artifact', { jobId, relativePath });
      return new Uint8Array(bytes);
    },
  };
}
