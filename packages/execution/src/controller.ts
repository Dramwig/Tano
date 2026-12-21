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

/** A definitive refusal before the backend accepted ownership of the job. */
export class ExecutionSubmissionRejected extends Error {}

export interface ExecutionControllerOptions {
  readonly platform: ExecutionPlatform;
  readonly signal?: AbortSignal;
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
  const registrations = new Map<string, symbol>();
  const owners = new Map<string, symbol>();
  const acceptedJobs = new Set<string>();
  const dispatches = new Map<string, Promise<void>>();
  function backendFor(job: ExecutionJob) {
    const id = job.request.backendId;
    return owners.get(job.jobId) === registrations.get(id) ? backends.get(id) : undefined;
  }
  const jobs = new Map<string, ExecutionJob>();

  const checkActive = () => options.signal?.throwIfAborted();
  const nextJobId = () => options.createJobId?.() ?? `exec-${crypto.randomUUID()}`;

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

  const cancellations = new Map<string, Promise<ExecutionJob>>();
  function cancelOnce(jobId: string, reason?: string): Promise<ExecutionJob> {
    const existing = cancellations.get(jobId);
    if (existing) return existing;
    const attempt = cancelJob(jobId, reason).finally(() => cancellations.delete(jobId));
    cancellations.set(jobId, attempt);
    return attempt;
  }

  async function cancelJob(jobId: string, reason?: string): Promise<ExecutionJob> {
    const job = jobs.get(jobId);
    if (!job) throw new Error(`Unknown execution job: ${jobId}`);
    if (isTerminalExecutionState(job.state)) return job;
    if (job.state === 'pending_approval') {
      return updateJob(jobId, 'cancelled');
    }
    // A backend can only cancel an accepted job. A premature cancellation
    // could otherwise acknowledge a job that has not been registered yet.
    const pending = dispatches.get(jobId);
    if (pending) {
      await pending.catch(() => {});
      const latest = jobs.get(jobId)!;
      if (isTerminalExecutionState(latest.state)) return latest;
    }
    const backend = backendFor(job);
    if (!backend) throw new Error('Cannot confirm cancellation without the execution backend');
    await backend.cancel(jobId, reason);
    const current = jobs.get(jobId)!;
    if (isTerminalExecutionState(current.state)) return current;
    return updateJob(jobId, 'cancelled');
  }

  async function dispatchToBackend(job: ExecutionJob): Promise<ExecutionJob> {
    const backend = backendFor(job);
    if (!backend || !backend.descriptor.available) {
      return updateJob(job.jobId, 'cancelled');
    }
    const queued = updateJob(job.jobId, 'queued');
    try {
      const accepted = backend.submit(queued.jobId, queued.request);
      dispatches.set(queued.jobId, accepted);
      await accepted;
      acceptedJobs.add(queued.jobId);
    } catch (reason) {
      if (reason instanceof ExecutionSubmissionRejected) {
        owners.delete(queued.jobId);
        return updateJob(queued.jobId, 'failed');
      }
      // A rejected transport promise does not prove the backend never started.
      // Preserve the active job if its original backend cannot confirm cleanup.
      return cancelOnce(queued.jobId, 'Execution submission was not acknowledged');
    } finally {
      dispatches.delete(queued.jobId);
    }
    const current = jobs.get(queued.jobId)!;
    return current.state === 'queued' ? updateJob(queued.jobId, 'running') : current;
  }

  return {
    registerBackend(backend) {
      checkActive();
      if (!isBackendAllowedOnPlatform(backend.descriptor.kind, options.platform)) {
        throw new Error(
          `Backend "${backend.descriptor.id}" (${backend.descriptor.kind}) is forbidden on platform "${options.platform}"`,
        );
      }
      if (backends.has(backend.descriptor.id)) {
        throw new Error(`Execution backend already registered: ${backend.descriptor.id}`);
      }
      const registration = Symbol(backend.descriptor.id);
      registrations.set(backend.descriptor.id, registration);
      backends.set(backend.descriptor.id, backend);
      return () => {
        if (registrations.get(backend.descriptor.id) === registration) {
          registrations.delete(backend.descriptor.id);
          backends.delete(backend.descriptor.id);
        }
      };
    },

    listBackends() {
      return [...backends.values()].map((b) => b.descriptor);
    },

    async submit(request) {
      checkActive();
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

      const registration = registrations.get(request.backendId)!;
      const risk = classifyExecutionRisk(request);
      if (options.beforeSubmit) {
        const decision = await options.beforeSubmit(request, risk);
        checkActive();
        if (!decision.allow) {
          throw new Error(`Execution blocked by policy: ${decision.reason}`);
        }
      }

      if (registrations.get(request.backendId) !== registration) throw new Error('Execution backend changed during approval');
      const now = new Date().toISOString();
      const jobId = nextJobId();
      if (jobs.has(jobId)) throw new Error('Execution job ID already exists');
      owners.set(jobId, registration);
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
      checkActive();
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
      checkActive();
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      if (job.state === 'draft' || job.state === 'pending_approval' || isTerminalExecutionState(job.state)) {
        return job;
      }
      const backend = backendFor(job);
      if (!backend || !acceptedJobs.has(jobId)) return job;
      const status = await backend.status(jobId);
      checkActive();
      const latest = jobs.get(jobId)!;
      if (latest.state !== job.state) return latest;
      if (status.state !== job.state || status.receipt) {
        return updateJob(jobId, status.state, status.receipt ? { receipt: status.receipt } : {});
      }
      return latest;
    },

    async logs(jobId, afterCursor = 0, maxBytes) {
      checkActive();
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      const backend = backendFor(job);
      if (!backend || !acceptedJobs.has(jobId)) {
        return { jobId, chunks: [], nextCursor: afterCursor, done: isTerminalExecutionState(job.state) };
      }
      const page = await backend.logs(jobId, afterCursor, maxBytes);
      checkActive();
      const latest = jobs.get(jobId)!;
      if (page.nextCursor > latest.cursor) {
        jobs.set(jobId, { ...latest, cursor: page.nextCursor });
      }
      return page;
    },

    cancel: cancelOnce,

    async readArtifact(jobId, relativePath) {
      checkActive();
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Unknown execution job: ${jobId}`);
      const backend = backendFor(job);
      if (!acceptedJobs.has(jobId) || !backend?.readArtifact) {
        throw new Error(`Backend ${job.request.backendId} does not support reading artifacts`);
      }
      const artifact = await backend.readArtifact(jobId, relativePath);
      checkActive();
      return artifact;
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
      const results = await Promise.allSettled(active.map((job) => this.cancel(job.jobId, reason)));
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Execution cancellation incomplete');
    },
  };
}
