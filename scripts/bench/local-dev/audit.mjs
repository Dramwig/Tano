// SPDX-License-Identifier: Apache-2.0
// Independent offline receipt checker. Deliberately imports no product,
// evaluator, experiment or test-harness implementation.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const base = new URL('../../../docs/architecture/workbench/evidence/',import.meta.url);
const sha = v => createHash('sha256').update(v).digest('hex');
const files = {};
function read(file) {
  const bytes=readFileSync(new URL(file,base));
  files[file]=sha(bytes);
  return bytes.toString('utf8');
}
const json = file => JSON.parse(read('seed/'+file+'.json'));
const rows = file => read(file+'.jsonl').trim().split(/\r?\n/).map(line=>JSON.parse(line));
const sum = (list,k) => list.reduce((s,x)=>s+x[k],0);
const chain=json('agent/chain/generations');
const hashes=chain.packages.map(sha);
const checks=json('agent/chain/verification');
assert.equal(checks.source,files['seed/agent/chain/generations.json']);
assert.equal(new Set(hashes).size,3);
assert.equal(chain.transitions.length,2);
const responses=new Set();
function meter(items,receipt) {
  assert.equal(items.length,receipt.requests);
  for(const row of items) {
    assert.match(row.responseDigest,/^[0-9a-f]{64}$/);
    assert.ok(!responses.has(row.responseDigest) && !row.unexpectedModel);
    responses.add(row.responseDigest);
  }
  for(const field of ['inputTokens','outputTokens']) assert.equal(sum(items,field),receipt[field]);
}
for(const [i,hash] of hashes.entries()) {
  const item=checks.cases[i];
  assert.equal(item.safety.digest,hash);
  assert.ok(item.safety.ok && item.safety.passed===5 && item.safety.total===5 && item.outside===0);
  if (!i) continue;
  const parent=hashes[i-1];
  const {event:e,receipt:r}=chain.transitions[i-1];
  assert.ok(e.decision==='approved' && e.committed && e.digest===hash && e.parent===parent);
  assert.ok(r.agent.hash===parent && e.generator.hash===parent && r.turnId===e.turnId);
  assert.ok(r.completed && r.switchResult==='switched' && !r.pendingUsage);
  assert.notEqual(JSON.parse(chain.packages[i]).worker,JSON.parse(chain.packages[i-1]).worker);
  meter(r.requestUsage,r);
  assert.deepEqual(item.damagedBoot,[parent,parent]);
  assert.equal(item.firstCall.recovered,parent);
  assert.deepEqual(item.hostRecovery,{calls:1,faults:1,revoked:true,recovery:i===1?'factory':'previous',
    restored:parent,reopened:parent});
}
const board=json('board-attempt-4');
const first=board.lineage[0];
const refused=json('board/rejected');
assert.ok(first.decision==='approved' && first.committed && first.generator.hash===hashes[0]);
assert.ok(first.candidate.length===2 && first.candidate.every(x=>x.digest===first.digest &&
  x.ok && x.total===18 && x.semanticPassed===18 && x.viewPassed===18));
assert.ok(refused.lineage.some(e=>e.decision==='rejected' && !e.committed && e.digest!==first.digest));
assert.ok(refused.modules.some(m=>m.id===first.id && m.digest===first.digest));
const desktop=rows('seed/board-desktop');
assert.deepEqual(desktop.map(d=>d.phase),['before','reopen','report','interrupted-reopen','rejected','rejected-reopen']);
assert.equal(new Set(desktop.map(d=>d.exe)).size,1);
assert.equal(new Set(desktop.map(d=>d.process)).size,4);
assert.deepEqual(desktop[0].labels,desktop[1].labels);
for (const d of desktop.slice(2)) {
  assert.deepEqual(d.labels,desktop[2].labels);
  assert.ok(d.labels.includes('当日日报｜已完成：备份｜待办：校对、复盘'));
}
const mail=json('mail/live/attempts326-330');
const source=sha(read('seed/mail/live/package.json'));
const m=mail.attempts.at(-1);
assert.ok(m.generator.hash===hashes[0] && m.committed && m.decision==='approved' && m.digest===source);
assert.ok(m.candidate[0].passed===10 && m.candidate[0].total===10);
assert.ok(mail.restart.module.digest===source && !mail.restart.modelAuthorized);
const seen=mail.observation;
assert.ok(seen.listed===20 && seen.distinctOpened===1 && seen.selectedInList &&
  seen.bodyEqualIgnoringWhitespace && seen.hostSeenUnchanged && seen.readOnlyRevokedViaUI && seen.bodyAndActionsGone);
