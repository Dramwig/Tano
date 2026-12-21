// SPDX-License-Identifier: Apache-2.0
import {
  KERNEL_ABI_VERSION,
  type DeactivationReason,
  type KernelModule,
} from '@tano.page/kernel';
import type {
  ExecutionBackend,
  ExecutionJob,
  ExecutionJobRequest,
  ExecutionPlatform,
  ExecutionRiskAssessment,
} from '@tano.page/protocol/execution';
import { buildExecutionAutpNodes, type ExecutionAutpNode } from './autp-projection';
import {
  createExecutionController,
  type ExecutionBeforeSubmitDecision,
  type ExecutionController,
} from './controller';
import {
  createExecutionArtifactBridge,
  type ExecutionAppDataArtifactStore,
  type ExecutionProvenanceRecorder,
  type ExecutionWorkspaceWriter,
} from './proposal-bridge';

export const EXECUTION_MODULE_ID = 'tano.execution' as const;
export const EXECUTION_CAPABILITIES = {
  runtime: 'execution.runtime',
  backends: 'execution.backends',
  jobs: 'execution.jobs',
} as const;

export type ExecutionDeactivateChoice = 'veto' | 'cancel-running' | 'detach';

export interface ExecutionRuntimeHandle {
  readonly controller: ExecutionController;
  readonly artifacts: ReturnType<typeof createExecutionArtifactBridge>;
  projectAutp(): ExecutionAutpNode;
}

export interface ExecutionKernelModuleOptions {
  readonly version?: string;
  readonly platform: ExecutionPlatform;
  readonly workspaceWriter?: ExecutionWorkspaceWriter;
  readonly appDataStore?: ExecutionAppDataArtifactStore;
  readonly provenanceRecorder?: ExecutionProvenanceRecorder;
  readonly isReadOnlySessionAutoApproved?: () => boolean;
  readonly createJobId?: () => string;
  /** Optional initial backends to register on activation. */
  readonly initialBackends?: readonly ExecutionBackend[];
  /** Invoked when deactivating while jobs are still running. Defaults to vetoing disable. */
  readonly confirmDeactivate?: (
    runningJobIds: readonly string[],
    reason: DeactivationReason,
  ) => Promise<ExecutionDeactivateChoice> | ExecutionDeactivateChoice;
  readonly onJobCompleted?: (job: ExecutionJob) => void;
}

export interface CreatedExecutionKernelModule {
  readonly module: KernelModule;
  /** Attach this preflight to `kernel.onBeforeDeactivate(...)` to guard active jobs on unload. */
  readonly beforeDeactivate: (ids: readonly string[], reason: DeactivationReason) => Promise<void>;
  getRuntime(): ExecutionRuntimeHandle | undefined;
}

export function createExecutionKernelModule(
  options: ExecutionKernelModuleOptions,
): CreatedExecutionKernelModule {
  let runtime: ExecutionRuntimeHandle | undefined;

  const beforeDeactivate = async (ids: readonly string[], reason: DeactivationReason) => {
    if (!ids.includes(EXECUTION_MODULE_ID) || !runtime) return;
    const running = runtime.controller.activeJobIds();
    if (running.length === 0) return;
    const choice = options.confirmDeactivate
      ? await options.confirmDeactivate(running, reason)
      : 'veto';
    if (choice === 'veto') {
      throw new Error(`Cannot deactivate ${EXECUTION_MODULE_ID} while jobs are running: ${running.join(', ')}`);
    }
    if (choice === 'cancel-running') {
      await runtime.controller.cancelAllActive(`Module ${EXECUTION_MODULE_ID} deactivated (${reason})`);
    }
    // choice === 'detach': leave running remote/background jobs intact and proceed with unload.
  };

  const module: KernelModule = {
    manifest: {
      id: EXECUTION_MODULE_ID,
      version: options.version ?? '0.21.0',
      origin: 'factory',
      domain: 'trusted',
      abi: KERNEL_ABI_VERSION,
      requires: [
        { name: 'workspace.session', optional: true },
        { name: 'workspace.trust', optional: true },
        { name: 'objects.store', optional: true },
        { name: 'ssh.hosts', optional: true },
      ],
      provides: [
        EXECUTION_CAPABILITIES.runtime,
        EXECUTION_CAPABILITIES.backends,
        EXECUTION_CAPABILITIES.jobs,
      ],
    },
    activate(ctx) {
      const controller = createExecutionController({
        signal: ctx.signal,
        platform: options.platform,
        isReadOnlySessionAutoApproved: options.isReadOnlySessionAutoApproved,
        createJobId: options.createJobId,
        async beforeSubmit(
          request: ExecutionJobRequest,
          risk: ExecutionRiskAssessment,
        ): Promise<ExecutionBeforeSubmitDecision> {
          const bail = await ctx.dispatchCapabilityEvent<
            { request: ExecutionJobRequest; risk: ExecutionRiskAssessment },
            { deny?: string } | undefined
          >(EXECUTION_CAPABILITIES.runtime, 'before-submit', { request, risk });
          if (bail?.deny) {
            return { allow: false, reason: bail.deny };
          }
          return { allow: true };
        },
        onJobCompleted(job) {
          ctx.emitCapabilityEvent(EXECUTION_CAPABILITIES.runtime, 'job-completed', job);
          options.onJobCompleted?.(job);
        },
      });

      const artifacts = createExecutionArtifactBridge({
        workspaceWriter: options.workspaceWriter,
        appDataStore: options.appDataStore,
        provenanceRecorder: options.provenanceRecorder,
      });

      const handle: ExecutionRuntimeHandle = {
        controller,
        artifacts,
        projectAutp: () => buildExecutionAutpNodes(controller.listJobs()),
      };
      runtime = handle;

      const unregisterBackends: Array<() => void> = [];
      for (const backend of options.initialBackends ?? []) {
        unregisterBackends.push(controller.registerBackend(backend));
      }

      ctx.provide(EXECUTION_CAPABILITIES.runtime, handle, {
        events: [
          { name: 'before-submit', mode: 'bail', deadlineMs: 250, onTimeout: 'pass' },
          'job-completed',
        ],
      });
      ctx.provide(EXECUTION_CAPABILITIES.backends, {
        register: (backend: ExecutionBackend) => controller.registerBackend(backend),
        list: () => controller.listBackends(),
      });
      ctx.provide(EXECUTION_CAPABILITIES.jobs, {
        submit: (req: ExecutionJobRequest) => controller.submit(req),
        approve: (jobId: string) => controller.approve(jobId, 'human'),
        reject: (jobId: string, reason?: string) => controller.reject(jobId, reason),
        refresh: (jobId: string) => controller.refresh(jobId),
        logs: (jobId: string, afterCursor?: number, maxBytes?: number) =>
          controller.logs(jobId, afterCursor, maxBytes),
        cancel: (jobId: string, reason?: string) => controller.cancel(jobId, reason),
        list: () => controller.listJobs(),
        get: (jobId: string) => controller.getJob(jobId),
      });

      ctx.onDispose(() => {
        for (const dispose of unregisterBackends.reverse()) dispose();
        runtime = undefined;
      });
    },
  };

  return {
    module,
    beforeDeactivate,
    getRuntime: () => runtime,
  };
}
