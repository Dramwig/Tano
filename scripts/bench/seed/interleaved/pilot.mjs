// SPDX-License-Identifier: Apache-2.0
// Public exercise. No exam access, no installation, no study observation.
import { readFileSync } from 'node:fs';
import { buildTrial, trial } from '../trial/index.mjs';
import { connect, guidance, sha } from './provider.mjs';
import assert from 'node:assert/strict';

assert.deepEqual(process.argv.slice(2), ['--live-public']);
const {packages} = JSON.parse(readFileSync('docs/architecture/workbench/evidence/seed/agent/chain/generations.json'));
const host = await buildTrial();
const provider = await connect();
const id='example.counter';
const goal='制作持久化计数器，初值 0，按钮 add 每次加一，数值单独显示在 count。\n'+guidance;
const steps=[{node:'add',action:'press'},{node:'count',label:'1'},{node:'host',action:'restart'},{node:'count',label:'1'}];
await Promise.all(packages.map(async (source, i) => {
  const calls=[];
  const version=sha(source);
  try {
    const out = await trial({...host,source,version,id,goal,diagnostics:true,stopWorkMs:Date.now()+300000,
      complete:(req,stop)=>provider.complete(req,stop,calls,()=>{}),
      loadTests:()=>[JSON.stringify({id,steps})]});
    console.log(JSON.stringify({pilot:true,i,version,host:host.digest,calls,pass:out.passed,
      violation:out.violation,details:out.results,submission:out.submission,completed:out.receipt.completed}));
  } catch {
    console.log(JSON.stringify({pilot:true,i,version,calls,error:true}));
    process.exitCode=1;
  }
}));
