// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { limits } from '../paired.mjs';
import { trial } from './index.mjs';
import { settleTrial } from './settle.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const valid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
function requireProof(ok) {
  if (!ok) throw Error('Invalid independent dispatch');
}

// The evaluator supplies a frozen per-task commitment and a broker with
// independent billing, one-use dispatch claims and protected archival storage.
// Neither browser receives credentials, the commitment list or the ledger.
export async function dispatchTrial(message, frozen, broker) {
  const { slot, dispatch, stopWorkMs, deadlineMs } = structuredClone(message);
  const { code, source, lock, task } = structuredClone(frozen);
  const start = Date.now();
  requireProof(isDeepStrictEqual(message.expected,{lock,task}) && isDeepStrictEqual(message.limits,limits) &&
    Number.isSafeInteger(deadlineMs) && deadlineMs - start <= limits.elapsedMs &&
    stopWorkMs === deadlineMs - 5000 && stopWorkMs > start &&
    [dispatch,slot.id,slot.version,slot.environment,lock.host,lock.modelLock,lock.pricing,
      task.goalDigest,task.assertionsDigest].every(valid) &&
    [0,1].includes(slot.batch) && slot.batch === task.batch && slot.id === task.id &&
    typeof lock.model === 'string' && lock.model.trim() && slot.environment === lock.environment &&
    hash(code) === lock.host && hash(source) === slot.version &&
    ['claim','complete','loadTests','review','retain'].every(k=>typeof broker[k] === 'function'));
  const { id, goal } = await broker.claim({slot:structuredClone(slot),dispatch,stopWorkMs,deadlineMs});
  requireProof(typeof id === 'string' && typeof goal === 'string' && goal.trim() &&
    hash(JSON.stringify([id,goal])) === task.goalDigest);
  const result = await trial({
    code,digest:lock.host,source,version:slot.version,id,goal,stopWorkMs,
    complete:(request,signal)=>broker.complete(dispatch,request,signal),
    async loadTests(signal) {
      const tests = structuredClone(await broker.loadTests(dispatch,signal));
      requireProof(hash(JSON.stringify(tests)) === task.assertionsDigest);
      return tests;
    },
  });
  const audit = await broker.review(dispatch,structuredClone(result),deadlineMs);
  requireProof(Date.now() < deadlineMs);
  const verdict = await settleTrial({dispatch,slot,lock,trial:result,audit},
    (bytes,digest)=>broker.retain(dispatch,bytes,digest));
  requireProof(Date.now() < deadlineMs);
  return verdict;
}
