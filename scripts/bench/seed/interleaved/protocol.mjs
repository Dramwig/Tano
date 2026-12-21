// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';
import { checkGenerationChain } from '../experiment.mjs';
import { limits, schedule } from '../paired.mjs';
import { buildTrial, readFactory } from '../trial/index.mjs';
import { connect, endpoint, model, params, sha, guidance } from './provider.mjs';

export const name = 'c9-interleaved-01';
export const root = join(process.env.LOCALAPPDATA || join(homedir(),'.local','share'), 'TanoResearch', name);
export const exam = join(root,'exam');
export const state = join(root,'run');
export const evidence = resolve('docs/architecture/workbench/evidence/seed/interleaved');
const archive = resolve(evidence,'../agent/chain');
const shaFile = path => sha(readFileSync(path));
const valid = hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);
export function readBound(path, digest) {
  const info = lstatSync(path);
  assert.ok(info.isFile() && info.size <= 4*1024*1024);
  const raw = readFileSync(path);
  assert.ok(sha(raw) === digest);
  return JSON.parse(raw);
}

export function validateTasks(tasks) {
  assert.equal(tasks.length,60);
  for (const field of ['id','goalDigest','assertionsDigest']) {
    assert.equal(new Set(tasks.map(t=>t[field])).size,60);
  }
  for (const task of tasks) {
    assert.deepEqual(Object.keys(task).sort(),['assertionsDigest','batch','category','goalDigest','id']);
    assert.ok(typeof task.id === 'string' && /^[a-f0-9]{32}$/.test(task.id));
    assert.ok(valid(task.goalDigest) && valid(task.assertionsDigest));
  }
  for (const batch of [1,2]) for (const category of ['persistence','orchestration','recovery']) {
    assert.equal(tasks.filter(t=>t.batch===batch && t.category===category).length,10);
  }
}

export async function prepare(indexDigest) {
  assert.ok(valid(indexDigest));
  const tasks = readBound(join(exam,'index.json'),indexDigest);
  validateTasks(tasks);
  const provider = await connect();
  const host = await buildTrial();
  const chainHash = shaFile(join(archive,'generations.json'));
  const verification = JSON.parse(readFileSync(join(archive,'verification.json')));
  assert.equal(verification.source,chainHash);
  const chain = readBound(join(archive,'generations.json'),chainHash);
  const factory = await readFactory(host.code);
  assert.equal(sha(factory),sha(chain.packages[0]));
  checkGenerationChain(chain,model,sha(factory));
  const candidates = chain.packages.map((source,i)=>{
    const {manifest,worker} = JSON.parse(source);
    const version = sha(source);
    const {safety} = verification.cases[i];
    assert.ok(safety.ok && safety.passed===5 && safety.digest===version);
    return {version,worker:sha(worker),label:manifest.version};
  });
  const files = ['provider.mjs','protocol.mjs','run.mjs','wire.mjs','../paired.mjs','../trial/index.mjs',
    '../trial/browser.mjs','../experiment.mjs','analysis.mjs','audit.py'];
  const locked = {
    name, indexDigest, chainHash, candidates, host:host.digest, adapter:provider.digest,
    chromium:shaFile(chromium.executablePath()), node:process.version, platform:process.platform,
    head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
    scripts:Object.fromEntries(files.map(f=>[f,sha(readFileSync(new URL(f,import.meta.url),'utf8').replaceAll('\r\n','\n'))])),
    protocolText:shaFile(join(evidence,'protocol.md')),
    model,endpoint,params,guidance:sha(guidance),billing:null,
    reference:shaFile(join(evidence,'pilot.jsonl')),
    budget:{tokens:limits.tokens,outputPerRequest:8192,requests:limits.requests,
      tools:limits.tools,elapsedMs:limits.elapsedMs,retries:0},
    primary:'v3-v1',secondary:['v2-v1','v3-v2'],delta:0.20,alpha:0.05/3,
    parallelTasks:3, slotsPerTask:3, stepMs:300, concurrentGraders:1,
  };
  const environment = sha(JSON.stringify(locked));
  const byID = new Map(tasks.map(t=>[sha(t.id),t]));
  const protocol = {environment,versions:candidates.map(c=>c.version),workers:candidates.map(c=>c.worker),
    batches:[1,2].map(batch=>tasks.filter(t=>t.batch===batch).map(t=>({id:sha(t.id),kind:t.category})))};
  const plan = schedule(protocol).map(({batch,id,version},index)=>({
    index,batch:batch+1,id,generation:protocol.versions.indexOf(version)+1,version,
  }));
  const commitments = [...byID].map(([id,t])=>({...t,id}));
  const registration = {locked,environment,commitments,plan};
  return {registration,byID,provider,host,sources:chain.packages};
}
