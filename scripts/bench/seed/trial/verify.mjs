// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';
import { checkGenerationChain } from '../experiment.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const folder = new URL('../../../../docs/architecture/workbench/evidence/seed/agent/chain/',import.meta.url);
const file = new URL('generations.json',folder);
const raw = await readFile(file);
const bundle = JSON.parse(raw);
const {packages,transitions} = bundle;
const events = transitions.map(t=>t.event);
const hashes = packages.map(sha);
const chain = checkGenerationChain(bundle,events[0].model,hashes[0]);
assert.equal(chain.length,2);
const entry = fileURLToPath(new URL('verify-browser.mjs',import.meta.url));
const builds = await build({configFile:false,envFile:false,logLevel:'error',
  define:{'process.env.NODE_ENV':'"production"'},
  build:{write:false,lib:{entry,name:'Verifier',formats:['iife']}}});
const assets = [builds].flat().flatMap(result=>result.output);
assert.equal(assets.length,1);
const code = assets[0].code;
const cases = [];
const browser = await chromium.launch();
try {
  for(let index=0;index<packages.length;index++){
    const context = await browser.newContext({serviceWorkers:'block'});
    const url = 'https://verification.invalid/';
    let outside = 0;
    await context.route('**/*',route=>{
      if(route.request().url()===url && route.request().isNavigationRequest())
        return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
      outside++;
      return route.abort();
    });
    await context.routeWebSocket('**/*',socket=>{outside++;socket.close();});
    const page = await context.newPage();
    await page.goto(url);
    await context.setOffline(true);
    await page.addScriptTag({content:code});
    const result = await page.evaluate(input=>window.Verifier.verify(input),{packages,events,hashes,index});
    await context.close();
    assert.equal(outside,0);
    cases.push({...result,outside});
    console.log(JSON.stringify(cases.at(-1)));
  }
} finally { await browser.close(); }
assert.deepEqual(await readFile(file),raw);
const record = {utc:new Date().toISOString(),command:'node scripts/bench/seed/trial/verify.mjs',
  scope:'Controlled public regression on exported packages in fresh offline Chromium contexts. No provider, private profile, ledger, holdout or capability improvement measurement.',
  limits:'Boot fixtures use exported approval projections and test pins. First-call RPC failure injected in executor. firstCall invokes recovery from verifier, hostRecovery exercises bootSeed automatic recovery and reopening. No claim of original approval authenticity or upstream billing.',
  chromium:browser.version(),source:sha(raw),host:sha(code),runner:sha(await readFile(new URL(import.meta.url))),
  chainFormat:true,cases};
await writeFile(new URL('verification.json',folder),JSON.stringify(record,null,2)+'\n');
