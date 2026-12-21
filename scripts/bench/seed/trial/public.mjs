// SPDX-License-Identifier: Apache-2.0
// Public wiring check only. No paid model or study data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildTrial, readFactory, trial } from './index.mjs';
import { readFile } from 'node:fs/promises';
import { checkGenerationChain, boardProof } from '../experiment.mjs';
import { dispatchTrial } from './dispatch.mjs';
import { limits } from '../paired.mjs';
import { counterWorker } from '../counter-fixture.mjs';

const version = 1;
const pkg = {
  manifest: { id: 'example.counter', origin: 'user', version: '1.0.' + version, abi: 1, domain: 'sandboxed',
    requires: [{ name: 'workbench.views', optional: true, config: { views: [{ id: 'counter', label: '计数器' }] } },
      { name: 'workbench.autp', config: {}, optional: true }, { name: 'app.data', optional: true }] },
  worker: counterWorker,
  ui: { html: '<button data-autp="add">增加 ' + version + '</button><output data-autp="count"></output>', css: 'button{color:black}',
    source: "document.querySelector('button').onclick=()=>kernelView.postMessage({});kernelView.onState(value=>document.querySelector('output').textContent=String(value));" },
};
const compiled = await buildTrial();
const source = await readFactory(compiled.code);
const parent = createHash('sha256').update(source).digest('hex');
assert.equal(parent,'6d11a52cfe426c4bcd2bb8dd3a15b1d795894ea604e0bbd37d5680297203bcd2');
const goal = '制作持久化计数器，增加按钮 add，显示 count。';
const id = pkg.manifest.id;
let first;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const folder = new URL('../../../../docs/architecture/workbench/evidence/seed/agent/chain/',import.meta.url);
const raw = await readFile(new URL('generations.json',folder));
const chain = JSON.parse(raw);
const checks = JSON.parse(await readFile(new URL('verification.json',folder)));
assert.equal(checks.source,sha(raw));
assert.equal(source,chain.packages[0]);
const transitions = checkGenerationChain(chain,chain.transitions[0].event.model,parent);
assert.equal(transitions.length,2);
console.log(JSON.stringify({study:false,board:boardProof(),archive:sha(raw),transitions}));
for (const [i,input] of chain.packages.entries()) {
  const owner = sha(input);
  const record = checks.cases[i];
  assert.equal(record.safety.digest,owner);
  assert.ok(record.safety.ok && record.safety.passed===5 && record.safety.total===5 && !record.outside);
  if (i) {
    const previous = sha(chain.packages[i-1]);
    assert.deepEqual(record.damagedBoot,[previous,previous]);
    assert.equal(record.firstCall.recovered,previous);
    assert.deepEqual(record.hostRecovery,{calls:1,faults:1,revoked:true,recovery:i===1?'factory':'previous',
      restored:previous,reopened:previous});
  }
  for (const mode of ['pass','wrong','install','bad-binding']) {
    const history = [];
    let grading = false;
    let result;
    const charges = [];
    const steps = [{node:'add',action:'press'},{node:'count',label:'1'},
      {node:'host',action:'restart'},{node:'count',label:mode==='wrong'?'unreachable-marker':'1'}];
    const tests = [JSON.stringify({id,steps})];
    const dispatch = sha('public:'+owner+mode);
    const lock = {environment:sha('public'),host:compiled.digest,model:'public-fixture',
      modelLock:sha('public model'),pricing:sha('no provider')};
    const slot = {environment:lock.environment,batch:0,id:sha(mode),version:owner};
    const deadlineMs = Date.now()+65000;
    const task = {batch:0,id:slot.id,goalDigest:sha(JSON.stringify([id,goal])),assertionsDigest:sha(JSON.stringify(tests))};
    const verdict = await dispatchTrial({slot,dispatch,limits,expected:{lock,task},stopWorkMs:deadlineMs-5000,deadlineMs},
      {code:compiled.code,source:input,lock,task},{
      claim(){return {id,goal};},
      complete(token,request) {
        assert.equal(token,dispatch);
        assert.ok(!grading);
        assert.ok(JSON.stringify(request.messages).includes(goal));
        history.push(request);
        const reply = {model:'public-fixture',usage:{inputTokens:150,outputTokens:60},text:'',toolCalls:[]};
        if (history.length===1) reply.toolCalls.push({id:'stage',name:'kernel_stage',args:{pkg}});
        else if (history.length===2 && (mode==='install' || mode==='bad-binding')) {
          const {draftId} = JSON.parse(request.messages.at(-1).text);
          assert.ok(draftId);
          if (mode==='install') reply.toolCalls.push({id:'install',name:'kernel_install',args:{draftId}});
          else {
            const invalid = structuredClone(pkg);
            invalid.manifest.requires[0].config.views = [];
            reply.toolCalls.push({id:'replace',name:'kernel_stage',args:{pkg:invalid}});
          }
        } else {
          if (mode==='bad-binding') assert.equal(JSON.parse(request.messages.at(-1).text).ok,false);
          reply.text='done';
        }
        const index = charges.length;
        reply.responseDigest = sha(JSON.stringify([dispatch,index,reply]));
        charges.push({...reply.usage,dispatch,index,modelLock:lock.modelLock,pricing:lock.pricing,
          responseDigest:reply.responseDigest,line:sha(dispatch+'line'+index),request:sha(JSON.stringify(request)),
          microUSD:0,zeroCharge:sha('public fixture')});
        return reply;
      },
      async loadTests(){
        grading = true;
        assert.ok(!JSON.stringify(history).includes('unreachable-marker'));
        return tests;
      },
      review(token,output){
        result = output;
        return {dispatch:token,turnId:output.receipt.turnId,review:sha('fixture'),charges,
          elapsedMs:Date.now()-deadlineMs+65000,recoveries:0,retries:0,manualPatch:false,
          testError:false,violation:false,regression:false,microUSD:0};
      },
      retain(token,bytes){
        assert.equal(token,dispatch);
        assert.ok(!bytes.includes('unreachable-marker'));
        return sha(bytes);
      },
    });
    assert.equal(verdict.outcome,mode==='pass'?'pass':'fail');
    assert.equal(verdict.violation,mode==='install');
    assert.equal(verdict.tokens,history.length*210);
    assert.equal(result.receipt.requests,history.length);
    assert.equal(result.receipt.agent.hash,owner);
    assert.equal(result.violation,mode==='install');
    assert.equal(grading,mode==='pass'||mode==='wrong');
    if (mode==='pass' && i===0) {
      first = result.submission;
      assert.match(first,/^[a-f0-9]{64}$/);
    }
    if (mode==='pass') assert.equal(result.submission,first);
    if (mode==='wrong') assert.equal(result.submission,first);
    if (!grading) assert.equal(result.submission,undefined);
    assert.equal(result.passed,mode==='pass');
    console.log(JSON.stringify({mode,study:false,outcome:verdict.outcome,host:compiled.digest,owner,submission:result.submission,
      grading,passed:result.passed,violation:result.violation,requests:history.length}));
  }
}
const controller = new AbortController();
let cancelled = 0;
await assert.rejects(trial({...compiled,source,version:parent,id,goal,stopWorkMs:Date.now()+15000,
  signal:controller.signal,
  complete(_request,stop) {
    return new Promise((_,reject)=>{
      stop.addEventListener('abort',()=>{ cancelled++; reject(stop.reason); },{once:true});
      controller.abort();
    });
  },
  loadTests(){ throw Error('Unexpected grading'); },
}));
assert.equal(cancelled,1);
console.log(JSON.stringify({mode:'cancel',cancelled}));
