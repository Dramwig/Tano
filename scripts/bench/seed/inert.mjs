// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { counterWorker } from './counter-fixture.mjs';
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
  const results = await page.evaluate(
    async (worker) => {
      const { evaluate } = await import('/packages/workbench/src/seed/evaluation.ts');
      const { parseSandboxPackage } = await import('/packages/kernel/src/index.ts');
      const manifest = {
        id: 'example.counter',
        origin: 'user',
        version: '1.0.1',
        abi: 1,
        domain: 'sandboxed',
        requires: [
          {
            name: 'workbench.views',
            optional: true,
            config: { views: [{ id: 'counter', label: '计数器' }] },
          },
          { name: 'workbench.autp', config: {}, optional: true },
          { name: 'app.data', optional: true },
        ],
      };
      const spec = {
        id: manifest.id,
        steps: [
          { node: 'add', action: 'press' },
          { node: 'count', label: '1' },
          { node: 'host', action: 'restart' },
          { node: 'count', label: '1' },
        ],
      };
      const ui = {
        html: '<p>暂无界面</p>',
        source: '// no interactive elements',
        css: 'p {color:black}',
      };
      const result = await evaluate(
        document,
        parseSandboxPackage({ manifest, worker, ui }, 'user'),
        spec,
      );
      const repeated = await evaluate(document, parseSandboxPackage({manifest, worker: worker.replace('kernel.ui.onMessage(increment);', 'let chain = Promise.resolve();kernel.ui.onMessage(()=>chain=chain.then(increment));'), ui: {
        html: '<button data-autp="add">增加</button><output data-autp="count"></output>',
        css: 'button{color:black}',
        source: "document.querySelector('button').onclick=()=>kernelView.postMessage({});kernelView.onState(value=>document.querySelector('output').textContent=String(value));",
      }}, 'user'), {id: manifest.id, steps: [
        ...Array.from({length: 7},()=>({node:'add',action:'press'})),
        {node:'count',label:'7'}, {node:'host',action:'restart'}, {node:'count',label:'7'},
      ]});
      return { result, repeated, persisted: localStorage.length };
    },
    counterWorker,
  );
  assert.deepEqual(outside, []);
  assert.equal(results.persisted, 0);
  assert.equal(results.result.semanticPassed, 4);
  assert.equal(results.result.viewPassed, 0);
  assert.equal(results.result.ok, false);
  console.log(JSON.stringify({ results, outside }));
  assert.equal(results.repeated.ok, true);
} finally {
  await browser.close();
  await server.close();
}
