// SPDX-License-Identifier: Apache-2.0
/**
 * ADR 0004: Execution Service & Agent Runtime protocol types.
 *
 * Distinct from `@tano.page/protocol/assistant-execution` (which governs
 * assistant direct/review document-editing tool loops), this module defines
 * the zero-dependency contract for controlled compute/script execution jobs,
 * pluggable execution backends, risk classification, receipts, and portable
 * `.tano/runtimes/` specifications.
 */

export const EXECUTION_PROTOCOL_VERSION = 1 as const;

export type ExecutionBackendKind =
  | 'local-process'
  | 'local-container'
  | 'remote-ssh'
  | 'cloud-sandbox';

export type ExecutionPlatform = 'desktop' | 'web' | 'mobile';

export type ExecutionNetworkPolicy = 'none' | 'restricted' | 'full';

export type ExecutionWorkspaceAccess =
  | 'none'
  | 'read-only-snapshot'
  | 'read-only-mount'
  | 'direct-write';

export type ExecutionRiskLevel =
  | 'read_only'
  | 'sandboxed_compute'
  | 'privileged_or_network';

export type ExecutionApprovalPolicy =
  | 'auto-allow-session'
  | 'approve-on-change'
  | 'always-approve';

export type ExecutionJobState =
  | 'draft'
  | 'pending_approval'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

export interface ExecutionResourceLimits {
  readonly timeoutMs: number;
  readonly maxMemoryMb: number;
  readonly maxCpuCores: number;
  readonly gpu?: boolean;
  readonly networkPolicy: ExecutionNetworkPolicy;
  readonly maxArtifactBytes: number;
  readonly maxLogBytes: number;
}

export interface ExecutionUsageReceipt {
  readonly cpuSeconds: number;
  readonly gpuSeconds?: number;
  readonly peakMemoryMb?: number;
  readonly networkEgressBytes?: number;
  readonly durationMs: number;
}

export interface ExecutionInputRef {
  readonly fileId: string;
  readonly path: string;
  readonly baseHash: string;
}

export type ExecutionArtifactPreviewKind = 'text-diff' | 'image' | 'table' | 'binary';

export interface ExecutionArtifact {
  readonly relativePath: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly previewKind: ExecutionArtifactPreviewKind;
  readonly textDiff?: string;
  readonly truncated?: boolean;
  readonly oversized?: boolean;
}

export interface ExecutionReceipt {
  readonly jobId: string;
  readonly backendId: string;
  readonly backendKind: ExecutionBackendKind;
  readonly runtimeDigest?: string;
  readonly workdir?: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly inputs: readonly ExecutionInputRef[];
  /** Relative paths of input files whose workspace hash changed during execution. */
  readonly inputHashDrifted?: readonly string[];
  readonly artifacts: readonly ExecutionArtifact[];
  readonly usage: ExecutionUsageReceipt;
  readonly error?: string;
}

export interface ExecutionJobRequest {
  readonly backendId: string;
  readonly backendKind: ExecutionBackendKind;
  /** Optional portable runtime name referencing `.tano/runtimes/<name>.json`. */
  readonly runtimeName?: string;
  readonly command: string;
  readonly args: readonly string[];
  /** Optional relative working directory within the execution staging/workspace view. */
  readonly workdir?: string;
  /** Explicit allowlist of environment variable names (never secret values). */
  readonly envAllowlist?: readonly string[];
  readonly inputs: readonly ExecutionInputRef[];
  readonly workspaceAccess: ExecutionWorkspaceAccess;
  /** True when the caller explicitly classifies this as a read-only probe with no staging writes. */
  readonly readOnlyIntent?: boolean;
  readonly limits: ExecutionResourceLimits;
  /** Whether the active workspace has been explicitly trusted (`workspace.trust`). */
  readonly workspaceTrusted: boolean;
  readonly requestedBy: 'human' | 'agent';
  readonly agentId?: string;
  readonly sourceDocumentId?: string;
}

export interface ExecutionJob {
  readonly jobId: string;
  readonly state: ExecutionJobState;
  readonly riskLevel: ExecutionRiskLevel;
  readonly approvalPolicy: ExecutionApprovalPolicy;
  readonly request: ExecutionJobRequest;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly cursor: number;
  readonly receipt?: ExecutionReceipt;
}

export interface ExecutionLogChunk {
  readonly jobId: string;
  readonly cursor: number;
  readonly stream: 'stdout' | 'stderr' | 'system';
  readonly text: string;
  readonly timestamp: string;
  readonly truncated?: boolean;
}

export interface ExecutionLogPage {
  readonly jobId: string;
  readonly chunks: readonly ExecutionLogChunk[];
  readonly nextCursor: number;
  readonly done: boolean;
}

export interface ExecutionBackendCapabilities {
  readonly gpu: boolean;
  readonly networkPolicies: readonly ExecutionNetworkPolicy[];
  readonly workspaceAccessModes: readonly ExecutionWorkspaceAccess[];
  readonly supportsReconnect: boolean;
  readonly maxTimeoutMs?: number;
}

export interface ExecutionBackendDescriptor {
  readonly id: string;
  readonly kind: ExecutionBackendKind;
  readonly label: string;
  readonly available: boolean;
  readonly unavailableReason?: string;
  readonly platforms: readonly ExecutionPlatform[];
  readonly capabilities: ExecutionBackendCapabilities;
}

export interface ExecutionBackend {
  readonly descriptor: ExecutionBackendDescriptor;
  submit(jobId: string, request: ExecutionJobRequest): Promise<void>;
  status(jobId: string): Promise<{ state: ExecutionJobState; receipt?: ExecutionReceipt }>;
  logs(jobId: string, afterCursor: number, maxBytes?: number): Promise<ExecutionLogPage>;
  cancel(jobId: string, reason?: string): Promise<void>;
  readArtifact?(jobId: string, relativePath: string): Promise<Uint8Array>;
}

export interface PortableRuntimeSpec {
  readonly schemaVersion: typeof EXECUTION_PROTOCOL_VERSION;
  readonly name: string;
  readonly description?: string;
  readonly image?: string;
  readonly dependencyFiles?: readonly string[];
  readonly readOnlySubdirs?: readonly string[];
  readonly defaultTimeoutMs?: number;
  readonly networkPolicy?: ExecutionNetworkPolicy;
}

export interface ExecutionRiskAssessment {
  readonly riskLevel: ExecutionRiskLevel;
  readonly approvalPolicy: ExecutionApprovalPolicy;
  readonly reasons: readonly string[];
}

export interface ExecutionValidationResult<T = void> {
  readonly ok: boolean;
  readonly value?: T;
  readonly errors: readonly string[];
}
