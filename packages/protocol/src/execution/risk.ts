// SPDX-License-Identifier: Apache-2.0
import {
  EXECUTION_PROTOCOL_VERSION,
  type ExecutionApprovalPolicy,
  type ExecutionBackendKind,
  type ExecutionJobRequest,
  type ExecutionNetworkPolicy,
  type ExecutionPlatform,
  type ExecutionRiskAssessment,
  type ExecutionRiskLevel,
  type ExecutionValidationResult,
  type PortableRuntimeSpec,
} from './types';

const ALLOWED_BACKENDS_BY_PLATFORM: Readonly<Record<ExecutionPlatform, ReadonlySet<ExecutionBackendKind>>> = {
  desktop: new Set<ExecutionBackendKind>([
    'local-process',
    'local-container',
    'remote-ssh',
    'cloud-sandbox',
  ]),
  web: new Set<ExecutionBackendKind>(['remote-ssh', 'cloud-sandbox']),
  // ADR 0004 E2 / ADR 0003 Q6: mobile never registers local process or local container execution.
  mobile: new Set<ExecutionBackendKind>(['remote-ssh', 'cloud-sandbox']),
};

const SENSITIVE_ENV_NAME_RE =
  /(?:SECRET|TOKEN|KEY|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|PRIVATE|DATABASE_URL)/i;

const WINDOWS_ABSOLUTE_PATH_RE = /^[A-Za-z]:[\\/]/;
const RUNTIME_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FORBIDDEN_RUNTIME_KEYS = new Set([
  'env',
  'secrets',
  'credentials',
  'apiKey',
  'token',
  'hooks',
  'onOpen',
  'autoRun',
  'preRun',
  'postRun',
  'hostPath',
  'absolutePath',
]);

const VALID_NETWORK_POLICIES = new Set<ExecutionNetworkPolicy>(['none', 'restricted', 'full']);

function isUnsafeRelativePath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0')) return true;
  if (rawPath.startsWith('/') || rawPath.startsWith('\\') || rawPath.startsWith('~')) return true;
  if (WINDOWS_ABSOLUTE_PATH_RE.test(rawPath)) return true;
  const segments = rawPath.split(/[\\/]+/);
  return segments.some((seg) => seg === '..');
}

/**
 * Enforces platform backend eligibility (ADR 0004 E2).
 * Local process and local container backends are strictly desktop-only.
 */
export function isBackendAllowedOnPlatform(
  kind: ExecutionBackendKind,
  platform: ExecutionPlatform,
): boolean {
  return ALLOWED_BACKENDS_BY_PLATFORM[platform].has(kind);
}

/**
 * Classifies an execution request into the three-tier risk model (ADR 0004 E4).
 */
export function classifyExecutionRisk(request: ExecutionJobRequest): ExecutionRiskAssessment {
  const reasons: string[] = [];

  if (request.backendKind === 'local-process') {
    reasons.push('local-process executes directly on the host OS without container isolation');
  }
  if (request.limits.networkPolicy === 'full') {
    reasons.push('full outbound network access requested');
  }
  if (request.workspaceAccess === 'direct-write') {
    reasons.push('direct write access to workspace requested');
  }
  if ((request.envAllowlist ?? []).some((name) => SENSITIVE_ENV_NAME_RE.test(name))) {
    reasons.push('sensitive environment variable name requested in allowlist');
  }

  if (reasons.length > 0) {
    return {
      riskLevel: 'privileged_or_network',
      approvalPolicy: 'always-approve',
      reasons,
    };
  }

  const isReadOnly =
    request.readOnlyIntent === true &&
    request.limits.networkPolicy === 'none' &&
    request.workspaceAccess !== 'direct-write';

  if (isReadOnly) {
    const riskLevel: ExecutionRiskLevel = 'read_only';
    const approvalPolicy: ExecutionApprovalPolicy = 'auto-allow-session';
    return {
      riskLevel,
      approvalPolicy,
      reasons: ['read-only execution with no network and no workspace write access'],
    };
  }

  return {
    riskLevel: 'sandboxed_compute',
    approvalPolicy: 'approve-on-change',
    reasons: ['isolated backend execution writing outputs only to staging'],
  };
}

/**
 * Validates an execution request against platform, trust, path, and resource invariants.
 */
