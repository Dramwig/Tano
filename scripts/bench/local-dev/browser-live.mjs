// SPDX-License-Identifier: Apache-2.0
// Explicit live B1 check. Only the stock seed, no installed candidates or user workspace.
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { build, preview } from 'vite';

const chat = process.argv[2] === '--three-public-requests';
assert.deepEqual(process.argv.slice(2), [chat ? '--three-public-requests' : '--two-public-requests']);
assert.ok(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG);
const outDir = await mkdtemp(join(tmpdir(), 'tano-browser-live-'));
const options = { root: 'examples/workbench-distros/seed', configFile: false, build: { outDir }, logLevel: 'error' };
const result = await build(options);
for (const chunk of result.output) {
  for (const id of Object.keys(chunk.modules ?? {})) {
    assert.doesNotMatch(id.replaceAll('\\', '/'), /packages\/(distro-docs|workspace|editor)\/|workbench-distros\/board\/|desktop-probe/);
  }
}
const server = await preview({ ...options, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch();
let stage = 'boot';
const network = [];
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const endpoint = 'https://api.deepseek.com/v1/chat/completions';
  cdp.on('Network.responseReceived', ({ response }) => {
    if (response.url === endpoint) network.push(response.status);
  });
  const calls = [];
  page.on('request', req => {
    if (req.url() === endpoint && req.method() === 'POST') calls.push(stage);
  });
  await page.goto(server.resolvedUrls.local[0]);
  await expect(page.locator('output')).toContainText('种子已就绪');
  const report = async () => JSON.parse(await page.locator('pre').textContent());
  const initial = await report();
  assert.equal(initial.authorized, false);
  assert.equal(initial.modules.length, 5);
  assert.equal(initial.receipts.length, 0);
  assert.equal(initial.lineage.length, 0);
  const image = initial.modules.find(m => m.id === 'agent.suite').digest;
  stage = 'authorize';
  await page.getByLabel('服务地址').fill('https://api.deepseek.com/v1');
  await page.getByLabel('模型', {exact:true}).fill('deepseek-flash');
  const entries = (await readFile(new URL('./.env.local', import.meta.url), 'utf8')).split(/\r?\n/)
    .filter(v => v.startsWith('TANO_DEEPSEEK_KEY='));
  assert.equal(entries.length, 1);
  const key = entries[0].slice('TANO_DEEPSEEK_KEY='.length);
  assert.ok(/^[!-~]{1,4096}$/.test(key));
  const password = page.locator('input[type=password]');
  await password.fill(key);
  await page.getByText('授权本次会话').click();
  assert.ok(!(await password.inputValue()));
  assert.equal((await report()).authorized, true);
  stage = 'inspect';
  await page.locator('#verify').click();
  await expect.poll(async () => (await report()).receipts.length, {timeout:130000}).toBe(1);
  const row = (await report()).receipts[0];
  console.log(JSON.stringify({stage,network,calls,row}));
  assert.ok(row.completed && !row.pendingUsage && row.requests===2 && row.agent.hash===image);
  assert.deepEqual(row.tools,['kernel_inspect']);
  await expect(page.locator('output')).toContainText('模型工具续轮通过');
  if (chat) {
    stage = 'chat';
    const goal = '生成一个独立计数器，点击加一按钮后显示 1，重启后仍显示 1。';
    let reviewed = false;
    page.on('dialog', async dialog => {
      reviewed = dialog.type() === 'confirm' && dialog.message().includes(goal) && dialog.message().includes(image);
      await dialog.dismiss();
    });
    let frame;
    for (const candidate of page.frames()) if (await candidate.locator('#draft').count()) frame = candidate;
    assert.ok(frame);
    await frame.locator('#draft').fill(goal);
    await frame.locator('#send').click();
    await expect.poll(async () => (await report()).receipts.length, {timeout:120000}).toBe(2);
    const plan = (await report()).receipts[1];
    console.log(JSON.stringify({stage, reviewed, calls, plan}));
    assert.ok(reviewed && !plan.completed && !plan.pendingUsage && plan.requests===1 && plan.tools.length===0);
  }
  stage = 'revoke';
  await page.locator('#revoke').click();
  await page.locator('#verify').click();
  await expect(page.locator('output')).toContainText('请先授权');
  assert.equal((await report()).authorized,false);
  assert.ok(!(await page.evaluate(() => JSON.stringify([localStorage,sessionStorage]))).includes(key));
  stage = 'offline';
  await context.setOffline(true);
  await page.locator('#recover').click();
  await expect(page.locator('output')).toContainText('种子已就绪');
  const after = await report();
  assert.ok(after.ready && !after.authorized && after.modules.find(m=>m.id==='agent.suite').digest===image);
  assert.deepEqual(calls,chat ? ['inspect','inspect','chat'] : ['inspect','inspect']);
  console.log(JSON.stringify({stage,restored:true,authorized:after.authorized,modules:after.modules.map(m=>m.id),calls}));
} catch {
  console.error(JSON.stringify({stage,network,failed:true}));
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.close();
}
