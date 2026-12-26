// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  isAllowedPublicHostname,
  validateQ7BackgroundTask,
  validateQ7CredentialHandle,
  validateQ7NetworkConfig,
} from './q7-primitives';

describe('Q7 generic primitive contracts (ADR 0005 Q7 / ADR 0006 E9)', () => {
  it('allows explicit public hostnames and rejects wildcards, IPs, and private targets', () => {
    expect(isAllowedPublicHostname('api.github.com')).toBe(true);
    expect(isAllowedPublicHostname('imap.qq.com')).toBe(true);
    expect(isAllowedPublicHostname('*.github.com')).toBe(false);
    expect(isAllowedPublicHostname('localhost')).toBe(false);
    expect(isAllowedPublicHostname('127.0.0.1')).toBe(false);
    expect(isAllowedPublicHostname('169.254.169.254')).toBe(false);
    expect(isAllowedPublicHostname('10.0.0.1')).toBe(false);
  });

  it('validates readonly network configs and blocks write methods under readonlyOnly', () => {
    expect(
      validateQ7NetworkConfig({
        profile: 'api.github.readonly.v1',
        hosts: ['api.github.com'],
        port: 443,
        tls: true,
        methods: ['GET'],
        readonlyOnly: true,
        quota: {
          maxCallsPerWindow: 30,
          windowSeconds: 300,
          maxResponseBytes: 1024 * 1024,
          maxTotalBytes: 4 * 1024 * 1024,
        },
      }),
    ).toEqual({ ok: true });

    const writeRes = validateQ7NetworkConfig({
      profile: 'api.github.readonly.v1',
      hosts: ['api.github.com'],
      port: 443,
      tls: true,
      methods: ['POST'],
      readonlyOnly: true,
      quota: {
        maxCallsPerWindow: 30,
        windowSeconds: 300,
        maxResponseBytes: 1024 * 1024,
        maxTotalBytes: 4 * 1024 * 1024,
      },
    });
    expect(writeRes.ok).toBe(false);
  });

  it('enforces opaque credential handles and safe background task schedules', () => {
    expect(
      validateQ7CredentialHandle({
        handleId: 'cred.github.pat',
        targetHosts: ['api.github.com'],
        injectionMode: 'authorization-bearer',
        exposesPlaintextToSandbox: false,
      }),
    ).toEqual({ ok: true });

    expect(
      validateQ7BackgroundTask({
        taskId: 'sync.daily-summary',
        intervalSeconds: 3600,
        maxRunSeconds: 60,
        localDegradation: 'while-open',
        supportsCloudResident: true,
      }),
    ).toEqual({ ok: true });

    expect(
      validateQ7BackgroundTask({
        taskId: 'too-fast',
        intervalSeconds: 5,
        maxRunSeconds: 60,
        localDegradation: 'while-open',
        supportsCloudResident: false,
      }).ok,
    ).toBe(false);
  });
});
