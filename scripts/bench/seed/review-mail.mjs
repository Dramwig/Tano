// SPDX-License-Identifier: Apache-2.0
// Re-evaluate a captured new-module diff without granting access to any mailbox.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';

const dir = 'docs/architecture/workbench/evidence/seed/mail/';
const { approvalPreview } = JSON.parse(await readFile(dir + 'attempt-2.json', 'utf8'));
const { proposal } = JSON.parse(await readFile(dir + 'plan.json', 'utf8'));
const digest = approvalPreview.find(s => s.startsWith('SHA-256：')).slice(8);
const lines = (await readFile('artifacts/adr5-seed-review/next/mail-review.txt', 'utf8')).split(/\r?\n/);
const start = lines.indexOf('+[manifest]');
const split = lines.indexOf('+[worker]');
assert.ok(start > 0 && split > start && lines.slice(start).every(line => line.startsWith('+')));
const section = items => items.map(line => line.slice(1)).join('\n');
const pkg = { manifest: JSON.parse(section(lines.slice(start+1, split))), worker: section(lines.slice(split+1)) };
const raw = JSON.stringify(pkg);
assert.equal(createHash('sha256').update(raw).digest('hex'), digest);
assert.equal(pkg.manifest.id, proposal.plan.id);
const server = await createServer({configFile:false,server:{host:'127.0.0.1',port:0,hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true,include:['vue','pinia']}});
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ serviceWorkers:'block' });
  const base = server.resolvedUrls.local[0];
  let outside = 0;
  await page.route('**/*', route => {
    const url = route.request().url();
    if (!url.startsWith(base)) { outside++; return route.abort(); }
    if (url === base+'audit.html') return route.fulfill({contentType:'text/html',body:'<!doctype html>'});
    return route.continue();
  });
  await page.goto(base+'audit.html');
  // Only the in-memory replay below can call this binding. Never attach to a desktop profile.
  await page.exposeFunction('exercisePrivateControl', async name => {
    assert.ok(['列出邮件编号','打开已授权邮件正文'].includes(name));
    const button = page.getByRole('button',{name,exact:true});
    await button.evaluate(element => element.click());
    await page.waitForTimeout(150);
    await button.click();
  });
  const result = await page.evaluate(async ({pkg, digest, plan}) => {
    const { parseSandboxPackage } = await import('/packages/kernel/src/index.ts');
    const { openPrivate, privateControls } = await import('/packages/workbench/src/seed/transport/private.ts');
    const { evaluatePrivate } = await import('/packages/workbench/src/seed/transport/replay.ts');
    const { checkedSession } = await import('/packages/workbench/src/seed/transport/checked.ts');
    const { renderPrivate } = await import('/packages/workbench/src/seed/transport/view.ts');
    const output = document.createElement('section');
    document.body.append(output);
    const candidate = parseSandboxPackage(pkg,'user');
    const original = await evaluatePrivate(candidate,digest,plan);
    const expected = '第一行\r\n第二行\t' + crypto.randomUUID();
    const encode = text => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    const bodyBase64 = encode('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n'+encode(expected));
    const controller = new AbortController();
    const ops = [];
    let tree, state;
    const actions = [];
    const session = checkedSession({
      async request(input) {
        ops.push(input.op);
        if (input.op === 'search') return {uidValidity:9,uids:[35,37]};
        if (input.uid !== 37 || input.uidValidity !== 9) throw Error('out of scope');
        return {uid:37,uidValidity:9,flags:[],...(input.op==='peek' && {bodyBase64})};
      }, async revoke() {},
    },37,controller.signal,value => { state = value; });
    const app = await openPrivate(candidate,digest,session,37,controller.signal,privateControls(plan),value => {
      tree=value;
      renderPrivate(output,tree,controller.signal,node=>{
        actions.push({node,before:ops.slice()});
        app.press(node);
      },privateControls(plan));
    });
    async function waitFor(id,label) {
      for (let i=0;i<100;i++) {
        if (tree?.nodes.some(n=>n.id.endsWith(':'+id) && (label===undefined || n.label===label))) return true;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      return false;
    }
    let multiline = false;
    try {
      if (await waitFor('list')) await window.exercisePrivateControl('列出邮件编号');
      if (await waitFor('numbers','35、37')) await window.exercisePrivateControl('打开已授权邮件正文');
      multiline = await waitFor('body',expected);
    } finally { controller.abort(); }
    const visible = [...output.querySelectorAll('p')].some(p => p.checkVisibility() &&
      p.getBoundingClientRect().height > parseFloat(getComputedStyle(p).fontSize)*2 &&
      p.innerText.replaceAll('\r\n','\n') === expected.replaceAll('\r\n','\n'));
    let denied = false;
    try { app.press('list'); } catch { denied = true; }
    return {original, multiline, visible, ops, actions, state, denied, saved:localStorage.length};
  }, {pkg,digest,plan:proposal.plan});
  console.log(JSON.stringify({bytes:Buffer.byteLength(raw),outside,...result}));
  assert.equal(result.original.ok,true);
  assert.deepEqual(result.ops,['search','flags','flags','peek','flags','flags']);
  assert.deepEqual(result.actions,[{node:'list',before:[]},{node:'open',before:['search']}]);
  assert.equal(result.state,'verified');
  assert.equal(result.denied,true);
  assert.equal(result.saved,0);
  assert.equal(outside,0);
  assert.equal(result.multiline,true);
  assert.equal(result.visible,true);
} finally {
  await browser.close();
  await server.close();
}
