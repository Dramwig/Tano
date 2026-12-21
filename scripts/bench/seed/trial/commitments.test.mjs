// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { limits } from '../paired.mjs';
import { dispatchTrial } from './dispatch.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');

it('refuses self-consistent replacements against the coordinator copy before claiming a dispatch',async()=>{
  const lock = {environment:sha('env'),host:sha('code'),model:'unit',modelLock:sha('immutable'),pricing:sha('tariff')};
  const task = {batch:1,id:sha('id'),goalDigest:sha('goal'),assertionsDigest:sha('assertions')};
  const deadlineMs = Date.now()+60000;
  const broker = {claim:vi.fn(()=>{throw Error('claimed');}),review(){},loadTests(){},complete(){},retain(){}};
  for (const source of ['first','second','third']) {
    const slot = {id:task.id,batch:task.batch,version:sha(source),environment:lock.environment};
    const message = {slot,limits,deadlineMs,stopWorkMs:deadlineMs-5000,dispatch:sha(source+'nonce'),
      expected:structuredClone({lock,task})};
    const frozen = {code:'code',source,lock,task};
    for (const replacement of [
      {code:'replacement',lock:{...lock,host:sha('replacement')}},
      {lock:{...lock,model:'other',modelLock:sha('other'),pricing:sha('other')}},
      {task:{...task,goalDigest:sha('other'),assertionsDigest:sha('other')}},
    ]) {
      await expect(dispatchTrial(message,{...frozen,...replacement},broker)).rejects.toThrow('Invalid independent dispatch');
    }
    await expect(dispatchTrial({...message,expected:undefined},frozen,broker)).rejects.toThrow('Invalid independent dispatch');
    await expect(dispatchTrial(message,frozen,broker)).rejects.toThrow('claimed');
  }
  expect(broker.claim).toHaveBeenCalledTimes(3);
});
