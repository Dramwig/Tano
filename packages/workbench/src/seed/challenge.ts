// SPDX-License-Identifier: Apache-2.0
import type { Specification } from './evaluation';

// A development metamorphic check, not an independent research holdout.
// Only apply it to literal inputs repeated in output across a restart.
export function persistenceChallenge(plan: Specification) {
  const restart = plan.steps.findIndex(s => s.node === 'host');
  if (restart < 1) return;
  const before = plan.steps.slice(0, restart);
  const after = plan.steps.slice(restart + 1);
  const values = before.flatMap(s => s.value ? [s.value] : []);
  const eligible = values.filter(v => /^[\p{L}]{2,24}$/u.test(v) &&
    values.filter(other => other.includes(v)).length === 1 &&
    // A field heading is not a persisted value. Substituting it as well would
    // demand that the application rename its own vocabulary.
    !plan.steps.some(s => s.label?.includes(v + '：') || s.label?.includes(v + ':')) &&
    before.some(s => s.label?.includes(v)) && after.some(s => s.label?.includes(v)));
  if (!eligible.length) return;
  const text = eligible[crypto.getRandomValues(new Uint32Array(1))[0] % eligible.length];
  const replacement = '样本' + crypto.randomUUID().slice(0, 8);
  const steps = plan.steps.map(s => ({
    ...s, ...(s.value === text && { value: replacement }),
    ...(s.label && { label: s.label.replaceAll(text, replacement) }),
  }));
  return { plan: { id: plan.id, steps }, witness: replacement };
}
