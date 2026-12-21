// SPDX-License-Identifier: Apache-2.0
// Offline receipt review. The desktop path never invokes model authorization.
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';
import { readFile, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';

const agentMode = process.argv.includes('--agent');
const mailMode = process.argv.includes('--mail');
assert.ok(!mailMode || !agentMode, 'Select one independent seed profile');
const plan = resolve('docs/architecture/workbench/evidence', mailMode ? 'seed/mail/flash-plan.json' : agentMode ? 'seed/agent/flash-v2-plan.json' : 'c3-board-v3.json');
const { proposal, receipts } = JSON.parse(await readFile(plan, 'utf8'));
const snapshot = process.argv.find(arg => arg.startsWith('--snapshot='));
if (snapshot) assert.match(snapshot, /^--snapshot=review-[A-Za-z0-9]{6}$/);
const root = resolve('artifacts/adr5-seed-review', snapshot?.slice('--snapshot='.length) ?? '');
const entry = (await readFile(join(root,'web','index.html'),'utf8')).match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
assert.ok(entry);
async function check(page, native) {
  await expect(page.locator('output')).toContainText('种子已就绪', { timeout: 15000 });
  const script = await page.locator('script[type="module"][src]').evaluateAll(tags => tags.map(tag => new URL(tag.src).pathname));
  assert.deepEqual(script, [entry], 'The review UI must be the one embedded by this build');
  const state = JSON.parse(await page.locator('pre').textContent());
  assert.deepEqual(state.modules.map(m => m.id).sort(), ['agent.chat','agent.suite','seed.session','seed.shell','tano.models']);
  assert.equal(state.modules.find(m => m.id === 'agent.suite').digest, proposal.agent.hash);
  assert.equal(state.authorized, false);
  assert.equal(state.privateTransport, native && mailMode);
  assert.equal(state.lineage.length, 0);
  assert.equal(await page.locator('#forget').isVisible(), false);
  if (native) {
    await expect(page.locator('input[type=password]')).toBeDisabled();
    await expect(page.locator('small').first()).toContainText('scripts/bench/local-dev/.env.local');
  }
  await page.getByText('复核已生成的验收规格').click();
  await page.locator('#plan').setInputFiles(plan);
  assert.equal(await page.locator('#plan').evaluate(el => el.files.length), 1);
}

const server = await preview({ root: 'examples/workbench-distros/seed', configFile: false,
  build: { outDir: join(root, 'web') }, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const requests = [];
  await page.route('**/*', route => {
    if (route.request().url().startsWith(server.resolvedUrls.local[0])) return route.continue();
    requests.push(route.request().method());
    return route.abort();
  });
  await page.goto(server.resolvedUrls.local[0]);
  await check(page, false);
  await page.getByLabel('服务地址').fill('https://fixture.invalid/v1');
  await page.getByLabel('模型', { exact: true }).fill(proposal.model);
  await page.getByLabel('密钥').fill('test-only');
  await page.getByText('授权本次会话').click();
  await page.evaluate(() => {
    const original = File.prototype.text;
    window.reads = 0;
    File.prototype.text = async function () {
      window.reads++;
      await new Promise(resolve => { window.releaseReview = resolve; });
      return original.call(this);
    };
  });
  const dialog = mailMode ? null : page.waitForEvent('dialog', { timeout: 7000 });
  const button = page.locator('#resume');
  await button.click();
  await expect(button).toBeDisabled();
  await expect(page.locator('output')).toContainText('请勿重复提交');
  await button.click({ force: true });
  assert.equal(await page.evaluate(() => window.reads), 1);
  const click = page.evaluate(() => window.releaseReview());
  if (mailMode) {
    await click;
    assert.equal(proposal.plan.profile,'imap.inbox.v1');
    assert.equal(proposal.plan.steps.length,5);
    await expect(page.locator('output')).toContainText('当前环境缺少只读传输能力');
  } else {
    const review = await dialog;
    const message = review.message();
    await review.dismiss();
    await click;
    assert.ok(message.includes(proposal.goal) && message.includes(proposal.agent.hash));
    assert.equal(proposal.plan.steps.length, agentMode ? 5 : 18);
    if (agentMode) assert.ok(message.includes('规划用时 ' + receipts[0].elapsedMs + ' 毫秒'));
    else assert.ok(message.includes('旧回执缺少规划用时'));
    for (const step of proposal.plan.steps) assert.ok(message.includes(JSON.stringify(step.node)));
    await expect(page.locator('output')).toContainText('已取消生成');
  }
  await expect(button).toBeEnabled();
  assert.deepEqual(requests, []);
  console.log(JSON.stringify({ browser:'Chromium', entry, ...(mailMode ? {transportAbsent:true} : {cancelled:true}), upstream:requests.length, steps:proposal.plan.steps.length }));
} finally { await browser.close(); await server.close(); }

if (process.platform === 'win32') {
  const tcp = createServer().listen(0, '127.0.0.1');
  await once(tcp, 'listening');
  const endpoint = 'http://127.0.0.1:' + tcp.address().port;
  await new Promise(done => tcp.close(done));
  const profile = await mkdtemp(join(tmpdir(), 'tano-seed-review-'));
  const app = spawn(join(root, 'tano-seed-review.exe'), [mailMode ? 'mail' : agentMode ? 'agent' : 'board'], { windowsHide: true, env: {
    ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile,
    ...(mailMode && { TANO_Q7_IMAP_ENABLE: '1' }),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + new URL(endpoint).port,
  } });
  try {
    await expect.poll(async () => {
      if (app.exitCode !== null) throw Error('desktop exited ' + app.exitCode);
      return fetch(endpoint + '/json/version').then(r => r.ok, () => false);
    }, { timeout: 15000 }).toBe(true);
    const desktop = await chromium.connectOverCDP(endpoint);
    try {
      const context = desktop.contexts()[0];
      const page = context.pages()[0] ?? await context.waitForEvent('page');
      await check(page, true);
      await page.locator('#resume').click();
      await expect(page.locator('output')).toContainText('请先授权模型连接');
      console.log('WebView2: original receipt selected, generation denied without a grant');
      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      await page.locator('#recover').click();
      await expect(page.locator('output')).toContainText('种子已就绪');
      const restored = JSON.parse(await page.locator('pre').textContent());
      const agent = restored.modules.find(m => m.id === 'agent.suite');
      assert.equal(agent.digest, proposal.agent.hash);
      assert.equal(agent.state, 'active');
      assert.equal(agent.origin, 'factory');
      assert.ok(restored.ready && !restored.authorized);
      assert.equal(restored.privateTransport,mailMode);
      await page.locator('#verify').click();
      await expect(page.locator('output')).toContainText('请先授权模型连接');
      assert.equal(await page.evaluate(() => navigator.onLine), false);
      assert.deepEqual(JSON.parse(await page.locator('pre').textContent()).receipts, []);
      console.log(JSON.stringify({webviewOffline:true,entry,agent:agent.digest,privateTransport:restored.privateTransport,authorized:false,receipts:0}));
    } finally { await desktop.close(); }
  } finally { if (app.exitCode === null) app.kill(); }
}
