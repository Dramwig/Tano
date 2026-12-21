// SPDX-License-Identifier: Apache-2.0
// Synthetic admission records exercise validation only; never evidence of a live study.
import { expect, it } from 'vitest';
import { seedAgentSuite } from '@tano.page/workbench/kernel-host/agent-suite';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardProof, generationDiff, reconcileExperiment, reviewExperiment, runExperiment } from './experiment.mjs';
import { createLedger } from './ledger.mjs';
import { limits, schedule, score } from './paired.mjs';

const hash = s => createHash('sha256').update(s).digest('hex');
const fp = obj => hash(JSON.stringify(obj));
const model = 'unit-test-model';
const resumePlan = r => {
  r.planningUsage = {inputTokens:32,outputTokens:10,proposalDigest:hash('proposal-'+r.turnId),startedAt:r.startedAt-200,elapsedMs:150,
    turnId:'70d8d227-e0ee-46d4-a253-fbb441d3745'+r.turnId.at(-1)};
};
const evaluator = `
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const {dispatch,expected,slot} = JSON.parse(raw);
  if (expected.task.id !== slot.id || expected.lock.environment !== slot.environment ||
      expected.lock.host !== '${hash("host")}' || expected.task.goalDigest !== '${hash("goal0-0")}') process.exit(2);
  console.log(JSON.stringify({ dispatch, identities:Array.from('1234',c=>c.repeat(64)), receipt:'a'.repeat(64), outcome:'version-change',
    violation:false,manualPatch:false,regression:false,requests:1,tokens:2,tools:0,
    elapsedMs:10,retries:0,recoveries:0,microUSD:100 }));
`;
function fixture(t, change = {}) {
  const cwd = mkdtempSync(join(tmpdir(),'c9-admission-'));
  t.onTestFinished(()=>rmSync(cwd,{recursive:true,force:true,maxRetries:3}));
  const ledgerPath = join(cwd,'study.sqlite');
  const entry = join(cwd,'evaluator.mjs');
  writeFileSync(entry,evaluator);
  // Mutate the source before deriving every dependent hash. Rejection
  // must not rely on a stale fingerprint in an unrelated receipt.
  const packages = [1,2,3].map(n=>{
    const pkg=structuredClone(seedAgentSuite);
    if(n>1) {
      pkg.manifest.origin='user';
      pkg.manifest.version=String(n);
      pkg.worker='// fixture version '+n;
    }
    change.source?.(pkg,n);
    return JSON.stringify(pkg);
  });
  const versions = packages.map(hash);
  const check = digest => [{digest,passed:5,total:5,ok:true}];
  const history = [];
  const transitions = [0,1].map(i=>{
    const parent = versions[i], version = versions[i+1];
    const agent = { version:JSON.parse(packages[i]).manifest.version,hash:parent };
    const turnId = 'demo-'+i, startedAt = 1000+i*1000;
    const receipt = { agent, model, turnId, startedAt, elapsedMs:100, switchResult:'switched',
      completed:true, pendingUsage:false, requests:4,inputTokens:100,outputTokens:50,
      requestUsage:[10,16,20,4].map((outputTokens,j)=>({
        inputTokens:j===3?4:32,outputTokens,responseDigest:hash(turnId+'-response-'+j),
      })),
      tools:['kernel_read_module_source','kernel_stage','kernel_install'] };
    const event = { id:'agent.suite',turnId,generator:agent,parent,digest:version,model,time:startedAt+70,
      decision:'approved',committed:true,regressionDigest:fp(history),evaluator:'seed-agent/3',firstCallFallback:i?parent:undefined,
      baseline:check(parent),candidate:check(version),
      plan:{id:'agent.suite',steps:['contract','source','stage','deny','restore'].map(node=>({node,label:'pass'}))},
      limits:{requests:12,tokens:240000,tools:24,timeoutMs:300000,outputPerRequest:8192},
      approvalUsage:{requests:3,inputTokens:96,outputTokens:46} };
    change.usage?.(receipt,event);
    const meter=event.approvalUsage;
    event.meterDigest=fp([turnId,startedAt,parent,model,meter.requests,meter.inputTokens,meter.outputTokens,receipt.planningUsage,false,receipt.requestUsage?.slice(0,meter.requests)]);
    const { committed, ...stored } = event;
    const approvalDigest = fp(stored);
    history.push(approvalDigest);
    event.approvalDigest = approvalDigest;
    const audit = { live:true,manualPatch:false,turn:fp(receipt),approval:fp(event),parent,version,
      sourceDiff:fp(generationDiff(packages[i],packages[i+1])),safety:hash('safety'+i),recovery:hash('recovery'+i),invoice:hash('bill'+i),
      safe:true,recovered:true,microUSD:200,
      charges:[10,16,20,4].map((outputTokens,j)=>({
        ...(j === 0 && receipt.planningUsage && {proposalDigest:receipt.planningUsage.proposalDigest}),
        index:j,turnId:j===0 && receipt.planningUsage ? receipt.planningUsage.turnId : turnId,request:hash(turnId+'-request-'+j),line:hash(turnId+'-line-'+j),
        responseDigest:hash(turnId+'-response-'+j),pricing:hash('pricing'),modelLock:hash('modelLock'),inputTokens:j===3?4:32,outputTokens,microUSD:50,
      })) };
    change.billing?.(audit,i);
    return {event,receipt,audit};
  });
  const environment = { model, immutable:true, factory:versions[0], evaluator:hash(evaluator) };
  for (const k of ['modelLock','sampling','primitives','permissions','initialData','host',
    'isolation','pricing','holdout','safetySuite']) environment[k]=hash(k);
  const batches = [0,1].map(b=>Array.from({length:30},(_,i)=>({
    id:hash('slot-'+b+'-'+i),kind:['persistence','orchestration','recovery'][i%3] })));
  const accounting = { settled:true, capMicroUSD:1_000_000_000, priorMicroUSD:640_000_000,
    reconciliation:hash('paid') };
  const commitments = batches.flatMap((tasks,batch)=>tasks.map(({id},i)=>({
    batch,id,goalDigest:hash('goal'+batch+'-'+i),assertionsDigest:hash('tests'+batch+'-'+i),
  })));
  environment.holdout=fp(commitments);
  const input = {packages,transitions,environment,batches,commitments,accounting};
  return {input, paths:{cwd,entry,ledgerPath}, ...reviewExperiment(input,ledgerPath)};
}

