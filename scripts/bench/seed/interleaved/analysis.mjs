// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha } from './provider.mjs';
import { evidence,state } from './protocol.mjs';

export function contrast(rows, a, b) {
  let wins=0, losses=0;
  assert.equal(rows.length,30);
  for (const group of rows) {
    const x=group[a-1].outcome==='pass', y=group[b-1].outcome==='pass';
    if (x && !y) losses++;
    if (!x && y) wins++;
  }
  const n=wins+losses;
  let p=0, term=2**-n;
  for(let k=0;k<=losses;k++) {
    p+=term;
    term*=(n-k)/(k+1);
  }
  const delta=(wins-losses)/rows.length;
  return {wins,losses,ties:rows.length-n,delta,p,threshold:delta>=0.2 && p<=0.05/3};
}

function summary(rows) {
  const total=key=>rows.reduce((s,r)=>s+r[key],0);
  const elapsed=rows.map(r=>r.elapsedMs).sort((a,b)=>a-b);
  return {
    n:rows.length,passed:rows.filter(r=>r.outcome==='pass').length,
    outcomes:Object.fromEntries(Object.entries(Object.groupBy(rows,r=>r.outcome)).map(([k,v])=>[k,v.length])),
    requests:total('requests'),knownInput:total('input'),knownOutput:total('output'),missingUsage:total('usageMissing'),
    proposedTools:total('tools'),executedTools:rows.some(r=>r.executed===null)?null:total('executed'),
    elapsedMs:total('elapsedMs'),minMs:elapsed[0],maxMs:elapsed.at(-1),
    restarts:rows.flatMap(r=>r.results??[]).filter(t=>t.restartVerified).length,
    violations:rows.filter(r=>r.violation).length,
    submissions:rows.filter(r=>r.submission).length,billed:null,
  };
}

export function analyse(registration,raw,closed) {
  const frozen=JSON.parse(registration);
  const {plan,commitments,locked}=frozen;
  let previous=sha(registration);
  assert.equal(sha(raw),closed.digest);
  const events=raw.trimEnd().split('\n').map((line,sequence)=>{
    const row=JSON.parse(line);
    assert.equal(row.sequence,sequence);
    assert.equal(row.previous,previous);
    previous=sha(line);
    return row;
  });
  assert.equal(previous,closed.last);
  assert.equal(events.length,closed.events);
  assert.equal(events[0].kind,'begin');
  assert.equal(events.at(-1).kind,'end');
  assert.equal(events.filter(e=>e.kind==='finish').length,180);
  assert.equal(plan.length,180);
  assert.deepEqual(events.filter(e=>e.kind==='start').map(e=>e.value),plan);
  const responses=events.filter(e=>e.kind==='response').map(e=>e.value);
  const ids=responses.map(r=>r.response).filter(Boolean);
  assert.equal(ids.length,new Set(ids).size);
  const rows=plan.map(slot=>{
    const history=events.filter(e=>e.index===slot.index);
    assert.equal(history[0].kind,'start');
    const last=history.at(-1);
    assert.equal(last.kind,'finish');
    const end=last.value;
    const calls=history.filter(e=>e.kind==='response').map(e=>e.value);
    assert.equal(calls.length,end.requests);
    assert.equal(calls.filter(c=>c.input===undefined).length,end.usageMissing);
    for(const k of ['input','output']) assert.equal(calls.reduce((n,c)=>n+(c[k]??0),0),end[k]);
    const task=commitments.find(t=>t.id===slot.id);
    assert.equal(task.batch,slot.batch);
    if(end.outcome==='pass') {
      assert.ok(end.completed && end.submission && !end.violation && calls.length>0 &&
        end.results.length===2 && end.results.every(r=>r.passed) && end.elapsedMs<=locked.budget.elapsedMs);
      assert.equal(history.at(-2).value.assertionsDigest,task.assertionsDigest);
    }
    return {...slot,category:task.category,started:history[0].time,finished:last.time,...end};
  });
  const generations=[1,2,3];
  const byGeneration=items=>generations.map(g=>summary(items.filter(r=>r.generation===g)));
  const batches=[1,2].map(batch=>{
    const batchRows=rows.filter(r=>r.batch===batch);
    const groups=commitments.filter(t=>t.batch===batch).map(t=>{
      const trio=batchRows.filter(r=>r.id===t.id).sort((a,b)=>a.generation-b.generation);
      assert.deepEqual(trio.map(r=>r.generation),generations);
      return trio;
    });
    return {batch,generations:byGeneration(batchRows),primary:contrast(groups,1,3),
      first:contrast(groups,1,2),second:contrast(groups,2,3)};
  });
  const fingerprints=[...new Set(responses.map(c=>c.fingerprint??null))];
  const stable=responses.every(c=>c.sameModel && c.response && c.input!==undefined) && fingerprints.length===1;
  const real=new Set(events.filter(e=>e.kind==='response' && e.value.http===200 && e.value.response)
    .map(e=>e.index)).size;
  const comparable=real===180 && stable && new Set(locked.candidates.map(c=>c.worker)).size===3 &&
    rows.every(r=>!r.violation && !['runner-error','test-error','transport','model-change'].includes(r.outcome));
  const primary=comparable && batches.every(b=>b.primary.threshold);
  const consecutive=primary && batches.every(b=>b.first.threshold && b.second.threshold);
  const report={registration:sha(registration),closed,started:events[0].time,ended:events.at(-1).time,
    real,distinctResponses:ids.length,fingerprints,stable,comparable,primary,consecutive,
    all:summary(rows),generations:byGeneration(rows),batches,
    categories:Object.fromEntries(Object.entries(Object.groupBy(rows,r=>r.category)).map(([k,v])=>[k,byGeneration(v)]))};
  return {report,rows};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const read=f=>readFileSync(join(state,f),'utf8');
  const raw=read('events.jsonl');
  const {report,rows}=analyse(read('registration.json'),raw,JSON.parse(read('closed.json')));
  for(const [file,text] of Object.entries({'events.jsonl':raw,'samples.jsonl':rows.map(r=>JSON.stringify(r)).join('\n')+'\n',
    'summary.json':JSON.stringify(report,null,2)+'\n'})) writeFileSync(join(evidence,file),text,{flag:'wx'});
  console.log(JSON.stringify(report,null,2));
}
