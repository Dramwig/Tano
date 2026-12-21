// SPDX-License-Identifier: Apache-2.0
// Descriptive checks only. No new eligibility criterion or scoring input.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = fileURLToPath(new URL('../../../../docs/architecture/workbench/evidence/seed/interleaved/',import.meta.url));
const json = f=>JSON.parse(readFileSync(join(dir,f),'utf8'));
const lines = f=>readFileSync(join(dir,f),'utf8').trim().split(/\r?\n/).map(JSON.parse);
const {locked,commitments,plan}=json('registration.json');
const events = lines('events.jsonl');
const report = json('summary.json');
const rows = lines('samples.jsonl');
const pilot = lines('pilot.jsonl').flatMap(r=>r.calls);
const history = json('../agent/chain/generations.json').transitions.map(t=>t.receipt);
const calls = events.filter(e=>e.kind==='response');
const starts = events.filter(e=>e.kind==='start');
const grades = events.filter(e=>e.kind==='grade');
const bySlot=Object.groupBy(calls,e=>e.index);
const sum=(items,key)=>items.reduce((n,r)=>n+r[key],0);
const stats = values=>{
  if (!values.length) return null;
  const sorted = [...values].sort((a,b)=>a-b);
  const middle=Math.floor(sorted.length/2);
  return {n:sorted.length,min:sorted[0],median:sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2,
    p95:sorted[Math.ceil(.95*sorted.length)-1],max:sorted.at(-1)};
};
const previous=[...pilot,...history.flatMap(t=>t.requestUsage.map(r=>({response:r.responseDigest})))];
const responseIds=[...previous,...calls.map(c=>c.value)].map(c=>c.response).filter(Boolean);
assert.equal(new Set(responseIds).size,responseIds.length);
assert.equal(report.closed.digest,createHash('sha256').update(readFileSync(join(dir,'events.jsonl'),'utf8').replaceAll('\r\n','\n')).digest('hex'));
assert.equal(starts.length,180);
assert.equal(rows.length,180);
const order=Array.from({length:2},(_,b)=>[1,2,3].map(g=>[0,1,2].map(p=>
  starts.filter((e,i)=>e.value.batch===b+1 && e.value.generation===g && i%3===p).length)));
assert.ok(order.flat(2).every(n=>n===10));
const gaps=[];
let identicalFirst=0, observedFirst=0;
for (const {id} of commitments) {
  const trio=rows.filter(r=>r.id===id).sort((a,b)=>a.generation-b.generation);
  const [v2,v3]=trio.slice(1).map(r=>bySlot[r.index]?.[0]?.value.request);
  if (v2 && v3) {
    observedFirst++;
    if (v2===v3) identicalFirst++;
  }
  gaps.push(Math.max(...trio.map(t=>t.started))-Math.min(...trio.map(t=>t.started)));
}
let active=null;
for (const e of events) {
  if (e.kind==='grade') {
    assert.equal(active,null);
    active=e.index;
  } else if (e.kind==='finish' && e.index===active) active=null;
}
assert.equal(active,null);
const count=xs=>Object.fromEntries(Object.entries(Object.groupBy(xs,x=>x)).map(([k,arr])=>[k,arr.length]));
const generations=locked.candidates.map((candidate,i)=>{
  const selected=rows.filter(r=>r.generation===i+1);
  const requests=calls.filter(c=>plan[c.index].generation===i+1).map(e=>e.value);
  const queue=grades.filter(e=>plan[e.index].generation===i+1);
  const phases=selected.flatMap(r=>r.results?.map(t=>t.phase)??[]);
  const toolNames=requests.flatMap(c=>c.tools??[]);
  return {version:candidate.label, wallMs:stats(selected.map(r=>r.elapsedMs)),
    tokens:stats(selected.filter(r=>!r.usageMissing).map(r=>r.input+r.output)),
    modelMs:stats(selected.map(r=>(bySlot[r.index]??[]).reduce((n,c)=>n+c.value.finished-c.value.started,0))),
    queueMs:stats(queue.map(q=>q.value.waitMs)), graderMs:stats(queue.map(q=>rows[q.index].finished-q.time)),
    knownCacheHits:sum(requests.filter(c=>Number.isSafeInteger(c.cached)),'cached'),
    cacheReported:requests.filter(c=>Number.isSafeInteger(c.cached)).length,
    tools:count(toolNames), specifications:count(phases),
    additionalStages:sum(selected.map(r=>({extra:Math.max(0,(bySlot[r.index]??[]).flatMap(c=>c.value.tools??[])
      .filter(t=>t==='kernel_stage').length-1)})),'extra'),
    matchedInstallCalls:toolNames.filter(t=>t==='kernel_install').length};
});
const diagnostics={order, pairedStartGapMs:stats(gaps), firstRequest:{observedFirst,identicalFirst},
  elapsedMs:report.ended-report.started,served:count(calls.map(e=>String(e.value.http))),
  allDistinctIncludingPilotAndChain:responseIds.length, generations,
  historical:history.map(r=>({input:r.inputTokens,output:r.outputTokens,requests:r.requests,tools:r.tools.length,
    elapsedMs:r.elapsedMs+(r.planningUsage?.elapsedMs??0)})),
  pilot:{requests:pilot.length,input:sum(pilot,'input'),output:sum(pilot,'output')}};
writeFileSync(join(dir,'diagnostics.json'),JSON.stringify(diagnostics,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(diagnostics));