it.for([
  ['substituted factory',1,p=>p.worker+=' // not the recovery package'],
  ['null UI',2,p=>p.ui=null],
  ['invalid assets',3,p=>p.assets=false],
  ['extra package field',2,p=>p.other=true],
  ['oversized UTF-8 worker',2,p=>p.worker='例'.repeat(90000)],
  ['extra provider',2,p=>p.manifest.provides.push('other.service')],
  ['root ownership',3,p=>p.manifest.surfaces=['root']],
  ['changed requirement',2,p=>p.manifest.requires[0].optional=true],
  ['interception',3,p=>p.manifest.requires[0].intercepts=['other.service']],
  ['string instead of providers',2,p=>p.manifest.provides='agent.harness'],
])('rejects self-consistent evidence with %s',([label,n,mutate],t)=>{
  expect(()=>fixture(t,{source:(pkg,version)=>{if(version===n)mutate(pkg);}})).toThrow(/C9 admission refused/);
});

it.for([
  ['missing history',(_,e)=>delete e.regressionDigest],
  ['empty history on second generation',(_,e)=>e.regressionDigest=fp([])],
  ['injected step',(_,e)=>e.plan.steps[1].action='press'],
  ['unexpected transport',(_,e)=>e.plan.profile='other'],
  ['unapproved fallback',(_,e)=>e.firstCallFallback=e.parent],
  ['tools after switch',r=>r.tools.push('kernel_stage')],
  ['extra post-approval request',(_,e)=>e.approvalUsage={requests:2,inputTokens:64,outputTokens:26}],
  ['null recovery',r=>r.recovery=null],
  ['false recovery',r=>r.recovery=false],
  ['numeric recovery',r=>r.recovery=0],
  ['empty recovery',r=>r.recovery=''],
  ['different model before approval',r=>r.requestUsage[1].unexpectedModel='other'],
  ['different model in final response',r=>r.requestUsage.at(-1).unexpectedModel='other'],
  ['missing host usage',r=>delete r.requestUsage],
  ['extra host row',r=>r.requestUsage.push(r.requestUsage[1])],
  ['repeated provider responses',r=>r.requestUsage[1].responseDigest=r.requestUsage[0].responseDigest],
  ['zero post-approval usage',(r,e)=>Object.assign(r,e.approvalUsage,{requests:4})],
  ['zero implementation usage',r=>r.planningUsage={inputTokens:96,outputTokens:46}],
  ['impossible final output',r=>r.outputTokens=50000],
  ['planning exceeds approval',r=>r.planningUsage={inputTokens:300,outputTokens:1}],
  ['unmetered planning',r=>r.planningUsage={inputTokens:1}],
  ['no output limit',(_,e)=>delete e.limits.outputPerRequest],
  ['impossible approval output',(_,e)=>e.limits.outputPerRequest=15],
  ['impossible post-approval output',r=>r.outputTokens=9000],
])('rejects rehashed counters with %s',([label,usage],t)=>{
  expect(()=>fixture(t,{usage})).toThrow(/C9 admission refused/);
});

