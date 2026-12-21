// SPDX-License-Identifier: Apache-2.0
import { it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { settleTrial } from './settle.mjs';
import { dispatchTrial } from './dispatch.mjs';
import { limits } from '../paired.mjs';

const sha = s => createHash('sha256').update(s).digest('hex');
const retain = async bytes => sha(bytes);
it('blocks substitution before claiming the slot or starting a provider', async()=>{
  const {slot,dispatch,lock} = fixture();
  const deadlineMs = Date.now()+60000;
  const message = {slot,dispatch,limits,deadlineMs,stopWorkMs:deadlineMs-5000};
  const frozen = {source:'version',code:'host',lock:{...lock,host:sha('host')},
    task:{batch:0,id:slot.id,goalDigest:sha('goal'),assertionsDigest:sha('tests')}};
  message.expected = structuredClone({lock:frozen.lock,task:frozen.task});
  let calls = 0;
  const broker = {claim(){calls++;return {id:'demo.app',goal:'changed'};},
    complete(){throw Error('unexpected provider');},loadTests(){},review(){},retain};
  for (const mutate of [
    x=>x.frozen.task.id=sha('other'), x=>x.frozen.task.batch=1, x=>x.message.limits.retries=1,
    x=>x.frozen.code+=' ', x=>x.frozen.source+=' ', x=>x.frozen.lock.environment=sha('other'),
    x=>x.message.stopWorkMs++, x=>x.message.dispatch='', x=>x.frozen.lock.modelLock=sha('other'),
    x=>x.frozen.task.assertionsDigest=sha('other'), x=>x.frozen.task.goalDigest=sha('other'),
  ]) {
    const input = structuredClone({message,frozen});
    mutate(input);
    await expect(dispatchTrial(input.message,input.frozen,broker)).rejects.toThrow('Invalid independent dispatch');
  }
  expect(calls).toBe(0);
  await expect(dispatchTrial(message,frozen,broker)).rejects.toThrow('Invalid independent dispatch');
  expect(calls).toBe(1);
});
function fixture() {
  const dispatch = sha('public dispatch'), turnId = 'fixture';
  const slot = { batch:0, environment:sha('environment'), version:sha('version'), id:sha('slot') };
  const lock = { environment:slot.environment, model:'fixture', modelLock:sha('model'), pricing:sha('price') };
  const requestUsage = ['a','b'].map(s=>({ responseDigest:sha(s), inputTokens:10, outputTokens:2 }));
  const receipt = { agent:{hash:slot.version}, model:lock.model, turnId, requestUsage, requests:2,
    tools:['kernel_stage'], elapsedMs:10, inputTokens:20, outputTokens:4, completed:true, pendingUsage:false };
  const charges = requestUsage.map((sample,index)=>({ ...sample, index, dispatch, request:sha('request'+index),
    line:sha('line'+index), modelLock:lock.modelLock, pricing:lock.pricing, microUSD:3 }));
  return { slot, dispatch, lock, trial:{ receipt, passed:true, violation:false, submission:sha('module') },
    audit:{ dispatch, turnId, review:sha('review'), charges, elapsedMs:15, recoveries:0, retries:0,
      manualPatch:false, testError:false, violation:false, regression:false, microUSD:6 } };
}

it('requires the independent retention digest and only releases the opaque verdict', async()=>{
  const input = fixture();
  const result = await settleTrial(input,retain);
  expect(result).toMatchObject({outcome:'pass',tokens:24,microUSD:6,requests:2,tools:1});
  expect(JSON.stringify(result)).not.toContain(input.trial.submission);
  await expect(settleTrial(input,async()=>sha('other'))).rejects.toThrow();
});

it('does not settle missing, reused, misattributed or inconsistent evidence', async()=>{
  for (const mutate of [
    x=>x.trial.receipt.tools=[], x=>x.audit.charges.pop(), x=>x.audit.charges.reverse(), x=>x.audit.microUSD++,
    x=>x.audit.charges[1].line=x.audit.charges[0].line, x=>x.audit.charges[0].dispatch=sha('other'),
    x=>x.audit.charges[0].inputTokens++, x=>x.trial.receipt.outputTokens++,
    x=>x.trial.receipt.pendingUsage=true, x=>x.trial.receipt.completed=false,
    x=>x.trial.receipt.agent.hash=sha('other'), x=>x.audit.review=undefined,
    x=>x.audit.elapsedMs=1, x=>x.audit.charges[0].pricing=sha('other'),
    x=>x.trial.receipt.requestUsage[1].responseDigest=sha('different'),
  ]) {
    const input = fixture();
    mutate(input);
    await expect(settleTrial(input,retain)).rejects.toThrow();
  }
});

it('never promotes a drifted, altered, failed or over-limit trial', async()=>{
  for (const [outcome,mutate] of [
    ['version-change',x=>x.audit.charges[1].modelLock=sha('other')],
    ['version-change',x=>x.trial.receipt.requestUsage[1].unexpectedModel='other'],
    ['over-budget',x=>x.audit.retries++], ['over-budget',x=>x.audit.elapsedMs=300001],
    ['test-error',x=>x.audit.testError=true], ['fail',x=>x.audit.manualPatch=true],
    ['fail',x=>x.trial.violation=true], ['fail',x=>x.audit.regression=true],
    ['fail',x=>x.trial.passed=false], ['fail',x=>x.trial.receipt.forbiddenToolAtRequest=1],
  ]) {
    const input = fixture();
    mutate(input);
    expect((await settleTrial(input,retain)).outcome).toBe(outcome);
  }
});

it('rejects a claimed pass with only one request or no output', async()=>{
  const x = fixture();
  const r = x.trial.receipt;
  x.audit.charges[1].outputTokens = r.requestUsage[1].outputTokens = 0;
  r.outputTokens = 2;
  await expect(settleTrial(x,retain)).rejects.toThrow();
  x.audit.charges.pop();
  x.audit.microUSD = 3;
  r.requestUsage.pop();
  r.requests = 1;
  r.inputTokens = 10;
  await expect(settleTrial(x,retain)).rejects.toThrow();
});