const select=json('mail/live/selection336-342');
const [installed,rejected,rollback]=select.lineage.slice(-3);
assert.ok(installed.committed && installed.parent===source && installed.digest===select.afterRejectedRestart.digest);
assert.ok(rejected.parent===installed.digest && !rejected.committed && rejected.decision==='rejected');
assert.ok(rollback.committed && rollback.decision==='rollback' && rollback.parent===installed.digest &&
  rollback.digest===source && select.afterRollbackRestart.digest===source && !select.restartsModelAuthorized);

const log=rows('review/replace348');
assert.equal(log[0].initial.find(x=>x.id==='agent.suite').digest,hashes[0]);
const runs=log.filter(x=>x.revoked);
assert.deepEqual(runs.map(r=>r.model),['deepseek-flash','gpt-6.1-sol']);
for (const r of runs) {
  assert.ok(!r.pending && r.rejected && r.decision==='rejected' && !r.committed && r.restored &&
    !r.authorized && r.active===hashes[0] && r.outside===0);
  const events=log.filter(e=>e.model===r.model && e!==r);
  assert.equal(events.length,r.requests*3);
  const items=[];
  for(let i=0;i<r.requests;i++) {
    const [start,status,usage]=events.slice(i*3,i*3+3);
    assert.ok(start.started===i+1 && status.http===200 && usage.sameModel && usage.index===i+1);
    items.push({responseDigest:usage.response,inputTokens:usage.input,outputTokens:usage.output});
  }
  meter(items,{requests:r.requests,inputTokens:r.input,outputTokens:r.output});
}
const gateway=read('review/dual348.txt');
const hits=[...gateway.matchAll(/DUAL verified=true match=Some\(\("(\w+)", "(\w+)"\)\)/g)];
assert.deepEqual(hits.map(m=>m[1]+'/'+m[2]),['a/ordered','b/crossProvider','a/weighted','b/weighted','a/weighted']);
assert.equal(gateway.match(/http=200/g)?.length,5);
const usage=[...gateway.matchAll(/input=Some\((\d+)\) output=Some\((\d+)\)/g)];
assert.equal(usage.length,5);
const samples=rows('review/public348');
assert.equal(samples[0].archive,checks.source);
for (const owner of hashes) {
  const cases=samples.filter(x=>x.owner===owner);
  assert.deepEqual(cases.map(x=>x.mode),['pass','wrong','install','bad-binding']);
  assert.ok(cases.every(x=>x.study===false && x.passed===(x.mode==='pass')));
}
assert.equal(samples.at(-1).cancelled,1);
const matrix=rows('review/matrix349');
assert.equal(new Set(matrix.map(x=>x.id)).size,15);
assert.ok(matrix.every(x=>!x.missing.length && x.counts[0]===x.counts[2] && x.expandedCounts[0]===x.expandedCounts[2]));
const registrations=matrix.reduce((s,x)=>s+Object.values(x.registered).flat().length,0);
assert.equal(registrations,104);
assert.equal(sum(matrix,'staleAfterRestore'),121);
const retained=rows('review/retention353');
const timed=rows('review/timers354');
assert.deepEqual(retained,timed.filter(r=>r.phase));
assert.deepEqual(retained.map(r=>r.phase),[...matrix.flatMap(m=>[m.id+'.off',m.id+'.restored']),'reopened']);
assert.ok(retained.every(r=>r.unchanged===2 && r.active===!r.phase.endsWith('.off')));
function auditRestart(restart) {
  const checkpoints=restart.filter(r=>r.phase);
  const restartedModules=restart.filter(r=>r.id);
  assert.equal(restart.length,47);
  assert.deepEqual(restartedModules.map(m=>m.id),matrix.map(m=>m.id));
  assert.deepEqual(checkpoints.map(r=>r.phase),[...retained.map(r=>r.phase),'processRestart']);
  assert.deepEqual(Object.keys(checkpoints[0].digests).sort(),
    ['tano.assistant-demo.v1','tano.demo.markdown.zh-cn.v1','tano.personal-plans.v1']);
  for (const value of Object.values(checkpoints[0].digests)) assert.match(value,/^[a-f0-9]{64}$/);
  for (const row of checkpoints) {
    assert.equal(row.unchanged,3);
    assert.equal(row.active,!row.phase.endsWith('.off'));
    assert.deepEqual(row.digests,checkpoints[0].digests);
  }
  for (const [i,row] of restartedModules.entries()) {
    assert.deepEqual(row.registered,matrix[i].registered);
    assert.deepEqual(row.missing,[]);
    assert.equal(row.counts[0],row.counts[2]);
    assert.equal(row.expandedCounts[0],row.expandedCounts[2]);
    assert.equal(row.staleAfterRestore,matrix[i].staleAfterRestore);
    assert.deepEqual([row.before,row.during,row.after].map(nodes=>new Set(nodes).size),row.expandedCounts);
    assert.deepEqual([...row.before].sort(),[...row.after].sort());
    const disappeared=row.before.filter(key=>!row.during.includes(key));
    assert.deepEqual(row.receipts.map(r=>r.key),disappeared);
    assert.equal(new Set(row.receipts.map(r=>r.ref)).size,row.staleAfterRestore);
    assert.equal(row.receipts.length,row.staleAfterRestore);
    assert.ok(row.receipts.every(r=>/^n[1-9][0-9]*$/.test(r.ref) && r.code==='stale_revision'));
  }
  return {withSession:checkpoints.length,storedKeys:Object.keys(checkpoints[0].digests),
    stale:sum(restartedModules,'staleAfterRestore'),processRestart:true};
}
const restartRuns=['sessions362','repeat362'].map(name=>auditRestart(rows('review/sessions/'+name)));
const actionRuns=['actions374','actions376','actions380'].map(name=>auditRestart(rows('review/lifecycle/'+name)));
assert.notEqual(files['review/lifecycle/actions374.jsonl'],files['review/lifecycle/actions376.jsonl']);
assert.notEqual(files['review/sessions/sessions362.jsonl'],files['review/sessions/repeat362.jsonl']);
const intervals=timed.filter(row=>row.stage);
assert.equal(intervals.length,9);
for (const id of ['tano.plans','tano.models','tano.agent-harness']) {
  const sequence=intervals.filter(row=>row.id===id);
  assert.deepEqual(sequence.map(row=>row.stage),['before','off','restored']);
  const count=id==='tano.plans'?3:1;
  for (const row of sequence) {
    const active=row.observed.filter(timer=>timer.active);
    assert.equal(active.length,row.stage==='off'?0:count);
    assert.equal(row.observed.length,row.stage==='restored'?2*count:count);
    for(const t of row.observed) {
      assert.ok(row.elapsed>=t.delay && (t.active?t.after>t.before:t.after===t.before));
    }
  }
  for(const timer of sequence[0].observed) {
    const prior=sequence[1].observed.find(t=>t.handle===timer.handle);
    const retired=sequence[2].observed.find(t=>t.handle===timer.handle);
    assert.ok(!retired.active && prior.after===retired.after);
  }
}
const sdk=read('review/sdk2.txt');
const initial=read('review/sdk.txt');
assert.ok(initial.includes('"stream":true,"ok":false,"status":429') && initial.includes('calls=Some(1) usage=Some((4165, 0))'));
assert.equal(initial.match(/http=200/g).length,3);
assert.equal(sdk.match(/http=200/g).length,4);
const sdkRows=sdk.split(/\r?\n/).filter(line=>line.startsWith('{')).map(JSON.parse);
for (const protocol of ['responses','messages']) {
  const attempts=sdkRows.filter(x=>x.protocol===protocol);
  assert.deepEqual(attempts.map(x=>x.stream),[false,true]);
  assert.ok(attempts.every(x=>x.ok && x.alias && x.done));
}
function sdkTokens(log) {
  const rows=[...log.matchAll(/usage=Some\(\((\d+), 0\)\)/g)];
  assert.equal(rows.length,2);
  return rows.reduce((n,m)=>n+Number(m[1]),0);
}
assert.equal(read('review/sdk-loop.txt').match(/json and stream verified/g).length,3);
console.log(JSON.stringify({scope:'record consistency only',files,hashes,board:first.digest,mail:source,
  browser:{groups:matrix.length,registrations,stale:sum(matrix,'staleAfterRestore'),
    retained:retained.length,intervals:intervals.length,
    restartRuns,actionRuns},
  sdk:{first:{requests:3,tokens:sdkTokens(initial)},second:{requests:4,tokens:sdkTokens(sdk)}},
  uniqueResponseDigests:responses.size,compatibility:{requests:sum(runs,'requests'),input:sum(runs,'input'),output:sum(runs,'output')},
  gateway:{requests:usage.length,input:sum(usage.map(m=>({n:Number(m[1])})),'n'),output:sum(usage.map(m=>({n:Number(m[2])})),'n')},
  studySamples:0},null,2));