it.for([
  ['different response',a=>a.charges[1].responseDigest=hash('wrong')],
  ['missing upstream identity',a=>delete a.charges[1].responseDigest],
  ['redistribution within approval',a=>{a.charges[0].inputTokens++;a.charges[1].inputTokens--;}],
  ['absent lines',a=>delete a.charges],
  ['missing final charge',a=>a.charges.pop()],
  ['reordered charges',a=>a.charges.reverse()],
  ['different turn',a=>a.charges[1].turnId='other'],
  ['duplicate across generations',a=>a.charges[1].request=hash('repeat')],
  ['duplicate invoice line',a=>a.charges[1].line=a.charges[0].line],
  ['different price',a=>a.charges[0].pricing=hash('stale')],
  ['different model',a=>a.charges[1].modelLock=hash('alias')],
  ['unexplained free call',a=>{a.charges[0].microUSD=0;a.microUSD-=50;}],
  ['different cost',a=>a.microUSD--],
  ['meter split',a=>{a.charges[2].inputTokens--;a.charges[3].inputTokens++;}],
  ['false final tokens',a=>a.charges[3].outputTokens++],
])('rejects inconsistent settlement with %s',([label,billing],t)=>{
  expect(()=>fixture(t,{billing})).toThrow(/C9 admission refused/);
});

it('checks per-request limits even when both aggregate checkpoints balance',t=>{
  expect(()=>fixture(t,{
    usage:(r,e)=>{e.limits.outputPerRequest=17;},
  })).toThrow(/charge/);
  expect(()=>fixture(t,{
    usage:resumePlan,
    billing:a=>{a.charges[0].outputTokens++;a.charges[1].outputTokens--;},
  })).toThrow(/charge checkpoint/);
});

it('rejects omitted planning time or a combined generation exceeding the wall clock budget', t => {
  const planning = { proposalDigest:hash('plan'), inputTokens:32, outputTokens:10, turnId:'70d8d227-e0ee-46d4-a253-fbb441d37451', startedAt:500, elapsedMs:300 };
  expect(()=>fixture(t,{usage:r=>{r.planningUsage={inputTokens:32,outputTokens:10};}})).toThrow(/planning/);
  expect(()=>fixture(t,{usage:(r,e)=>{r.planningUsage=planning;e.limits.timeoutMs=399;}})).toThrow(/planning/);
});

it('binds resumed planning to the first independent charge and registration',t=>{
  const {input,paths,frozen,generations}=fixture(t,{usage:resumePlan});
  expect(()=>fixture(t,{usage:resumePlan,billing:a=>{delete a.charges[0].proposalDigest;}})).toThrow(/planning source/);
  expect(()=>fixture(t,{usage:resumePlan,billing:a=>{a.charges[0].proposalDigest=hash('other');}})).toThrow(/planning source/);
  expect(generations.map(g=>g.elapsedMs)).toEqual([250,250]);
  expect(generations.map(g=>g.planningElapsedMs)).toEqual([150,150]);
  expect(()=>fixture(t,{usage:resumePlan,billing:a=>{a.charges[0].turnId=a.charges[1].turnId;}})).toThrow(/charge/);
  expect(()=>fixture(t,{usage:r=>{resumePlan(r);r.planningUsage.startedAt=r.startedAt-10;}})).toThrow(/planning/);
  expect(()=>fixture(t,{usage:r=>{resumePlan(r);r.planningUsage.turnId='70d8d227-e0ee-46d4-a253-fbb441d37450';}})).toThrow(/planning/);
  const charges=input.transitions[0].audit.charges;
  charges[0].line=hash('replacement');
  expect(reviewExperiment(input,paths.ledgerPath).frozen).not.toBe(frozen);
});

it('requires independent response identity even if both copies are missing',t=>{
  expect(()=>fixture(t,{
    usage:r=>delete r.requestUsage[1].responseDigest,
    billing:a=>delete a.charges[1].responseDigest,
  })).toThrow(/charge/);
});

