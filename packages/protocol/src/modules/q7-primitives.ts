// SPDX-License-Identifier: Apache-2.0
/**
 * Generic Cross-Host Primitive Security Contracts (ADR 0005 Q7 / ADR 0006 E9).
 *
 * Defines capability-bound configuration schemas for:
 * 1. Bounded network transport (`net.readonly` / `net.http`) with strict host/TLS/quota limits
 * 2. Opaque credential handles (`credentials.handle`) where plaintext never crosses into sandboxes
 * 3. Lease-bound background schedules (`tasks.schedule`) with explicit local vs cloud degradation
 */

export const Q7_PRIMITIVE_CAPABILITIES = Object.freeze({
  netReadonly: 'net.readonly',
  netHttp: 'net.http',
  credentialHandle: 'credentials.handle',
  backgroundTask: 'tasks.schedule',
} as const);

export interface Q7NetworkQuota {
  readonly maxCallsPerWindow: number;
  readonly windowSeconds: number;
  readonly maxResponseBytes: number;
  readonly maxTotalBytes: number;
}

export interface Q7NetworkConfig {
  readonly profile: string;
  readonly hosts: readonly string[];
  readonly port: number;
  readonly tls: true;
  readonly methods?: readonly ('GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')[];
  readonly readonlyOnly: boolean;
  readonly quota: Q7NetworkQuota;
}

export interface Q7CredentialHandleConfig {
  readonly handleId: string;
  readonly targetHosts: readonly string[];
  readonly injectionMode: 'authorization-bearer' | 'basic' | 'header' | 'protocol-login';
  readonly headerName?: string;
  readonly exposesPlaintextToSandbox: false;
}

export interface Q7BackgroundTaskConfig {
  readonly taskId: string;
  readonly intervalSeconds: number;
  readonly maxRunSeconds: number;
  readonly localDegradation: 'while-open' | 'manual-only';
  readonly supportsCloudResident: boolean;
}

const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const PRIVATE_HOST_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?|\[?fc|\[?fd|\[?fe80)/i;
const HANDLE_ID_RE = /^[a-z0-9][a-z0-9._:-]{1,127}$/;

export function isAllowedPublicHostname(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized || normalized.includes('*') || normalized.includes('/')) return false;
  if (PRIVATE_HOST_RE.test(normalized)) return false;
  return HOSTNAME_RE.test(normalized);
}

export function validateQ7NetworkConfig(config: Q7NetworkConfig): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!config.profile || !HANDLE_ID_RE.test(config.profile)) {
    errors.push('profile must be a valid identifier');
  }
  if (!Array.isArray(config.hosts) || config.hosts.length === 0 || config.hosts.length > 16) {
    errors.push('hosts must list between 1 and 16 explicit public hostnames');
  } else {
    for (const host of config.hosts) {
      if (!isAllowedPublicHostname(host)) {
        errors.push(`host "${host}" is not an allowed public hostname (no wildcards, IPs, or private addresses)`);
      }
    }
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    errors.push('port must be between 1 and 65535');
  }
  if (config.tls !== true) {
    errors.push('tls must be strictly true');
  }
  if (config.readonlyOnly && config.methods?.some((m) => m !== 'GET' && m !== 'HEAD')) {
    errors.push('readonlyOnly network config may only allow GET or HEAD methods');
  }
  const q = config.quota;
  if (
    !q ||
    q.maxCallsPerWindow < 1 ||
    q.maxCallsPerWindow > 1000 ||
    q.windowSeconds < 10 ||
    q.windowSeconds > 86400 ||
    q.maxResponseBytes < 1024 ||
    q.maxResponseBytes > 16 * 1024 * 1024 ||
    q.maxTotalBytes < q.maxResponseBytes
  ) {
    errors.push('quota bounds are out of safe host limits');
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

export function validateQ7CredentialHandle(
  config: Q7CredentialHandleConfig,
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!HANDLE_ID_RE.test(config.handleId)) {
    errors.push('handleId must be a valid opaque identifier');
  }
  if (config.exposesPlaintextToSandbox !== false) {
    errors.push('exposesPlaintextToSandbox must be false (Q7 non-negotiable invariant)');
  }
  if (!Array.isArray(config.targetHosts) || config.targetHosts.length === 0) {
    errors.push('targetHosts must bind the credential handle to at least one public host');
  } else {
    for (const host of config.targetHosts) {
      if (!isAllowedPublicHostname(host)) {
        errors.push(`targetHost "${host}" is not an allowed public hostname`);
      }
    }
  }
  if (config.injectionMode === 'header' && (!config.headerName || !/^[A-Za-z0-9-]+$/.test(config.headerName))) {
    errors.push('headerName is required when injectionMode is header');
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

export function validateQ7BackgroundTask(
  config: Q7BackgroundTaskConfig,
): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!HANDLE_ID_RE.test(config.taskId)) {
    errors.push('taskId must be a valid identifier');
  }
  if (!Number.isInteger(config.intervalSeconds) || config.intervalSeconds < 60) {
    errors.push('intervalSeconds must be at least 60 seconds');
  }
  if (!Number.isInteger(config.maxRunSeconds) || config.maxRunSeconds < 5 || config.maxRunSeconds > 300) {
    errors.push('maxRunSeconds must be between 5 and 300 seconds');
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
