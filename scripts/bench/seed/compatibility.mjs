// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

const server = await createServer({
  configFile: false, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true, include: ['vue','pinia'] },
});
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const base = server.resolvedUrls.local[0];
  const external = [];
  await page.route('**/*', route => {
    const url = route.request().url();
    if (!url.startsWith(base)) { external.push(url); return route.abort(); }
    if (url.endsWith('/root.html')) return route.fulfill({ contentType:'text/html',
      body:'<!doctype html><main><article id="panels"></article><aside id="conversation" style="position:relative;height:450px"></aside></main>' });
    return route.continue();
  });
  page.on('dialog', async d => {
    if (d.type() === 'confirm' && d.message().startsWith('确认验收用例')) await d.accept();
    else await d.dismiss();
  });
  await page.goto(base + 'root.html');
  await page.evaluate(async () => {
    const { bootSeed } = await import('/packages/workbench/src/seed/index.ts');
    const receipts = [];
    const host = await bootSeed({ storage: localStorage, views: document.querySelector('article'), chat: document.querySelector('aside'),
      record: r => receipts.push(r), notice: () => {},
      limits: { requests: 8, tools: 8, outputPerRequest: 512, tokens: 240000, timeoutMs: 60000 } });
    window.run = async ({protocol,approve}) => {
      let count = 0;
      let revoked = false;
      const model = 'test-' + protocol;
      host.authorizeDesktop({ protocol, model, baseUrl: 'https://fixture.invalid/v1' }, {
        revoke() { revoked = true; },
        async send(config, body) {
          if (config.protocol !== protocol || revoked) throw new Error('grant');
          const {messages, tools} = JSON.parse(body);
          const results = messages.flatMap(message => protocol === 'openai'
            ? message.role === 'tool' ? [JSON.parse(message.content)] : []
            : message.content.filter(block => block.type === 'tool_result').map(block => JSON.parse(block.content)));
          const id = 'agent.suite';
          const plan = { id, steps: ['contract','source','stage','deny','restore'].map(node => ({node,label:'pass'})) };
          let name, args;
          const path = 'manifest.json';
          const copyId = results[0]?.copyId;
          switch (count++) {
            case 0: break;
            case 1: name = 'kernel_checkout'; args = { id }; break;
            case 2: name = 'kernel_read_module_file'; args = { ref: copyId, path }; break;
            case 3: name = 'kernel_edit_module_file'; args = { copyId, path, baseHash: results[1].baseHash, oldText:'1.4.1', newText:'1.4.2' }; break;
            case 4: name = 'kernel_stage'; args = { copyId }; break;
            case 5: name = 'kernel_install'; args = { draftId: results[3].draftId }; break;
            case 6:
              if (!approve || !results[4]?.ok || results[4]?.pending !== 'turn-end' || tools !== undefined)
                throw new Error('expected one tool-free closing request after approval only');
              break;
            default: throw new Error('unexpected call');
          }
          const text = count === 1 ? JSON.stringify(plan) : 'done';
          const key = 'call' + count;
          const message = name ? { tool_calls: [{ id:key, type:'function', function:{ name, arguments:JSON.stringify(args) } }] } : { content:text };
          const json = protocol === 'openai' ? { model, choices:[{ message:{ role:'assistant', ...message }, finish_reason:name?'tool_calls':'stop' }],
            usage:{prompt_tokens:100,completion_tokens:20} } :
            { model, role:'assistant', content:[name ? { type:'tool_use', name, input:args, id:key } : { type:'text',text }],
              stop_reason:name?'tool_use':'end_turn', usage:{ input_tokens:100,output_tokens:20 } };
          return Response.json(json);
        },
      });
      const result = await host.send('test agent.suite');
      const beforeRestore = host.inspect().modules.find(m=>m.id==='agent.suite').version;
      const decision = host.lineage().at(-1);
      const restored = await host.restoreAgent();
      return { result, count, revoked, receipt:receipts.at(-1), active:host.inspect().modules.find(m=>m.id==='agent.suite').version,
        beforeRestore, restored:restored.ok, authorized:host.inspect().authorized, last:decision.decision, committed:!!decision.committed };
    };
  });
  // Disposable browser fixture with fixed local responses and factory source.
  // Refusal must stop immediately. Approval needs exactly one closing request.
  for (const approve of [false,true]) for (const protocol of ['openai','anthropic']) {
    const run = page.evaluate(options => window.run(options), {protocol,approve});
    const decision = page.getByRole('button',{name:approve?'批准':'拒绝',exact:true});
    await Promise.race([decision.waitFor({ timeout:20000 }), run]);
    await decision.click({ timeout:3000 });
    const result = await run;
    assert.equal(result.result,approve?'done':'已拒绝安装，本轮已停止。');
    assert.equal(result.count,approve?7:6);
    assert.equal(result.receipt.requests,result.count);
    assert.equal(result.receipt.inputTokens,result.count*100);
    assert.equal(result.receipt.outputTokens,result.count*20);
    assert.equal(result.receipt.pendingUsage,false);
    assert.equal(result.receipt.completed,approve);
    assert.equal(result.receipt.switchResult,approve?'switched':undefined);
    assert.equal(result.receipt.tools.at(-1),'kernel_install');
    assert.equal(result.beforeRestore,approve?'1.4.2':'1.4.1');
    assert.equal(result.active,'1.4.1');
    assert.equal(result.last,approve?'approved':'rejected');
    assert.equal(result.committed,approve);
    assert.equal(result.authorized,false);
    assert.ok(result.revoked && result.restored);
    console.log(JSON.stringify(result));
  }
  assert.deepEqual(external,[]);
} finally {
  await browser.close();
  await server.close();
}