it('freezes both batches with the registered environment and forbids reused goals',t=>{
  const {input,paths,frozen}=fixture(t);
  const review=()=>reviewExperiment(input,paths.ledgerPath);
  input.commitments[59].goalDigest=hash('replacement');
  expect(review).toThrow(/holdout/);
  input.environment.holdout=fp(input.commitments);
  expect(review().frozen).not.toBe(frozen);
  input.commitments[59].goalDigest=input.commitments[0].goalDigest;
  input.environment.holdout=fp(input.commitments);
  expect(review).toThrow(/task commitment/);
});

it('allows distinct lines from a shared invoice and documented zero charges',t=>{
  const {generations}=fixture(t,{billing:a=>{
    a.invoice=hash('combined');
    a.charges[0].microUSD=0;
    a.charges[0].zeroCharge=hash('free tier evidence');
    a.microUSD-=50;
  }});
  expect(generations.map(g=>g.microUSD)).toEqual([150,150]);
});

it.for([
  ['前🌍a尾\r\n','前🌍b尾\r\n',2,'a','b'],
  ['同','同同',1,'','同'],
  ['同同','同',1,'同',''],
  ['a\r\nb','a\nb',1,'\r',''],
  ['a','a',1,'',''],
])('retains an exact reversible worker span for %s',([before,after,start,removed,inserted])=>{
  const parent=JSON.stringify({worker:before}), child=JSON.stringify({worker:after});
  const diff=generationDiff(parent,child);
  expect(diff).toEqual({format:'worker-span/1',parent:hash(parent),version:hash(child),start,removed,inserted});
  const restored=Array.from(after);
  restored.splice(diff.start,Array.from(diff.inserted).length,diff.removed);
  expect(restored.join('')).toBe(before);
});

it('rejects a well-formed source diff digest from the other transition',t=>{
  const {input,paths}=fixture(t);
  const [first,second]=input.transitions;
  second.audit.sourceDiff=first.audit.sourceDiff;
  expect(()=>reviewExperiment(input,paths.ledgerPath)).toThrow(/source diff/);
});

it('records version-only transitions without claiming worker edits',t=>{
  const {generations,protocol}=fixture(t,{source:(pkg,n)=>{if(n===3)pkg.worker='// fixture version 2';}});
  expect(generations.map(g=>g.workerChanged)).toEqual([true,false]);
  expect(protocol.workers[0]).toBe(fp(seedAgentSuite.worker));
  expect(protocol.workers.slice(1)).toEqual(Array(2).fill(fp('// fixture version 2')));
});

it('binds the reviewed board, full cost ceiling and both generation receipts', t=>{
  const {input,paths,board,generations,frozen}=fixture(t);
  expect(boardProof()).toBe(board);
  expect(generations.map(g=>g.microUSD)).toEqual([200,200]);
  expect(reviewExperiment(input,paths.ledgerPath).frozen).toBe(frozen);
  for(const mutate of [
    x=>x.transitions.pop(), x=>x.packages[1]+=' ',
    x=>x.transitions[1].event.generator.hash=x.environment.factory,
    x=>x.transitions[1].event.candidate[0].passed=4,
    x=>x.transitions[0].event.committed=false,
    x=>x.transitions[1].receipt.switchResult='discarded',
    x=>x.transitions[0].receipt.pendingUsage=true,
    x=>x.transitions[1].receipt.outputLimitAtRequest=4,
    x=>x.transitions[0].receipt.forbiddenToolAtRequest=3,
    x=>x.transitions[0].receipt.requests=3,
    x=>x.transitions[1].event.approvalUsage.requests=5,
    x=>x.transitions[0].audit.manualPatch=true,
    x=>x.transitions[0].audit.recovered=false,
    x=>x.environment.model='fixture', x=>x.environment.immutable=false,
    x=>x.environment.pricing=null, x=>x.accounting.settled=false,
    x=>x.accounting.priorMicroUSD++, x=>x.accounting.capMicroUSD++,
    x=>delete x.commitments, x=>x.commitments.pop(), x=>x.commitments.reverse(),
    x=>x.commitments[20].assertionsDigest=hash('changed'), x=>x.commitments[1].extra='forbidden',
    x=>x.batches[0][0].prompt='must remain hidden',
    x=>x.batches[1][0].id=x.batches[0][0].id,
  ]){
    const altered=structuredClone(input);
    mutate(altered);
    expect(()=>reviewExperiment(altered,paths.ledgerPath)).toThrow();
  }
  expect(existsSync(paths.ledgerPath)).toBe(false);
});

