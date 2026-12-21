// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { validateTasks } from './protocol.mjs';
import { analyse, contrast } from './analysis.mjs';
import { sha } from './provider.mjs';
import { schedule } from '../paired.mjs';

const tasks = Array.from({length:60},(_,i)=>({
  id:sha(String(i)).slice(0,32),batch:i<30?1:2,category:['recovery','persistence','orchestration'][i%3],
  goalDigest:sha('goal'+i),assertionsDigest:sha('tests'+i),
}));

it('excludes duplicated material or imbalanced tasks before generation',()=>{
  validateTasks(tasks);
  for (const key of ['id','batch','goalDigest','assertionsDigest','category']) {
    const changed=structuredClone(tasks);
    changed[0][key]=tasks[key==='batch'?31:1][key];
    expect(()=>validateTasks(changed)).toThrow();
  }
});

it('rotates the three candidates equally in each batch independently',()=>{
  const versions=[1,2,3].map(n=>sha(String(n)));
  const slots=schedule({environment:sha('local'),versions,workers:versions,
    batches:[1,2].map(batch=>tasks.filter(t=>t.batch===batch).map(t=>({id:sha(t.id),kind:t.category})))});
  for(const batch of [0,1]) for(const version of versions) for(const position of [0,1,2]) {
    expect(slots.filter((s,i)=>s.batch===batch && s.version===version && i%3===position)).toHaveLength(10);
  }
});

it('counts paired losses in the direction specified before the run',()=>{
  const trios = Array.from({length:30},(_,i)=>[false,i<5,i<6].map(ok=>({outcome:ok?'pass':'assertion'})));
  expect(contrast(trios,1,3)).toEqual({wins:6,losses:0,ties:24,delta:0.2,p:1/64,threshold:true});
  expect(contrast(trios,1,2).threshold).toBe(false);
  expect(contrast(trios,3,1).p).toBe(1);
  expect(contrast(trios,1,1).threshold).toBe(false);
});

it('requires the closed log, linked events and complete observations',()=>{
  const registration='{}';
  const row=JSON.stringify({kind:'begin',index:-1,sequence:0,previous:sha(registration)});
  const closed={digest:sha(row),last:sha(row),events:1};
  expect(()=>analyse(registration,row,closed)).toThrow();
  expect(()=>analyse(registration,row+' ',closed)).toThrow();
  expect(()=>analyse(registration+' ',row,closed)).toThrow();
});
