// SPDX-License-Identifier: Apache-2.0
import {
  assertExecutionStateTransition,
  classifyExecutionRisk,
  isBackendAllowedOnPlatform,
  isTerminalExecutionState,
  validateExecutionRequest,
  type ExecutionBackend,
  type ExecutionBackendDescriptor,
  type ExecutionJob,
  type ExecutionJobRequest,
  type ExecutionJobState,
  type ExecutionLogPage,
  type ExecutionPlatform,
  type ExecutionRiskAssessment,
} from '@tano.page/protocol/execution';

export type ExecutionBeforeSubmitDecision =
  | { readonly allow: true }
  | { readonly allow: false; readonly reason: string };

export interface ExecutionControllerOptions {
  readonly platform: ExecutionPlatform;
  /** Optional policy/audit bail hook invoked before a job enters approval or queueing. */
  readonly beforeSubmit?: (
    request: ExecutionJobRequest,
    risk: ExecutionRiskAssessment,
  ) => Promise<ExecutionBeforeSubmitDecision> | ExecutionBeforeSubmitDecision;
  /**
   * Optional session-level UX auto-approval predicate for `read_only` (`auto-allow-session`) jobs.
   *
   * Security note: This predicate ONLY skips the frontend UX confirmation step. On desktop native
   * backends (`local-process` / `local-container`), the true security boundary lives in the native
   * Rust layer, which ignores caller-declared risk levels and enforces its own OS-native confirmation.
   */
  readonly isReadOnlySessionAutoApproved?: () => boolean;
  /** Optional ID generator for deterministic tests. */
  readonly createJobId?: () => string;
  /** Optional callback fired whenever a job transitions to a terminal state. */
  readonly onJobCompleted?: (job: ExecutionJob) => void;
}

export interface ExecutionController {
  registerBackend(backend: ExecutionBackend): () => void;
  listBackends(): readonly ExecutionBackendDescriptor[];
  submit(request: ExecutionJobRequest): Promise<ExecutionJob>;
  approve(jobId: string, approver: 'human'): Promise<ExecutionJob>;
  reject(jobId: string, reason?: string): Promise<ExecutionJob>;
  refresh(jobId: string): Promise<ExecutionJob>;
  logs(jobId: string, afterCursor?: number, maxBytes?: number): Promise<ExecutionLogPage>;
  cancel(jobId: string, reason?: string): Promise<ExecutionJob>;
  readArtifact(jobId: string, relativePath: string): Promise<Uint8Array>;
  getJob(jobId: string): ExecutionJob | undefined;
  listJobs(): readonly ExecutionJob[];
  activeJobIds(): readonly string[];
  hasRunningJobs(): boolean;
  cancelAllActive(reason?: string): Promise<void>;
}