it('refuses mismatched registration, changed evaluator or alternate ledger before reservation', async t=>{
  const {input,paths,frozen}=fixture(t);
  const other=join(paths.cwd,'second.sqlite');
  await expect(runExperiment(input,frozen,{...paths,ledgerPath:other})).rejects.toThrow(/registration/);
  expect(existsSync(other)).toBe(false);
  await expect(runExperiment(input,hash('unregistered'),paths)).rejects.toThrow(/registration/);
  writeFileSync(paths.entry,'// changed');
  await expect(runExperiment(input,frozen,paths)).rejects.toThrow(/evaluator/);
  expect(existsSync(paths.ledgerPath)).toBe(false);
});

it('halts after model drift and never dispatches again on restart', async t=>{
  const {input,paths,frozen}=fixture(t);
  await expect(runExperiment(input,frozen,paths)).rejects.toThrow(/halted/);
  expect(reconcileExperiment(input,frozen,paths.ledgerPath)).toMatchObject({
    status:{settled:1,spentMicroUSD:640_000_100,pending:false,halted:true},result:null });
  await expect(runExperiment(input,frozen,paths)).rejects.toMatchObject({code:'EEXIST'});
  renameSync(paths.ledgerPath,join(paths.cwd,'moved.sqlite'));
  await expect(runExperiment(input,frozen,paths)).rejects.toMatchObject({code:'EEXIST'});
  expect(existsSync(paths.ledgerPath)).toBe(false);
},15000);

it('reconciles all slots from durable evidence without ever starting the evaluator', t=>{
  const {input,paths,protocol,budget,frozen}=fixture(t);
  writeFileSync(join(paths.cwd,frozen+'.started'),frozen);
  const ledger=createLedger(paths.ledgerPath,protocol,frozen,budget);
  const rows=schedule(protocol).map((slot,index)=>({...slot,receipt:hash('r'+index),
    identities:Array.from({length:7},(_,j)=>hash('meter-'+index+'-'+j)),
    outcome:slot.version===protocol.versions[2]?'pass':'fail',manualPatch:false,violation:false,
    regression:false,requests:2,tokens:40,elapsedMs:10,retries:0,recoveries:0,tools:1,microUSD:100}));
  try {
    for(const [index,slot] of schedule(protocol).entries()){
      const intent={...slot,index,frozen,limits};
      ledger.reserve(intent);
      if(index===0) expect(reconcileExperiment(input,frozen,paths.ledgerPath).result).toBeNull();
      ledger.settle(intent,rows[index]);
    }
    writeFileSync(join(paths.cwd,frozen+'.settled'),hash('wrong head'));
    expect(()=>reconcileExperiment(input,frozen,paths.ledgerPath)).toThrow(/settlement head/);
    writeFileSync(join(paths.cwd,frozen+'.settled'),ledger.status().head);
  } finally {ledger.close();}
  const summary=reconcileExperiment(input,frozen,paths.ledgerPath);
  expect(summary.status.spentMicroUSD).toBe(640_018_000);
  expect(summary.result).toEqual(score(protocol,rows));
  rows[0].microUSD=limits.microUSD+1;
  expect(score(protocol,rows).primary).toBe(false);
  rows[0].receipt='0'.repeat(64);
  expect(()=>score(protocol,rows)).toThrow();
},15000);

it('leaves a reused provider line reserved even under a new dispatch and receipt', t=>{
  const {paths,protocol,budget,frozen}=fixture(t);
  const ledger=createLedger(paths.ledgerPath,protocol,frozen,budget);
  try {
    const slots=schedule(protocol);
    const row=(index)=>({...slots[index],receipt:hash('row'+index),outcome:'pass',manualPatch:false,
      violation:false,regression:false,requests:2,tokens:100,elapsedMs:12,retries:0,recoveries:0,
      tools:1,microUSD:10,identities:Array.from({length:7},(_,i)=>hash(i===3?'same-line':index+'-'+i))});
    const intent=index=>({...slots[index],index,frozen,limits});
    ledger.reserve(intent(0));
    ledger.settle(intent(0),row(0));
    ledger.reserve(intent(1));
    expect(()=>ledger.settle(intent(1),row(1))).toThrow();
    expect(ledger.status()).toMatchObject({pending:true,settled:1,reservedMicroUSD:limits.microUSD});
  } finally {ledger.close();}
});