export function validateExecutionRequest(
  request: ExecutionJobRequest,
  platform: ExecutionPlatform,
): ExecutionValidationResult {
  const errors: string[] = [];

  if (!request.backendId.trim()) {
    errors.push('backendId must be non-empty');
  }
  if (!isBackendAllowedOnPlatform(request.backendKind, platform)) {
    errors.push(`backendKind "${request.backendKind}" is not allowed on platform "${platform}"`);
  }
  if (!request.command.trim()) {
    errors.push('command must be non-empty');
  }
  if (request.runtimeName !== undefined) {
    if (!RUNTIME_NAME_RE.test(request.runtimeName)) {
      errors.push(`runtimeName "${request.runtimeName}" must match ${RUNTIME_NAME_RE}`);
    }
    if (!request.workspaceTrusted) {
      errors.push('untrusted workspace cannot execute portable .tano/runtimes/ definitions');
    }
  }
  if (request.workdir !== undefined && request.workdir !== '' && isUnsafeRelativePath(request.workdir)) {
    errors.push(`workdir "${request.workdir}" must be a safe relative path without traversal`);
  }
  for (const input of request.inputs) {
    if (!input.fileId.trim() || !input.baseHash.trim()) {
      errors.push(`input "${input.path || '(unnamed)'}" must include fileId and baseHash`);
    }
    if (isUnsafeRelativePath(input.path)) {
      errors.push(`input path "${input.path}" must be a safe workspace-relative path`);
    }
  }
  for (const envName of request.envAllowlist ?? []) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName)) {
      errors.push(`invalid environment variable name in envAllowlist: "${envName}"`);
    }
  }
  if (!Number.isFinite(request.limits.timeoutMs) || request.limits.timeoutMs <= 0) {
    errors.push('limits.timeoutMs must be a positive number');
  }
  if (!Number.isFinite(request.limits.maxMemoryMb) || request.limits.maxMemoryMb <= 0) {
    errors.push('limits.maxMemoryMb must be a positive number');
  }
  if (!Number.isFinite(request.limits.maxCpuCores) || request.limits.maxCpuCores <= 0) {
    errors.push('limits.maxCpuCores must be a positive number');
  }
  if (!Number.isFinite(request.limits.maxArtifactBytes) || request.limits.maxArtifactBytes < 0) {
    errors.push('limits.maxArtifactBytes must be a non-negative number');
  }
  if (!Number.isFinite(request.limits.maxLogBytes) || request.limits.maxLogBytes <= 0) {
    errors.push('limits.maxLogBytes must be a positive number');
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Validates a staged artifact relative path before proposal creation or write-back.
 * Rejects absolute paths, traversal segments, and writes into `.tano/` platform internals.
 */
export function validateArtifactRelativePath(relativePath: string): ExecutionValidationResult {
  const errors: string[] = [];
  if (isUnsafeRelativePath(relativePath)) {
    errors.push(`artifact path "${relativePath}" must be a safe relative path`);
  } else {
    const firstSegment = relativePath.split(/[\\/]+/)[0];
    if (firstSegment === '.tano') {
      errors.push(`artifact path "${relativePath}" cannot target .tano/ internal data`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validates a portable `.tano/runtimes/<name>.json` specification (ADR 0004 E9).
 * Rejects host absolute paths, secrets/env blocks, and auto-run hooks.
 */
export function validatePortableRuntimeSpec(
  raw: unknown,
): ExecutionValidationResult<PortableRuntimeSpec> {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['runtime spec must be a JSON object'] };
  }

  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_RUNTIME_KEYS.has(key)) {
      errors.push(`forbidden field "${key}" in portable runtime spec`);
    }
  }

  if (obj.schemaVersion !== EXECUTION_PROTOCOL_VERSION) {
    errors.push(`schemaVersion must be ${EXECUTION_PROTOCOL_VERSION}`);
  }
  if (typeof obj.name !== 'string' || !RUNTIME_NAME_RE.test(obj.name)) {
    errors.push(`name must match ${RUNTIME_NAME_RE}`);
  }
  if (obj.description !== undefined && typeof obj.description !== 'string') {
    errors.push('description must be a string when provided');
  }
  if (obj.image !== undefined) {
    if (typeof obj.image !== 'string' || !obj.image.trim() || /\s/.test(obj.image)) {
      errors.push('image must be a non-empty container image reference without whitespace');
    }
  }
  if (obj.dependencyFiles !== undefined) {
    if (!Array.isArray(obj.dependencyFiles)) {
      errors.push('dependencyFiles must be an array of relative paths');
    } else {
      for (const file of obj.dependencyFiles) {
        if (typeof file !== 'string' || isUnsafeRelativePath(file)) {
          errors.push(`dependencyFiles entry "${String(file)}" must be a safe relative path`);
        }
      }
    }
  }
  if (obj.readOnlySubdirs !== undefined) {
    if (!Array.isArray(obj.readOnlySubdirs)) {
      errors.push('readOnlySubdirs must be an array of relative paths');
    } else {
      for (const dir of obj.readOnlySubdirs) {
        if (typeof dir !== 'string' || isUnsafeRelativePath(dir)) {
          errors.push(`readOnlySubdirs entry "${String(dir)}" must be a safe relative path`);
        }
      }
    }
  }
  if (obj.defaultTimeoutMs !== undefined) {
    if (typeof obj.defaultTimeoutMs !== 'number' || !Number.isFinite(obj.defaultTimeoutMs) || obj.defaultTimeoutMs <= 0) {
      errors.push('defaultTimeoutMs must be a positive number');
    }
  }
  if (obj.networkPolicy !== undefined) {
    if (typeof obj.networkPolicy !== 'string' || !VALID_NETWORK_POLICIES.has(obj.networkPolicy as ExecutionNetworkPolicy)) {
      errors.push('networkPolicy must be one of "none", "restricted", or "full"');
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const spec: PortableRuntimeSpec = {
    schemaVersion: EXECUTION_PROTOCOL_VERSION,
    name: obj.name as string,
    ...(obj.description !== undefined ? { description: obj.description as string } : {}),
    ...(obj.image !== undefined ? { image: obj.image as string } : {}),
    ...(obj.dependencyFiles !== undefined
      ? { dependencyFiles: [...(obj.dependencyFiles as string[])] }
      : {}),
    ...(obj.readOnlySubdirs !== undefined
      ? { readOnlySubdirs: [...(obj.readOnlySubdirs as string[])] }
      : {}),
    ...(obj.defaultTimeoutMs !== undefined
      ? { defaultTimeoutMs: obj.defaultTimeoutMs as number }
      : {}),
    ...(obj.networkPolicy !== undefined
      ? { networkPolicy: obj.networkPolicy as ExecutionNetworkPolicy }
      : {}),
  };

  return { ok: true, value: spec, errors: [] };
}
