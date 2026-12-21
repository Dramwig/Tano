// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

const server = await createServer({
  configFile: false, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: ['vue','pinia'] },
});
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const outside = [];
  const url = server.resolvedUrls.local[0];
  await page.route('**/*', route => {
    const path = route.request().url();
    if (!path.startsWith(url)) { outside.push(path); return route.abort(); }
    if (path === url + 'private.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    return route.continue();
  });
  await page.goto(url + 'private.html');
  const missing = process.argv.includes('--missing');
  const retire = missing || process.argv.includes('--retire');
  if (retire) page.once('dialog', prompt => prompt.accept('42'));
  const result = await page.evaluate(async mode => {
    const { packageBytes, parseSandboxPackage } = await import('/packages/kernel/src/index.ts');
    const { evaluatePrivate } = await import('/packages/workbench/src/seed/transport/replay.ts');
    const { target, channel, display, verifyPrivate, privateProvider } = await import('/packages/workbench/src/seed/transport/private.ts');
    const { sha256HexBytes } = await import('/packages/workbench/src/kernel-host/factory/sandbox-loader.ts');
    const manifest = { id: 'example.reader', origin: 'user', domain: 'sandboxed', version: '1.0.0', abi: 1,
      requires: [{ name: channel, optional: true, config: target }, { name: display, optional: true }] };
    const pkg = { manifest, worker: `
      const net = kernel.capability('net.readonly');
      const ui = kernel.capability('workbench.private-view');
      let query;
      kernel.events.on('private.ready',()=>ui.render([{id:'list',kind:'button',actions:['press']}]));
      kernel.events.on('private.action',async ({node})=>{
        if(node==='list'){
          query=await net.request({op:'search'});
          await ui.render([{id:'items',kind:'text',label:query.uids.join(',')},{id:'open',kind:'button',actions:['press']}]);
        } else {
          const args={uid:query.selected,uidValidity:query.uidValidity};
          const before=await net.request({...args,op:'flags'});
          const peek=await net.request({...args,op:'peek'});
          let data='';
          while(data.length<peek.length) data+=await net.chunk(data.length);
          const text=atob(data).split('\\r\\n\\r\\n')[1];
          const after=await net.request({...args,op:'flags'});
          if(JSON.stringify(before.flags)===JSON.stringify(after.flags))await ui.render([{id:'body',kind:'text',label:text}]);
        }
      });` };
    if (mode === 'retire') {
      const { privateDialog } = await import('/packages/workbench/src/seed/transport/view.ts');
      const root = document.body.attachShadow({mode:'open'});
      const audit = window.audit = { reads:0, revokes:0, outcome:'pending' };
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = { async invoke(command, args) {
        switch (command) {
          case 'host_capabilities': return {commands:['readonly_configured']};
          case 'readonly_configured': return true;
          case 'readonly_authorize': return {};
          case 'readonly_revoke':
            audit.revokes++;
            return new Promise(resolve => { window.release = resolve; });
          case 'readonly_request': {
            if (args.input.op === 'search') return {uidValidity:1,uids:audit.reads ? [] : [41,42]};
            const reply = {uid:42,uidValidity:1,flags:[]};
            if (args.input.op === 'peek') {
              audit.reads++;
              return {...reply,bodyBase64:btoa('header\r\n\r\nSynthetic message')};
            }
            return audit.reads === 2 ? {...reply,flags:['\\Seen']} : reply;
          }
          default: throw Error(command);
        }
      }};
      const candidate = parseSandboxPackage({...pkg,worker:pkg.worker.replace(
        "label:text}]", "label:text},{id:'open',kind:'button',actions:['press']},{id:'list',kind:'button',actions:['press']}]")}, 'user');
      const hash = await sha256HexBytes(packageBytes(candidate));
      void privateDialog(root,candidate,hash,{list:'list',open:'open'},new AbortController().signal,()=>{})
        .then(()=>audit.outcome='closed',error=>audit.outcome=error.message);
      return;
    }
    const steps = [{node:'list',action:'press'}, {node:'items',label:'41,42'}, {node:'open',action:'press'}, {node:'body',label:'Read only'}];
    const run = async input => {
      const pkg = parseSandboxPackage(input, 'user');
      return evaluatePrivate(pkg, await sha256HexBytes(packageBytes(pkg)), {id:manifest.id,profile:'imap.inbox.v1',steps});
    };
    if (mode === 'review') {
      const { createKernel } = await import('/packages/kernel/src/index.ts');
      const { createLineage } = await import('/packages/workbench/src/seed/lineage.ts');
      const { openSeedRepository } = await import('/packages/workbench/src/seed/repository.ts');
      const { clientSandboxExecutor } = await import('/packages/workbench/src/kernel-host/kernel/sandbox-executor.ts');
      const limits = {requests:12,tokens:240000,timeoutMs:300000,outputPerRequest:8192,tools:24};
      const plan = {id:manifest.id,profile:'imap.inbox.v1',steps};
      const receipt = {agent:{version:'1',hash:'a'.repeat(64)},turnId:crypto.randomUUID(),
        model:'local-fixture',startedAt:Date.now(),requests:2,inputTokens:60,outputTokens:36,pendingUsage:false};
      const meterKey = 'tano.seed.v1.turn.' + receipt.turnId;
      localStorage.setItem(meterKey,JSON.stringify(receipt));
      const original = JSON.stringify(receipt);
      const results = [];
      // No real account, user approvals, model connection or native commands.
      for (const test of ['interrupt','absent','removed','resume']) {
        const repo = await openSeedRepository(localStorage,()=>{});
        let available = test!=='absent', presented=0, scope=0;
        window.confirm = text => { if(text.startsWith('确认新增能力')) scope++; return true; };
        const controller = new AbortController();
        const lineage = createLineage(document,localStorage,repo,async () => {
          presented++;
          if (test==='interrupt') controller.abort();
          if (test==='removed') available=false;
          return true;
        },async()=>available);
        const kernel = createKernel({...repo,approve:lineage.approve,stageCheck:lineage.stageCheck,
          sandboxExecutor:clientSandboxExecutor});
        await kernel.load({manifest:{id:'seed.shell',origin:'factory',domain:'trusted',abi:1,
          version:'1',provides:[channel,display]},activate(ctx){privateProvider(ctx);}});
        let ok=false, message='';
        try {
          let input=pkg;
          if (test==='interrupt') lineage.confirm('fixture',limits,plan,receipt.model,receipt,true);
          else {
            const preview = lineage.pendingReview();
            if (!preview) throw Error('missing pending');
            input=(await lineage.restoreReview(preview.proof,limits,receipt.agent.hash,true)).pkg;
          }
          const draft=await kernel.stage(input);
          if (!draft.ok) throw Error(draft.error);
          const result=await kernel.install(draft.draftId,controller.signal);
          ok=result.ok;
          message=result.error??'';
        } catch(error) { message=String(error); }
        lineage.close();
        const last=lineage.list().at(-1);
        results.push({test,ok,presented,scope,pending:!!lineage.pendingReview(),
          committed:repo.commits().size,installed:repo.moduleStore.history(manifest.id).length,
          unchanged:localStorage.getItem(meterKey)===original,decision:last?.decision,
          passed:last?.candidate?.[0]?.passed,review:!!last?.reviewOf,message});
        if(ok && test!=='resume') break;
      }
      return results;
    }
    if (mode === 'rollback') {
      const { createKernel } = await import('/packages/kernel/src/index.ts');
      const { createLineage } = await import('/packages/workbench/src/seed/lineage.ts');
      const { openSeedRepository } = await import('/packages/workbench/src/seed/repository.ts');
      const { clientSandboxExecutor } = await import('/packages/workbench/src/kernel-host/kernel/sandbox-executor.ts');
      const repo = await openSeedRepository(localStorage, () => {});
      let disposition = 'install', available = true, presentations = 0;
      const lineage = createLineage(document, localStorage, repo, async request => {
        if (request.operation === 'rollback') {
          presentations++;
          if (!request.bindings.some(item => item.includes('不恢复邮箱授权'))) throw Error('missing scope warning');
          if (disposition === 'tamper') {
            const key = [...repo.commits()][0];
            const event = JSON.parse(localStorage.getItem(key));
            localStorage.setItem(key,JSON.stringify({...event, time: event.time + 100}));
          }
          return disposition !== 'reject';
        }
        return true;
      }, async () => available);
      const kernel = createKernel({ ...repo, approve:lineage.approve, stageCheck:lineage.stageCheck,
        sandboxExecutor:clientSandboxExecutor });
      await kernel.load({manifest:{id:'seed.shell',origin:'factory',domain:'trusted',abi:1,
        version:'1',provides:[channel,display]},activate(ctx){ privateProvider(ctx); }});
      const plan = {id:manifest.id,profile:'imap.inbox.v1',steps};
      // Approval fixture only in an isolated browser with no native bridge or user data.
      window.confirm = () => true;
      const hashes = [];
      for (const version of ['1.0.0','1.0.1']) {
        lineage.confirm('test', {requests:12,tokens:240000,timeoutMs:300000,outputPerRequest:8192,tools:24},
          plan,'fixture',{agent:{version:'1',hash:'a'.repeat(64)},turnId:crypto.randomUUID()},true);
        const draft = await kernel.stage({ ...pkg,manifest:{...manifest,version} });
        if (!draft.ok) throw Error(draft.error);
        const result = await kernel.install(draft.draftId);
        if (!result.ok) throw Error(result.error);
        hashes.push(draft.hash);
        lineage.close();
      }
      const results = [];
      for (const test of ['absent','reject','tamper','accept']) {
        available = test !== 'absent';
        disposition = test;
        const key = [...repo.commits()][0];
        const original = localStorage.getItem(key);
        const result = await kernel.rollback(manifest.id);
        if (test === 'tamper') localStorage.setItem(key,original);
        results.push({test,ok:result.ok,version:hashes.indexOf(repo.moduleStore.history(manifest.id)[0].hash),presentations});
      }
      const last = lineage.list().at(-1);
      const reopened = await openSeedRepository(localStorage,()=>{});
      return { results, reopened: hashes.indexOf(reopened.moduleStore.history(manifest.id)[0].hash),
        decision:last.decision, committed:last.committed, reviewed:last.candidate[0]?.ok };
    }
    if (mode === 'visibility') {
      // A Worker can attach the expected text to a trusted action. The host
      // replaces that label, so the person cannot actually see the assertion.
      const cases = [];
      for (const key of ['items','body']) {
        const control = key === 'items' ? 'list' : 'open';
        const disguised = parseSandboxPackage({ ...pkg, worker: pkg.worker.replace(
          "id:'"+key+"',kind:'text'", "id:'"+control+"',kind:'button',actions:['press']") }, 'user');
        const altered = steps.map(s=>s.node===key ? {...s,node:control} : s);
        const result = await evaluatePrivate(disguised, await sha256HexBytes(packageBytes(disguised)),
          {id:manifest.id,profile:'imap.inbox.v1',steps:altered});
        cases.push({key,control,result});
      }
      return cases;
    }
    const positive = await run(pkg);
    const gap = await run({ ...pkg, worker: pkg.worker.replace(
      'while(data.length<peek.length) data+=await net.chunk(data.length);',
      'data=await net.chunk(0); if(data.length<peek.length)data+=await net.chunk(data.length+4);') });
    const truncated = await run({ ...pkg, worker: pkg.worker.replace('while(data.length<peek.length)', 'if(!data)') });
    const shortList = await run({ ...pkg, worker: pkg.worker.replace("query.uids.join", "query.uids.slice(0,2).join") });
    const byPosition = await run({ ...pkg, worker: pkg.worker.replace("uid:query.selected",
      "uid:query.uids[query.uidValidity===7?1:0]") });
    const fixedList = await run({ ...pkg, worker: pkg.worker.replace("query.uids.join(',')", "'41,42'") });
    const fixedSelection = await run({ ...pkg, worker: pkg.worker.replace('uid:query.selected', 'uid:42') });
    const fixedMailbox = await run({ ...pkg, worker: pkg.worker.replace('uidValidity:query.uidValidity', 'uidValidity:7') });
    const eager = await run({ ...pkg, worker: pkg.worker
      .replace("if(node==='list'){", "if(node==='open')return;if(node==='list'){")
      .replace("} else {", "} {")
      .replace("id:'body',kind:'text',label:text", "id:'items',kind:'text',label:query.uids.join(',')},{id:'open',kind:'button',actions:['press']},{id:'body',kind:'text',label:text") });
    const delayed = await run({ ...pkg, worker: pkg.worker
      .replace("if(node==='list'){", "if(node==='open')return;if(node==='list'){")
      .replace("} else {", "} {await new Promise(r=>setTimeout(r,500));") });
    const fixed = await run({ ...pkg, worker: pkg.worker.replace(/const text=atob[^;]+;/, "await net.chunk(0);const text='Read only';") });
    const forged = await run({ ...pkg, worker: `kernel.events.on('private.ready',()=>kernel.capability('workbench.private-view').render([{id:'body',kind:'text',label:'Read only'}]));` });
    // Catching the fourth protocol error must not turn it into a completed FLAGS check.
    const wrongOrder = await run({ ...pkg, worker: pkg.worker.replace(
      "const after=await net.request({...args,op:'flags'});",
      "const after=await net.request({op:'search'}).catch(()=>before);") });
    const cacheChecks = [];
    for (const scenario of ['missing', 'changed', 'read failure', 'flags failure']) {
      const signal = new AbortController().signal;
      let net, changed = false;
      privateProvider({signal, onDispose() {}, provide(name, provider) {
        if (name === channel) net = provider.forCaller({manifest,signal,phase:'active'});
      }}, { async request(input) {
        if (changed && scenario.endsWith('failure')) throw Error('fixture failure');
        if (input.op === 'search') return {uidValidity:changed ? 8 : 7,uids:changed && scenario==='missing' ? [] : [42]};
        return {uidValidity:7,uid:42,flags:[],bodyBase64:'YQ=='};
      }},42,()=>{});
      const peek = {op:'peek',uid:42,uidValidity:7};
      await net.request({op:'search'});
      await net.request(peek);
      if (net.chunk(0) !== 'YQ==') throw Error('missing positive control');
      changed = true;
      const refresh = net.request(scenario.endsWith('failure')
        ? {...peek,op:scenario === 'flags failure' ? 'flags' : 'peek'} : {op:'search'});
      let blocked = 0;
      try { net.chunk(0); } catch { blocked++; }
      await refresh.catch(()=>{});
      try { net.chunk(0); } catch { blocked++; }
      try { await net.request(peek); } catch { blocked++; }
      if (blocked !== 3) throw Error('stale literal or mailbox: '+scenario);
      cacheChecks.push(scenario);
    }
    const rejected = [];
    for (const name of ['app.data', 'workbench.views','workbench.autp','models.completion','kernel.modules']) {
      try { verifyPrivate({ ...manifest, requires: [...manifest.requires, { name, optional: true }] }); }
      catch { rejected.push(name); }
    }
    return { positive, delayed, gap, truncated, shortList, byPosition, fixedList, fixedSelection, fixedMailbox, eager, fixed, forged, wrongOrder, cacheChecks, rejected, saved: localStorage.length };
  }, retire ? 'retire' : process.argv.includes('--visibility') ? 'visibility' : process.argv.includes('--review') ? 'review' : process.argv.includes('--rollback') ? 'rollback' : 'normal');
  if (!retire) console.log(JSON.stringify(result));
  if (retire) {
    await page.getByText('列出邮件编号').click({timeout:5000});
    const open = page.getByText('打开已授权邮件正文');
    await open.click({timeout:5000});
    await page.getByText('Synthetic message').waitFor({timeout:5000});
    assert.equal(page.workers().length,1);
    const closed = page.workers()[0].waitForEvent('close',{timeout:5000});
    await (missing ? page.getByText('列出邮件编号') : open).click();
    await closed;
    assert.equal(await page.evaluate(()=>document.body.shadowRoot.childNodes.length),0);
    assert.deepEqual(await page.evaluate(()=>window.audit),{reads:missing ? 1 : 2,revokes:1,outcome:'pending'});
    await page.evaluate(()=>window.release());
    await page.waitForFunction(()=>window.audit.outcome==='核验失败，已停止读取',null,{timeout:5000});
    const audit = await page.evaluate(()=>window.audit);
    assert.equal(audit.revokes,1);
    console.log(JSON.stringify({...audit,workers:page.workers().length}));
  } else if (process.argv.includes('--visibility')) {
    assert.equal(result.length,2);
    for (const entry of result) {
      assert.equal(entry.result.ok,false,entry.key);
      assert.equal(entry.result.node,entry.control);
      assert.equal(entry.result.issue,'label mismatch');
    }
  } else if (process.argv.includes('--review')) {
    assert.deepEqual(result.map(r=>[r.test,r.ok,r.presented,r.scope,r.pending,r.committed,r.installed]),[
      ['interrupt',false,1,1,true,0,0],
      ['absent',false,0,0,true,0,0],
      ['removed',false,1,1,true,0,0],
      ['resume',true,1,1,false,1,1],
    ]);
    assert.ok(result.every(r=>r.unchanged && r.passed===8));
    assert.equal(result.at(-1).decision,'approved');
    assert.equal(result.at(-1).review,true);
  } else if (process.argv.includes('--rollback')) {
    assert.deepEqual(result, { results:[
      {test:'absent',ok:false,version:1,presentations:0},
      {test:'reject',ok:false,version:1,presentations:1},
      {test:'tamper',ok:false,version:1,presentations:2},
      {test:'accept',ok:true,version:0,presentations:3},
    ], reopened:0,decision:'rollback',committed:true,reviewed:true });
  } else {
    assert.equal(result.positive.ok, true);
    for (const key of ['fixedList','fixedSelection','fixedMailbox','eager','truncated','shortList','byPosition','gap','delayed']) assert.equal(result[key].ok,false,key);
    assert.equal(result.fixed.ok, false);
    assert.equal(result.fixed.phase, 'variable replay');
    assert.equal(Object.hasOwn(result.fixed,'progress'),false);
    assert.deepEqual(result.forged.progress,{completed:[],outOfOrder:false,readFromStart:false});
    assert.deepEqual(result.wrongOrder.progress.completed,['search','flags','peek']);
    assert.equal(result.wrongOrder.progress.readFromStart,true);
    assert.equal(result.fixed.issue, 'label mismatch');
    assert.equal(result.fixed.node, 'body');
    assert.equal(result.forged.ok, false);
    assert.equal(result.wrongOrder.ok, false);
    assert.equal(result.wrongOrder.passed, 4);
    assert.equal(result.wrongOrder.total, 8);
    assert.equal(result.wrongOrder.issue, 'request sequence');
    assert.equal(result.cacheChecks.length, 4);
    assert.equal(result.rejected.length, 5);
    assert.equal(result.saved, 0);
  }
  assert.deepEqual(outside, []);
} finally {
  await browser.close();
  await server.close();
}
