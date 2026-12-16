// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  EXECUTION_PROTOCOL_VERSION,
  assertExecutionStateTransition,
  canTransitionExecutionState,
  classifyExecutionRisk,
  isBackendAllowedOnPlatform,
  isTerminalExecutionState,
  validateArtifactRelativePath,
  validateExecutionRequest,
  validatePortableRuntimeSpec,
  type ExecutionJobRequest,
} from './index';

function baseRequest(overrides: Partial<ExecutionJobRequest> = {}): ExecutionJobRequest {
  return {
    backendId: 'docker-default',
    backendKind: 'local-container',
    command: 'python3',
    args: ['analysis.py'],
    inputs: [{ fileId: 'f1a2b3', path: 'data/input.csv', baseHash: 'sha256:abc' }],
    workspaceAccess: 'read-only-mount',
    limits: {
      timeoutMs: 30_000,
      maxMemoryMb: 1024,
      maxCpuCores: 2,
      networkPolicy: 'none',
      maxArtifactBytes: 10 * 1024 * 1024,
      maxLogBytes: 256 * 1024,
    },
    workspaceTrusted: true,
    requestedBy: 'human',
    ...overrides,
  };
}

describe('@tano.page/protocol/execution (ADR 0004 X0)', () => {
  it('enforces valid execution job state transitions and terminal states', () => {
    expect(canTransitionExecutionState('draft', 'pending_approval')).toBe(true);
    expect(canTransitionExecutionState('draft', 'running')).toBe(false);
    expect(canTransitionExecutionState('pending_approval', 'queued')).toBe(true);
    expect(canTransitionExecutionState('pending_approval', 'cancelled')).toBe(true);
    expect(canTransitionExecutionState('queued', 'running')).toBe(true);
    expect(canTransitionExecutionState('running', 'succeeded')).toBe(true);
    expect(canTransitionExecutionState('running', 'failed')).toBe(true);
    expect(canTransitionExecutionState('running', 'cancelled')).toBe(true);
    expect(canTransitionExecutionState('running', 'timed_out')).toBe(true);

    for (const terminal of ['succeeded', 'failed', 'cancelled', 'timed_out'] as const) {
      expect(isTerminalExecutionState(terminal)).toBe(true);
      expect(canTransitionExecutionState(terminal, 'running')).toBe(false);
    }
    expect(isTerminalExecutionState('running')).toBe(false);
    expect(() => assertExecutionStateTransition('succeeded', 'queued')).toThrow(/Invalid execution job state transition/);
  });

  it('enforces platform backend restrictions (no local execution on mobile or web)', () => {
    expect(isBackendAllowedOnPlatform('local-process', 'desktop')).toBe(true);
    expect(isBackendAllowedOnPlatform('local-container', 'desktop')).toBe(true);
    expect(isBackendAllowedOnPlatform('local-process', 'mobile')).toBe(false);
    expect(isBackendAllowedOnPlatform('local-container', 'mobile')).toBe(false);
    expect(isBackendAllowedOnPlatform('cloud-sandbox', 'mobile')).toBe(true);
    expect(isBackendAllowedOnPlatform('remote-ssh', 'mobile')).toBe(true);
    expect(isBackendAllowedOnPlatform('local-process', 'web')).toBe(false);
    expect(isBackendAllowedOnPlatform('cloud-sandbox', 'web')).toBe(true);
  });

  it('classifies requests into three risk tiers with matching approval policies', () => {
    expect(
      classifyExecutionRisk(baseRequest({ readOnlyIntent: true })).riskLevel,
    ).toBe('read_only');
    expect(
      classifyExecutionRisk(baseRequest({ readOnlyIntent: true })).approvalPolicy,
    ).toBe('auto-allow-session');

    expect(classifyExecutionRisk(baseRequest()).riskLevel).toBe('sandboxed_compute');
    expect(classifyExecutionRisk(baseRequest()).approvalPolicy).toBe('approve-on-change');

    for (const highRisk of [
      baseRequest({ backendKind: 'local-process' }),
      baseRequest({ limits: { ...baseRequest().limits, networkPolicy: 'full' } }),
      baseRequest({ workspaceAccess: 'direct-write' }),
      baseRequest({ envAllowlist: ['OPENAI_API_KEY'] }),
    ]) {
      const assessment = classifyExecutionRisk(highRisk);
      expect(assessment.riskLevel).toBe('privileged_or_network');
      expect(assessment.approvalPolicy).toBe('always-approve');
      expect(assessment.reasons.length).toBeGreaterThan(0);
    }
  });

  it('validates execution requests against trust, traversal, platform, and limit invariants', () => {
    expect(validateExecutionRequest(baseRequest(), 'desktop')).toEqual({ ok: true, errors: [] });

    const mobileLocal = validateExecutionRequest(baseRequest({ backendKind: 'local-process' }), 'mobile');
    expect(mobileLocal.ok).toBe(false);
    expect(mobileLocal.errors[0]).toMatch(/not allowed on platform "mobile"/);

    const untrustedRuntime = validateExecutionRequest(
      baseRequest({ runtimeName: 'py-ml', workspaceTrusted: false }),
      'desktop',
    );
    expect(untrustedRuntime.ok).toBe(false);
    expect(untrustedRuntime.errors.join('\n')).toMatch(/untrusted workspace/);

    const badPaths = validateExecutionRequest(
      baseRequest({
        workdir: '../outside',
        inputs: [{ fileId: 'f1', path: '/etc/passwd', baseHash: 'h' }],
        limits: { ...baseRequest().limits, timeoutMs: 0 },
      }),
      'desktop',
    );
    expect(badPaths.ok).toBe(false);
    expect(badPaths.errors.length).toBeGreaterThanOrEqual(3);
  });

  it('blocks unsafe artifact paths including traversal and .tano internals', () => {
    expect(validateArtifactRelativePath('figures/plot.png').ok).toBe(true);
    expect(validateArtifactRelativePath('../escape.txt').ok).toBe(false);
    expect(validateArtifactRelativePath('C:\\temp\\out.txt').ok).toBe(false);
    expect(validateArtifactRelativePath('/tmp/out.txt').ok).toBe(false);
    expect(validateArtifactRelativePath('.tano/config.json').ok).toBe(false);
  });

  it('validates portable .tano/runtimes/ specs and rejects host paths, secrets, and hooks', () => {
    const valid = validatePortableRuntimeSpec({
      schemaVersion: EXECUTION_PROTOCOL_VERSION,
      name: 'py-scientific',
      description: 'Python 3.12 data analysis image',
      image: 'python:3.12-slim',
      dependencyFiles: ['requirements.txt'],
      readOnlySubdirs: ['data', 'scripts'],
      defaultTimeoutMs: 60_000,
      networkPolicy: 'none',
    });
    expect(valid.ok).toBe(true);
    expect(valid.value?.name).toBe('py-scientific');

    const invalid = validatePortableRuntimeSpec({
      schemaVersion: EXECUTION_PROTOCOL_VERSION,
      name: 'bad-spec',
      secrets: { API_KEY: '123' },
      autoRun: true,
      readOnlySubdirs: ['/Users/alice/secrets', '../parent'],
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.join('\n')).toMatch(/forbidden field "secrets"/);
    expect(invalid.errors.join('\n')).toMatch(/forbidden field "autoRun"/);
    expect(invalid.errors.join('\n')).toMatch(/readOnlySubdirs/);
  });
});
