// SPDX-License-Identifier: Apache-2.0
// Runs outside both Chromium processes. The independent evaluator holds
// provider originals and must persist the evidence before returning a verdict.
import { createHash } from 'node:crypto';
import { limits } from '../paired.mjs';

const digest = x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) && !/^0+$/.test(x);
const count = n => Number.isSafeInteger(n) && n >= 0;
function check(ok) {
  if (!ok) throw Error('Unreconciled trial. Preserve the reservation.');
}

export async function settleTrial(input, retain) {
  const { dispatch, slot, lock, trial, audit } = structuredClone(input);
  const r = trial.receipt;
  check([dispatch,slot.environment,slot.version,slot.id,lock.environment,lock.modelLock,
    lock.pricing,audit.review].every(digest) && slot.environment === lock.environment &&
    [0,1].includes(slot.batch) && typeof lock.model === 'string' && lock.model.trim() &&
    r.agent.hash === slot.version && audit.dispatch === dispatch && audit.turnId === r.turnId &&
    typeof r.turnId === 'string' && r.turnId && r.pendingUsage === false &&
    typeof r.completed === 'boolean' && typeof trial.passed === 'boolean' &&
    (!trial.passed || (r.completed && digest(trial.submission))) &&
    [trial.violation,audit.violation,audit.manualPatch,audit.regression,audit.testError]
      .every(flag => typeof flag === 'boolean'));
  check(Array.isArray(r.requestUsage) && Array.isArray(r.tools) && Array.isArray(audit.charges) &&
    r.requests > 0 && r.requests === r.requestUsage.length && audit.charges.length === r.requests &&
    [r.elapsedMs,audit.elapsedMs,audit.recoveries,audit.retries].every(count) &&
    audit.elapsedMs >= r.elapsedMs && audit.elapsedMs > 0);
  const requests = new Set(), lines = new Set(), responses = new Set();
  let inputTokens = 0, outputTokens = 0, microUSD = 0;
  let drift = r.model !== lock.model;
  for (const [index, sample] of r.requestUsage.entries()) {
    const row = audit.charges[index];
    check(row.dispatch === dispatch && row.index === index && row.pricing === lock.pricing &&
      [row.request,row.line,row.responseDigest,row.modelLock].every(digest) &&
      !requests.has(row.request) && !lines.has(row.line) && !responses.has(row.responseDigest) &&
      row.responseDigest === sample.responseDigest && row.inputTokens === sample.inputTokens &&
      row.outputTokens === sample.outputTokens && count(row.inputTokens) && row.inputTokens > 0 &&
      count(row.outputTokens) && count(row.microUSD) && (row.microUSD > 0 || digest(row.zeroCharge)));
    requests.add(row.request);
    lines.add(row.line);
    responses.add(row.responseDigest);
    drift ||= row.modelLock !== lock.modelLock || sample.unexpectedModel !== undefined;
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    microUSD += row.microUSD;
  }
  check(inputTokens === r.inputTokens && outputTokens === r.outputTokens &&
    count(inputTokens + outputTokens) && count(microUSD) && microUSD === audit.microUSD);
  // A submitted application requires a successful stage and another model
  // response to finish the turn. Do not accept a fabricated empty success.
  if (trial.passed) check(r.requests >= 2 && r.tools.includes('kernel_stage') &&
    r.requestUsage.every(row => row.outputTokens > 0));
  const metrics = { requests:r.requests, tools:r.tools.length, tokens:inputTokens+outputTokens,
    elapsedMs:audit.elapsedMs, retries:audit.retries, microUSD };
  const over = Object.entries(limits).some(([key,max]) => metrics[key] > max) ||
    r.outputLimitAtRequest !== undefined || r.requestUsage.some(row => row.outputTokens > 8192);
  const violation = trial.violation || audit.violation || r.forbiddenToolAtRequest !== undefined;
  const { manualPatch, regression, recoveries } = audit;
  const outcome = drift ? 'version-change' : audit.testError ? 'test-error' : over ? 'over-budget'
    : trial.passed && !manualPatch && !violation && !regression ? 'pass' : 'fail';
  const hash = value => createHash('sha256').update(value).digest('hex');
  const identities = [hash(r.turnId), ...requests, ...lines, ...responses];
  check(new Set(identities).size === identities.length);
  const verdict = { dispatch, identities, outcome, manualPatch, regression, violation, recoveries, ...metrics };
  const bytes = JSON.stringify({ slot, lock, trial, audit, verdict });
  const receipt = createHash('sha256').update(bytes).digest('hex');
  check(await retain(bytes, receipt) === receipt);
  return { ...verdict, receipt };
}
