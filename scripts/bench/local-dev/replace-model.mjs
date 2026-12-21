// SPDX-License-Identifier: Apache-2.0
// C6 compatibility only. No study, private profile, user data or install approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'vite';

assert.deepEqual(process.argv.slice(2), ['--reject-only']);
assert.ok(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG);
const env = parseEnv(await readFile(new URL('.env.local',import.meta.url),'utf8'));
const providers = [
  ['deepseek-flash','https://api.deepseek.com/v1',env.TANO_DEEPSEEK_KEY],
  ['gpt-6.1-sol',env.DIAKTOROS_BASE_URL,env.DIAKTOROS_API_KEY],
];
const bundle = await build({configFile:false,envFile:false,logLevel:'error',
  define:{'process.env.NODE_ENV':'"production"'},
  build:{write:false,lib:{entry:resolve('packages/workbench/src/seed/index.ts'),name:'Seed',formats:['iife']}}});
const assets = [bundle].flat().flatMap(build=>build.output);
assert.equal(assets.length,1);
const code = assets[0].code;
const sha = data => createHash('sha256').update(data).digest('hex');
const log = row => console.log(JSON.stringify(row));
const browser = await chromium.launch();
try {
  const context = await browser.newContext({serviceWorkers:'block'});
  let outside = 0;
  await context.route('**/*',route=>{
    if (route.request().url()==='https://compatibility.invalid/' && route.request().isNavigationRequest())
      return route.fulfill({contentType:'text/html',body:'<!doctype html><main><article></article><aside></aside></main>'});
    outside++;
    return route.abort();
  });
  await context.routeWebSocket('**/*',socket=>{outside++;socket.close();});
  const page = await context.newPage();
  page.on('dialog',d=>d.type()==='confirm' && d.message().startsWith('确认验收用例') ? d.accept() : d.dismiss());
  await page.goto('https://compatibility.invalid/');
  await context.setOffline(true);
  await page.addScriptTag({content:code});
  const initial = await page.evaluate(async ()=>{
    const receipts = [];
    const host = await window.Seed.bootSeed({storage:localStorage,views:document.querySelector('article'),
      chat:document.querySelector('aside'),notice:()=>{},record:r=>receipts.push(r),
      limits:{requests:12,tools:24,outputPerRequest:4096,tokens:240000,timeoutMs:300000}});
    window.attempt = async ({model,baseUrl})=>{
      let revoked=false;
      const start=receipts.length;
      host.authorizeDesktop({model,baseUrl,protocol:'openai'},{
        revoke(){revoked=true;},
        async send(config,body,signal){
          signal.throwIfAborted();
          if (revoked || config.model!==model) throw Error();
          const raw = await window.complete(body);
          signal.throwIfAborted();
          return new Response(raw,{headers:{'content-type':'application/json'}});
        },
      });
      let rejected=false;
      try {
        rejected=await host.send('修改自举工具链 agent.suite。仅验证换源兼容性，读取 manifest.json 和 worker.js 后只将版本从 1.4.1 改为 1.4.2，不改变 worker。暂存后请求安装供我拒绝。')==='已拒绝安装，本轮已停止。';
      } catch { /* retain metered failure only */ }
      const event=host.lineage().at(-1);
      const restored=await host.restoreAgent();
      const r=receipts[start];
      return {model,revoked,rejected,restored:restored.ok,authorized:host.inspect().authorized,
        active:host.inspect().modules.find(m=>m.id==='agent.suite').digest,
        decision:event?.turnId===r?.turnId ? event?.decision : undefined,committed:!!event?.committed,
        candidate:event?.digest,requests:r?.requests,pending:r?.pendingUsage,tools:r?.tools,
        input:r?.inputTokens,output:r?.outputTokens};
    };
    return host.inspect().modules.map(({id,digest})=>({id,digest}));
  });
  assert.equal(initial.length,5);
  log({host:sha(code),initial,chromium:browser.version(),study:false});
  let current;
  await page.exposeBinding('complete',async ({frame},body)=>{
    assert.equal(frame,page.mainFrame());
    const {model,baseUrl,key,controller}=current;
    const request=JSON.parse(body);
    assert.ok(request.model===model && request.max_tokens<=4096 && !request.stream &&
      Buffer.byteLength(body)<=1024*1024 && ++current.count<=12);
    if (model==='deepseek-flash') request.thinking={type:'disabled'};
    log({model,started:current.count});
    const response=await fetch(baseUrl+'/chat/completions',{method:'POST',redirect:'error',
      headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify(request),
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(90000)])});
    log({model,http:response.status});
    assert.equal(response.status,200);
    const raw=await response.text();
    const data=JSON.parse(raw);
    log({model,index:current.count,sameModel:data.model===model,response:data.id && sha(data.id),
      input:data.usage?.prompt_tokens,output:data.usage?.completion_tokens});
    return raw;
  });
  for (const [model,baseUrl,key] of providers) {
    assert.ok(key && /^https:\/\/[a-z0-9.-]+\/v1$/.test(baseUrl));
    const controller=new AbortController();
    current={model,baseUrl,key,controller,count:0};
    const run=page.evaluate(input=>window.attempt(input),{model,baseUrl});
    const reject=page.getByRole('button',{name:'拒绝',exact:true});
    try {
      if (await Promise.race([run.then(()=>false),reject.waitFor({timeout:310000}).then(()=>true)]))
        await reject.click({timeout:5000});
      const row=await run;
      log({...row,outside});
      assert.ok(row.revoked && row.restored && !row.authorized && !row.committed && !outside &&
        row.active===initial.find(m=>m.id==='agent.suite').digest);
      if (!row.rejected || row.decision!=='rejected' || row.pending || row.requests!==current.count ||
          !['kernel_read_module_file','kernel_stage','kernel_install'].every(t=>row.tools.includes(t)))
        process.exitCode=1;
    } finally { controller.abort(); current=undefined; }
  }
} finally { await browser.close(); }
