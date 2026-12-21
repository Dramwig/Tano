// SPDX-License-Identifier: Apache-2.0
import { createServer } from 'vite';
import { chromium, expect } from '@playwright/test';
const requests = [];
const server=await createServer({
  configFile:false, server:{host:'127.0.0.1',port:0,hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true,include:['vue','pinia']},
  plugins:[{
    name:'loopback-calendar',
    configureServer(server) {
      server.middlewares.use('/calendar-probe', async (req,res) => {
        const chunks = [];
        for await (const bytes of req) chunks.push(bytes);
        requests.push({path:req.url,method:req.method,body:Buffer.concat(chunks).toString(),match:req.headers['if-match']});
        res.setHeader('Content-Type','application/json');
        res.end(JSON.stringify({id:'event',etag:'v2',summary:'new title'}));
      });
    },
  }],
});
await server.listen();
const browser=await chromium.launch();
try {
  const page=await browser.newPage();
  page.on("pageerror",e=>console.error(e));
  await page.route("**/test.html",r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main id="views"></main>'}));
  await page.goto(server.resolvedUrls.local[0]+'test.html');
  const result=await page.evaluate(async()=>{
    const {createKernel}=await import('/packages/kernel/src/index.ts');
    const {createSandboxExecutor,createKernelRepository}=await import('/packages/kernel/src/dom/index.ts');
    const {mailRules}=await import('/packages/distro-docs/src/mail/rules/index.ts');
    const {readMailRules}=await import('/packages/distro-docs/src/mail/rules/consumer.ts');
    const kernel=createKernel({...createKernelRepository(localStorage),approve:async()=>true,stageCheck:()=>({errors:[],warnings:[]}),sandboxExecutor:createSandboxExecutor()});
    let read;
    await kernel.load({manifest:{id:'tano.mail',abi:1,origin:'factory',domain:'trusted',version:'1',requires:[{name:'mail.rule',optional:true}]},activate(ctx){ read=()=>readMailRules(ctx); }});
    const absent = await read();
    await kernel.load(mailRules);
    const original = await read();
    await kernel.unload(mailRules.manifest.id);
    const unloaded = await read();
    await kernel.load({...mailRules,worker:mailRules.worker.replace("lines: 40","lines: 7").replace("'unread', 'flagged'", "'flagged', 'unread'")});
    const changed = await read();
    await kernel.unload(mailRules.manifest.id);
    await kernel.load({...mailRules,worker:mailRules.worker.replace("prefix: 'Re'","prefix: 'https://evil.invalid/'")});
    const invalid = await read();
    await kernel.unload(mailRules.manifest.id);
    await kernel.load({...mailRules,worker:mailRules.worker.replace('return {', 'return new Promise(() => {}); return {')});
    const timeout = await read();
    await kernel.unload(mailRules.manifest.id);
    const {loadPlanProvider} = await import('/packages/distro-docs/src/plans/sync/adapters/index.ts');
    const {resolveReads} = await import('/packages/distro-docs/src/plans/sync/adapters/reads.ts');
    const {planRequirements,readPolicy} = await import('/packages/distro-docs/src/plans/sync/adapters/consumer.ts');
    const {catalogAdapter} = await import('/packages/distro-docs/src/assistant/distro/catalog-adapter/index.ts');
    const {catalogArgs, quotaArgs, bindCatalogAdapter} = await import('/packages/distro-docs/src/assistant/distro/catalog-adapter/consumer.ts');
    let policy, planContext;
    const owner = {};
    await kernel.load({
      manifest: {id:'tano.plans',abi:1,origin:'factory',domain:'trusted',version:'1',requires:planRequirements},
      activate(ctx){ planContext=ctx; policy=id=>readPolicy(ctx,id); }
    });
    await kernel.load({
      manifest: {id:'tano.models-extensions',abi:1,origin:'factory',domain:'trusted',version:'1',requires:[{name:'models.provider',optional:true}]},
      activate(ctx){ bindCatalogAdapter(owner,ctx); }
    });
    const profiles = {};
    for (const {name} of planRequirements) {
      const key = name.slice('plans.provider.'.length);
      const pkg = await loadPlanProvider(key);
      const id = key.replace('-', '_');
      await kernel.load(pkg);
      profiles[key] = await policy(id);
      const route = await resolveReads(key,planContext);
      const fields = { collection:'private/list', resource:'https://example.invalid/one', size:80, from:'start',until:'end' };
      const read = () => route('list',fields,key === 'caldav' ? 'REPORT' : 'GET');
      const target = read();
      if (key === 'ics' ? target !== '' : key === 'caldav' ? target !== fields.resource : !target.includes('private%2Flist')) {
        throw new Error('read target mismatch for ' + key);
      }
      if (key === 'caldav') profiles.feishu = await policy('feishu');
      if (key === 'ticktick') profiles.dida365 = await policy('dida365');
      await kernel.unload(pkg.manifest.id);
      await mustReject(Promise.resolve().then(read));
      if (Object.keys(await policy(id)).length) throw Error('retained read policy: ' + key);
    }
    const google = await loadPlanProvider('google');
    await kernel.load({...google,worker:google.worker.replace('users/me/calendarList','https://other.invalid/')});
    const redirected = await resolveReads('google',planContext);
    await mustReject(Promise.resolve().then(() => redirected('collections',{size:200})));
    await kernel.unload(google.manifest.id);
    const {bindMutations} = await import('/packages/distro-docs/src/plans/sync/adapters/mutations.ts');
    const transport = async (path,method,body,headers) => {
      const response = await fetch('/calendar-probe/'+path,{method,body,headers});
      return {status:response.status,body:await response.text(),url:response.url,etag:''};
    };
    const mutation = () => bindMutations(transport, 'google', planContext);
    const edit = {collection:'private/list', item:'event', body:{summary:'new title'},headers:{'If-Match':'v1'}};
    async function mustReject(promise) {
      try { await promise; } catch { return; }
      throw new Error('Unexpectedly allowed a calendar mutation');
    }
    await kernel.load(google);
    const update = mutation();
    await mustReject(update('update',{...edit,headers:{}}));
    await mustReject(update('update',{...edit,body:{attendees:['invalid']}}));
    if ((await update('update',edit)).status !== 200) throw Error('No local update receipt');
    await kernel.unload(google.manifest.id);
    await mustReject(update('update',edit));
    for (const worker of [
      google.worker.replace('summary description status start end', 'description'),
      google.worker.replace('sendUpdates=none','sendUpdates=all'),
      google.worker.replace("'PATCH'", "'DELETE'"),
      google.worker.replace("'match'", "'once'"),
    ]) {
      await kernel.load({...google,worker});
      await mustReject(mutation()('update',edit));
      await kernel.unload(google.manifest.id);
    }
    await kernel.load({...google, worker:google.worker.replace('pageSize: 200','pageSize: 20000')});
    const excessive = await policy('google');
    await kernel.unload(google.manifest.id);
    await kernel.load(catalogAdapter);
    const catalog = await catalogArgs(owner);
    const quota = await quotaArgs(owner);
    await kernel.unload(catalogAdapter.manifest.id);
    const retired = await catalogArgs(owner);
    await kernel.load({...catalogAdapter,worker:catalogAdapter.worker.replace("'model', 'id', 'name'", "'name'").replace("'keyLimit', 'credits'", "'credits'")});
    const replacement = { catalog:await catalogArgs(owner), quota:await quotaArgs(owner) };
    await kernel.unload(catalogAdapter.manifest.id);
    await kernel.load({...catalogAdapter,worker:catalogAdapter.worker.replace("'model'", "'secret'")});
    const denied = await catalogArgs(owner);
    await kernel.unload(catalogAdapter.manifest.id);
    return { absent, original, unloaded, changed, invalid, timeout, profiles, excessive, catalog, quota, replacement, retired, denied };
  });
  console.log(browser.version(), result);
  expect(requests).toEqual([{path:'/calendars/private%2Flist/events/event?sendUpdates=none',method:'PATCH',body:'{"summary":"new title"}',match:'v1'}]);
  expect(result.original.degraded).toBe(false);
  expect(result.changed.reply.lines).toBe(7);
  expect(result.changed.filters[1]).toBe('flagged');
  expect(result.profiles).toEqual({
    google: {pageSize:200,preferOverride:true}, 'google-tasks':{pageSize:80},
    microsoft:{pageSize:50}, outlook:{pageSize:100}, todoist:{pageSize:100},
    ticktick:{rejectPartial:true}, dida365:{rejectPartial:true}, ics:{rejectPartial:true},
    caldav:{requireExplicitWrite:true}, feishu:{requireExplicitWrite:true},
  });
  expect(result.excessive).toEqual({});
  expect(result.catalog).toEqual({catalogFormats:['model','id','name']});
  expect(result.quota.quotaFormats.openrouter).toEqual(['keyLimit','credits']);
  expect(result.replacement.catalog).toEqual({catalogFormats:['name']});
  expect(result.replacement.quota.quotaFormats.openrouter).toEqual(['credits']);
  expect(result.retired).toEqual({});
  expect(result.denied).toEqual({});
  for (const v of [result.absent, result.unloaded, result.invalid,result.timeout]) {
    expect(v.degraded).toBe(true);
    expect(v.reply.prefix).toBe('Re');
  }
}finally{await browser.close();await server.close();}
