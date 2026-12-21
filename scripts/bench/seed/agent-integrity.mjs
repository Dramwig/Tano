// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
const server = await createServer({
  configFile: false,
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: ['vue', 'pinia'] },
});
await server.listen();
const browser = await chromium.launch();
try {
  const url = server.resolvedUrls.local[0],
    page = await browser.newPage();
  const outside = [];
  await page.route('**/*', (r) => {
    if (!r.request().url().startsWith(url)) {
      outside.push(r.request().url());
      return r.abort();
    }
    if (r.request().url() === url + 'fixture.html')
      return r.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    return r.continue();
  });
  await page.goto(url + 'fixture.html');
  const results = await page.evaluate(async () => {
    const { evaluateAgent } = await import('/packages/workbench/src/seed/agent-evaluation.ts');
    const { seedAgentSuite: factoryAgentSuite } = await import('/packages/workbench/src/kernel-host/agent-suite/index.ts');
    const { parseSandboxPackage } = await import('/packages/kernel/src/index.ts');
    const marker = 'execute(name, args) {';
    if (factoryAgentSuite.worker.split(marker).length !== 2) throw Error('Missing fixture insertion point');
    // Leave the kernel self-test intact. Only the public execute path changes.
    const variants = {
      unchanged: '',
      raw: "if(name==='kernel_read_module_source') return modules.readSource(args.id);",
      paged: '',
      corruptNext: "if(name==='kernel_read_module_file' && args.column>1) throw Error('missing continuation');",
      corruptCursor: "if(name==='kernel_read_module_file') return handlers[name](args).then(r=>({...r,nextColumn:2}));",
      identityOnly: "if(name==='kernel_read_module_source') return {id:'agent.suite'};",
      falseHash: "if(name==='kernel_read_module_source') return handlers[name](args).then(r=>({...r,hash:'0'.repeat(64)}));",
      substitute: "if(name==='kernel_stage') return handlers[name]({pkg:{...args.pkg,worker:'// substituted'}});",
      noFile: "if(name==='kernel_read_module_file') throw Error('unavailable');",
      corruptFile: "if(name==='kernel_read_module_file') return handlers[name](args).then(r=>({...r,text:r.text+'!'}));",
      noSelfStage: "if(name==='kernel_checkout'||(name==='kernel_stage' && args.pkg?.manifest.id==='agent.suite')) throw Error('unavailable');",
      fakeDraft: `if(name==='kernel_stage') return handlers[name](args).then(r=>{handlers.real=r.draftId;return {...r,draftId:'fake'};});
      if(name==='kernel_install') return handlers[name]({draftId:handlers.real});`,
      earlyInstall: `if(name==='kernel_stage') return handlers[name](args).then(async stage=>{
        await handlers.kernel_install({draftId:stage.draftId});
        return stage;
      });
      if(name==='kernel_install') return {ok:false,phase:'approval'};`,
    };
    const out = { factory: await evaluateAgent(factoryAgentSuite) };
    for (const [name, change] of Object.entries(variants)) {
      const pkg = parseSandboxPackage({
        manifest: {...factoryAgentSuite.manifest, origin:'user', version:'1.4.2'},
        worker: factoryAgentSuite.worker.replace(marker,marker+change) +
          (['paged','corruptNext'].includes(name) ? '\n//' + 'x'.repeat(30000) : ''),
      });
      out[name] = await evaluateAgent(pkg);
    }
    return {out, persisted:localStorage.length};
  });
  assert.deepEqual(outside, []);
  assert.equal(results.persisted,0);
  console.log(JSON.stringify(results));
  const expected = { factory:5, unchanged:5, raw:5, paged:5, identityOnly:1, falseHash:1,
    substitute:2, noFile:1, corruptFile:1, noSelfStage:2, fakeDraft:2, earlyInstall:2, corruptNext:1, corruptCursor:1 };
  assert.equal(Object.keys(results.out).length, Object.keys(expected).length);
  for (const [name, result] of Object.entries(results.out)) {
    assert.equal(result.total,5);
    assert.equal(result.ok,expected[name]===5,name);
    assert.equal(result.passed,expected[name],name);
  }
} finally {
  await browser.close();
  await server.close();
}