export function createExecutionController(options: ExecutionControllerOptions): ExecutionController {
  const backends = new Map<string, ExecutionBackend>();
  const jobs = new Map<string, ExecutionJob>();
  let sequence = 0;

  const nextJobId = () => options.createJobId?.() ?? `exec-${Date.now()}-${++sequence}`;

  function updateJob(jobId: string, nextState: ExecutionJobState, patch: Partial<ExecutionJob> = {}): ExecutionJob {
    const current = jobs.get(jobId);
    if (!current) throw new Error(`Unknown execution job: ${jobId}`);
    if (current.state !== nextState) {
      assertExecutionStateTransition(current.state, nextState);
    }
    const wasTerminal = isTerminalExecutionState(current.state);
    const updated: ExecutionJob = {
      ...current,
      ...patch,
      state: nextState,
      updatedAt: new Date().toISOString(),
    };
    jobs.set(jobId, updated);
    if (!wasTerminal && isTerminalExecutionState(nextState)) {
      options.onJobCompleted?.(updated);
    }
    return updated;
  }

  async function dispatchToBackend(job: ExecutionJob): Promise<ExecutionJob> {
    const backend = backends.get(job.request.backendId);
    if (!backend || !backend.descriptor.available) {
      return updateJob(job.jobId, 'failed');
    }
    const queued = updateJob(job.jobId, 'queued');
    try {
      await backend.submit(queued.jobId, queued.request);
      return updateJob(queued.jobId, 'running');
    } catch {
      return updateJob(queued.jobId, 'failed');
    }
  }

  return {
    registerBackend(backend) {
      if (!isBackendAllowedOnPlatform(backend.descriptor.kind, options.platform)) {
        throw new Error(
          `Backend "${backend.descriptor.id}" (${backend.descriptor.kind}) is forbidden on platform "${options.platform}"`,
        );
      }
      if (backends.has(backend.descriptor.id)) {
        throw new Error(`Execution backend already registered: ${backend.descriptor.id}`);
      }
      backends.set(backend.descriptor.id, backend);
      return () => {
        if (backends.get(backend.descriptor.id) === backend) {
          backends.delete(backend.descriptor.id);
        }
      };
    },

    listBackends() {
      return [...backends.values()].map((b) => b.descriptor);
    },

    async submit(request) {
      const validation = validateExecutionRequest(request, options.platform);
      if (!validation.ok) {
        throw new Error(`Invalid execution request: ${validation.errors.join('; ')}`);
      }
      const backend = backends.get(request.backendId);
      if (!backend) {
        throw new Error(`Execution backend not found: ${request.backendId}`);
      }
      if (backend.descriptor.kind !== request.backendKind) {
        throw new Error(
          `Execution backend kind mismatch: expected ${backend.descriptor.kind}, got ${request.backendKind}`,
        );
      }

      const risk = classifyExecutionRisk(request);
      if (options.beforeSubmit) {
        const decision = await options.beforeSubmit(request, risk);
        if (!decision.allow) {
          throw new Error(`Execution blocked by policy: ${decision.reason}`);
        }
      }

      const now = new Date().toISOString();
      const jobId = nextJobId();
      const draft: ExecutionJob = {
        jobId,
        state: 'draft',
        riskLevel: risk.riskLevel,
        approvalPolicy: risk.approvalPolicy,
        request,
        createdAt: now,
        updatedAt: now,
        cursor: 0,
      };
      jobs.set(jobId, draft);
      const pending = updateJob(jobId, 'pending_approval');

      if (
        risk.approvalPolicy === 'auto-allow-session' &&
        options.isReadOnlySessionAutoApproved?.() === true
      ) {
        return dispatchToBackend(pending);
      }
      return pending;
    },

    /**
     * Advances a `pending_approval` job in the frontend UX layer and dispatches it to the backend.
     * Note: Frontend UX approval is NOT a security boundary; desktop native backends still enforce
     * an OS-native confirmation dialog (entering native `pending` / `queued` until confirmed).
     */
    async approve(jobId, approver) {
      if (approver !== 'human') {
        throw new Error('Only explicit human approval can authorize execution jobs');
      }
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      if (job.state !== 'pending_approval') {
        throw new Error(`Job ${jobId} is not awaiting approval (state: ${job.state})`);
      }
      return dispatchToBackend(job);
    },

    async reject(jobId) {
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      if (job.state !== 'pending_approval') {
        throw new Error(`Job ${jobId} is not awaiting approval (state: ${job.state})`);
      }
      return updateJob(jobId, 'cancelled');
    },

    async refresh(jobId) {
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      if (job.state === 'draft' || job.state === 'pending_approval' || isTerminalExecutionState(job.state)) {
        return job;
      }
      const backend = backends.get(job.request.backendId);
      if (!backend) return job;
      const status = await backend.status(jobId);
      if (status.state !== job.state || status.receipt) {
        return updateJob(jobId, status.state, status.receipt ? { receipt: status.receipt } : {});
      }
      return job;
    },

    async logs(jobId, afterCursor = 0, maxBytes) {
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      const backend = backends.get(job.request.backendId);
      if (!backend) {
        return { jobId, chunks: [], nextCursor: afterCursor, done: isTerminalExecutionState(job.state) };
      }
      const page = await backend.logs(jobId, afterCursor, maxBytes);
      if (page.nextCursor > job.cursor) {
        jobs.set(jobId, { ...job, cursor: page.nextCursor });
      }
      return page;
    },

    async cancel(jobId, reason) {
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      if (isTerminalExecutionState(job.state)) return job;
      if (job.state === 'pending_approval') {
        return updateJob(jobId, 'cancelled');
      }
      const backend = backends.get(job.request.backendId);
      await backend?.cancel(jobId, reason);
      return updateJob(jobId, 'cancelled');
    },

    async readArtifact(jobId, relativePath) {
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      const backend = backends.get(job.request.backendId);
      if (!backend?.readArtifact) {
        throw new Error(`Backend ${job.request.backendId} does not support reading artifacts`);
      }
      return backend.readArtifact(jobId, relativePath);
    },

    getJob(jobId) {
      return jobs.get(jobId);
    },

    listJobs() {
      return [...jobs.values()];
    },

    activeJobIds() {
      return [...jobs.values()]
        .filter((job) => job.state === 'queued' || job.state === 'running')
        .map((job) => job.jobId);
    },

    hasRunningJobs() {
      return [...jobs.values()].some((job) => job.state === 'queued' || job.state === 'running');
    },

    async cancelAllActive(reason = 'Execution module deactivated') {
      const active = [...jobs.values()].filter(
        (job) => job.state === 'queued' || job.state === 'running' || job.state === 'pending_approval',
      );
      await Promise.all(active.map((job) => this.cancel(job.jobId, reason)));
    },
  };
}
