// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  SANDBOX_PROBE_LIMITS,
  sanitizeProbeText,
  validateProbePlanShape,
} from './sandbox-probe';

describe('sandbox-probe protocol validation', () => {
  it('accepts valid plans with restart and optional seedData', () => {
    const res = validateProbePlanShape({
      id: 'local.counter',
      seedData: JSON.stringify({ count: 5 }),
      steps: [
        { node: 'count', label: '5' },
        { node: 'add', action: 'press', value: '1' },
        { node: 'count', label: '6' },
        { node: 'host', action: 'restart' },
        { node: 'count', label: '6' },
      ],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.plan.id).toBe('local.counter');
      expect(res.plan.steps).toHaveLength(5);
      expect(res.plan.seedData).toBe('{"count":5}');
    }
  });

  it('rejects agent.suite, multiple restarts, extra keys, control chars, and non-label final steps', () => {
    expect(validateProbePlanShape({ id: 'agent.suite', steps: [{ node: 'a', label: 'ok' }] }).ok).toBe(false);
    expect(validateProbePlanShape({ id: 'local.a', extra: 1, steps: [{ node: 'a', label: 'ok' }] }).ok).toBe(false);
    expect(validateProbePlanShape({ id: 'local.a', steps: [{ node: 'add', action: 'press' }] }).ok).toBe(false);
    expect(validateProbePlanShape({
      id: 'local.a',
      steps: [
        { node: 'host', action: 'restart' },
        { node: 'host', action: 'restart' },
        { node: 'a', label: 'ok' },
      ],
    }).ok).toBe(false);
    expect(validateProbePlanShape({
      id: 'local.a',
      steps: [{ node: 'a', label: 'bad\nline' }],
    }).ok).toBe(false);
    expect(validateProbePlanShape({
      id: 'local.a',
      seedData: 'x'.repeat(SANDBOX_PROBE_LIMITS.maxSeedDataBytes + 1),
      steps: [{ node: 'a', label: 'ok' }],
    }).ok).toBe(false);
  });

  it('sanitizes control and bidi characters and truncates detail text', () => {
    const clean = sanitizeProbeText('hello\u202eworld\n\x00test', 12);
    expect(clean).toBe('hello world');
    expect(clean.length).toBeLessThanOrEqual(12);
  });
});
