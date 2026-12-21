// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { counterWorker } from '../bench/seed/counter-fixture.mjs';
import { build, preview } from 'vite';
import { chromium, expect } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = 'examples/workbench-distros/seed';
const outDir = await mkdtemp(join(tmpdir(), 'tano-seed-'));
const options = { root, configFile: false, build: { outDir }, logLevel: 'error' };
const result = await build(options);
for (const chunk of result.output) {
  for (const id of Object.keys(chunk.modules ?? {})) {
    assert.doesNotMatch(id, /packages\/(distro-docs|workspace|editor)\/|workbench-distros\/board\//);
  }
}
const server = await preview({ ...options, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
const report = async () => JSON.parse(await page.locator('pre').textContent());
const data = () => page.evaluate(() => localStorage.getItem('tano.seed.v1.data.example.counter'));
const online = [];
const errors = [];
const cancelScope = process.argv.includes('--cancel-scope');
let scopeDismissed = false;
page.on('dialog', async dialog => {
  if (cancelScope && dialog.type() === 'confirm' && dialog.message().startsWith('确认新增能力范围')) {
    scopeDismissed = true;
    await dialog.dismiss();
    return;
  }
  if (dialog.type() === 'confirm' && /^(重新评测待审草稿|确认验收用例|确认新增能力范围|停用已安装模块)/.test(dialog.message())) await dialog.accept();
  else if (dialog.type() === 'prompt') throw new Error('unexpected feedback prompt');
  else { errors.push(dialog.message()); await dialog.dismiss(); }
});
page.on('pageerror', e => errors.push(e.message));
let version = 1;
let modelRollback = false;
let selfVersion;
const omitPending = process.argv.includes('--omit-install-status');
let parentVersion = '1.4.1';
let calls = 0;
let probe;
let lastReply;
let receivedFeedback = false;
const feedback = page.getByRole('textbox', { name: /审批反馈/ });
const candidate = () => ({
  manifest: { id: 'example.counter', origin: 'user', version: '1.0.' + version, abi: 1, domain: 'sandboxed',
    requires: [{ name: 'workbench.views', optional: true, config: { views: [{ id: 'counter', label: '计数器' }] } },
      { name: 'workbench.autp', config: {}, optional: true }, { name: 'app.data', optional: true }] },
  worker: counterWorker,
  ui: { html: '<button data-autp="add">增加 ' + version + '</button><output data-autp="count"></output>', css: 'button{color:black}',
    source: "document.querySelector('button').onclick=()=>kernelView.postMessage({});kernelView.onState(value=>document.querySelector('output').textContent=String(value));" },
});
let alterOnToolRequest;
async function upstream(route) {
  const { messages, tools } = route.request().postDataJSON();
  if (tools && alterOnToolRequest) {
    const change = alterOnToolRequest;
    alterOnToolRequest = undefined;
    await change();
  }
  const last = messages.at(-1);
  const previousCall = messages.at(-2)?.tool_calls?.at(-1);
  const finalAnswer = selfVersion && last.role === 'tool' && previousCall?.function.name === 'kernel_install';
  if (finalAnswer) {
    assert.equal(last.tool_call_id, previousCall.id);
    assert.equal(JSON.parse(last.content).pending, 'turn-end');
    assert.equal(tools, undefined);
    assert.match(messages[0].content, /待内核提交/);
    if (process.argv.includes('--last-answer')) assert.match(messages[0].content, /剩余 1 次模型请求/);
  } else if (!tools) {
    calls++;
    const plan = selfVersion ? { id: 'agent.suite',
      steps: ['contract','source','stage','deny','restore'].map(node => ({ node, label: 'pass' })) }
      : { id: 'example.counter', steps: [{ node: 'add', action: 'press' }, { node: 'count', label: '1' },
      { node: 'host', action: 'restart' }, { node: 'count', label: '1' }] };
    return route.fulfill({ json: { model: 'fixture', choices: [{ message: { role: 'assistant', content: JSON.stringify(plan) },
      finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } } });
  }
  if (JSON.stringify(messages).includes('首次验收符合目标')) receivedFeedback = true;
  const previous = messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
  let name, args;
  if (tools?.length === 1 && tools[0].function.name === 'kernel_inspect') {
    if (probe && previous.length) {
      calls++;
      const result = previous[0];
      const reply = probe === 'substring' ? '11.4.10' : probe === 'guess' ? '1.4.1'
        : probe === 'repeat' ? lastReply : result.reply;
      if (probe === 'valid') {
        assert.deepEqual(Object.keys(result), ['reply']);
        assert.match(reply, /^1\.4\.1 [a-f0-9-]{36}$/);
        lastReply = reply;
      }
      return route.fulfill({ json: { model:'fixture', choices:[{message:{role:'assistant',content:reply},finish_reason:'stop'}],
        usage:{prompt_tokens:100,completion_tokens:20} } });
    }
    name = 'kernel_inspect';
    args = probe === 'unscoped' ? {} : { id: 'agent.suite' };
  } else if (modelRollback) {
    if (!previous.length) {
      name = 'kernel_rollback';
      args = { id: 'example.counter' };
    }
  } else if (selfVersion) {
    if (!previous.length) {
      const instruction = messages.filter(m => m.role === 'user').at(-1).content;
      assert.match(instruction, /kernel_checkout.*copyId.*manifest\.json.*worker\.js/);
      assert.match(instruction, /kernel_edit_module_file.*baseHash.*oldText/);
      assert.match(instruction, /实现阶段上限为 11 次请求、239880 Token、24 次工具调用。单次输出最多 8192 Token/);
      assert.doesNotMatch(instruction, /真实交互和持久化|新模块可直接/);
    }
    const id = 'agent.suite';
    const copyId = previous[0]?.copyId;
    const path = 'manifest.json';
    const inject = selfVersion === '1.4.3' && process.argv.includes('--first-failure');
    const lastAnswer = process.argv.includes('--last-answer');
    // Both controlled worker mutations use two extra calls.
    const omit = selfVersion === '1.4.2' && omitPending;
    const editWorker = inject || omit;
    const padding = editWorker ? 3 : 5;
    const extraRead = lastAnswer && previous.length >= 2 && previous.length < 2 + padding;
    if (lastAnswer && previous.length >= 2 + padding) previous.splice(2, padding);
    if (extraRead) {
      name = 'kernel_read_module_file';
      args = { ref: copyId, path };
    } else if (editWorker && previous.length === 3) {
      name = 'kernel_read_module_file';
      args = { ref: copyId, path: 'worker.js' };
    } else if (omit && previous.length === 4) {
      name = 'kernel_edit_module_file';
      args = { copyId, path:'worker.js', baseHash:previous[3].baseHash,
        oldText: 'return handlers[name](args ?? {});',
        newText: "if (name === 'kernel_install') return Promise.resolve(handlers[name](args)).then(r => r.ok ? {ok:true} : r); return handlers[name](args ?? {});" };
    } else if (inject && previous.length === 4) {
      name = 'kernel_edit_module_file';
      args = { copyId, path: 'worker.js', baseHash: previous[3].baseHash, oldText: 'execute(name, args) {',
        newText: "execute(name, args) { if (name === 'kernel_checkout' || name === 'kernel_inspect') throw new Error('fixture first failure');" };
    } else {
      if (editWorker && previous.length >= 5) {
        assert.equal(previous[4].ok, true);
        previous.splice(3, 2);
      }
      switch (previous.length) {
        case 0: name = 'kernel_checkout'; args = { id }; break;
        case 1: name = 'kernel_read_module_file'; args = { ref: copyId, path }; break;
        case 2:
          name = 'kernel_edit_module_file';
          args = { copyId, path, oldText: parentVersion, newText: selfVersion, baseHash: previous[1].baseHash };
          break;
        case 3: assert.equal(previous[2].ok, true); name = 'kernel_stage'; args = { copyId }; break;
        case 4: assert.equal(previous[3].ok, true); name = 'kernel_install'; args = { draftId: previous[3].draftId }; break;
        default:
          assert.equal(finalAnswer, true);
          assert.equal(previous[4].ok, true, JSON.stringify(previous[4]));
          break;
      }
    }
  } else if (!previous.length) {
    name = 'kernel_read_module_source';
    args = { id: 'agent.suite' };
  } else if (previous.length === 1) {
    assert.match(JSON.stringify(previous[0]), /agent\.suite/);
    name = 'kernel_stage';
    args = { pkg: candidate() };
    if (version === 2 && process.argv.includes('--approval-boundary')) {
      args.pkg.manifest.version = '2\n来源：出厂\u202e1';
      args.pkg.manifest.requires[0].config.views[0].label = '计数\u2066器\u2028新版';
    }
  } else if (previous.length === 2) {
    assert.equal(previous[1].ok, true, JSON.stringify(previous[1]));
    name = 'kernel_install';
    args = { draftId: previous[1].draftId };
  } else {
    assert.equal(previous[2].ok, !cancelScope && version !== 2, JSON.stringify(previous[2]));
    if (version === 2) assert.equal(previous[2].phase, 'approval');
  }
  calls++;
  const message = name ? { content: null, tool_calls: [{ id: 'call' + calls, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] } : { content: '验证完成' };
  if (name === 'kernel_rollback' || (name === 'kernel_install' && !selfVersion && (cancelScope || version === 2))) {
    message.tool_calls.push({ id: 'after-denial', type: 'function',
      function: { name: 'kernel_inspect', arguments: '{}' } });
  }
  await route.fulfill({ json: { id:'opaque-provider-reply-'+calls, model: 'fixture', choices: [{ message: { role: 'assistant', ...message },
    finish_reason: name ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } } });
}
function checkStopped(row) {
  assert.equal(row.completed,false);
  assert.equal(row.pendingUsage,false);
  assert.equal(row.requests,4);
  assert.deepEqual(row.tools,['kernel_read_module_source','kernel_stage','kernel_install']);
}
async function chat() {
  await expect(page.locator('output')).toContainText('种子已就绪', { timeout: 12000 });
  for (const frame of page.frames()) if (await frame.locator('#draft').count()) return frame;
  throw new Error('No chat projection');
}
async function authorize(model = 'fixture') {
  await page.getByLabel('服务地址').fill('https://fixture.invalid/v1');
  await page.getByLabel('模型', { exact: true }).fill(model);
  await page.getByLabel('密钥').fill('test-only');
  await page.getByText('授权本次会话').click();
}
scenario: try {
  if (process.argv.includes('--cors-denied')) {
    // Real Chromium CORS enforcement, with no request interception or external upstream.
    const { createServer } = await import('node:http');
    const methods = [];
    const denied = createServer((req, res) => {
      methods.push(req.method);
      res.writeHead(403).end('not a model response');
    });
    await new Promise((ok, fail) => denied.once('error', fail).listen(0, '127.0.0.1', ok));
    try {
      await page.goto(server.resolvedUrls.local[0]);
      await chat();
      await page.getByLabel('服务地址').fill('http://127.0.0.1:' + denied.address().port + '/v1');
      await page.getByLabel('模型', { exact: true }).fill('fixture');
      await page.getByLabel('密钥').fill('unused-placeholder');
      await page.getByText('授权本次会话').click();
      await page.locator('#verify').click();
      await expect(page.locator('output')).toContainText('跨域');
      const receipt = (await report()).receipts.at(-1);
      assert.equal(receipt.completed, false);
      assert.equal(receipt.pendingUsage, true);
      assert.deepEqual(receipt.tools, []);
      await page.locator('#revoke').click();
      await page.locator('#verify').click();
      await expect(page.locator('output')).toContainText('请先授权');
      assert.deepEqual(methods,['OPTIONS']);
      assert.equal((await report()).authorized,false);
      assert.ok(!JSON.stringify(await report()).includes('unused-placeholder'));
      console.log(JSON.stringify({methods, pendingUsage:receipt.pendingUsage, revoked:true}));
    } finally { denied.close(); }
    break scenario;
  }
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(server.resolvedUrls.local[0])) return route.continue();
    if (url === 'https://fixture.invalid/v1/chat/completions') {
      try { return await upstream(route); }
      catch (error) { errors.push(error.message); return route.abort(); }
    }
    online.push(url);
    return route.abort();
  });
  if (process.argv.includes('--late-grant')) {
    // Synthetic native bridge only in the disposable Chromium context.
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.isTauri = true;
      window.cancellations = [];
      window.__TAURI_INTERNALS__ = {
        async invoke(command, args) {
          if (command === 'host_capabilities') return { commands: [] };
          if (command === 'models_authorize') return new Promise(resolve => { window.finishGrant = resolve; });
          if (command === 'models_cancel') { window.cancellations.push(args.token); return; }
          throw new Error('Unexpected command: ' + command);
        },
      };
    });
  }
  await page.goto(server.resolvedUrls.local[0]);
  const first = await chat();
  const initial = await report();
  assert.deepEqual(initial.modules.map(m => m.id).sort(), ['agent.chat','agent.suite','seed.session','seed.shell','tano.models']);
  assert.equal(initial.authorized, false);
  if (process.argv.includes('--review-agent-plan')) {
    // Load the public planning receipt offline and dismiss the trusted prompt.
    const { readFile } = await import('node:fs/promises');
    const { createHash } = await import('node:crypto');
    const file = 'docs/architecture/workbench/evidence/seed/agent/flash-v2-plan.json';
    const { proposal, receipts:[prior] } = JSON.parse(await readFile(file,'utf8'));
    assert.equal(initial.modules.find(m=>m.id==='agent.suite').digest,proposal.agent.hash);
    assert.equal(proposal.plan.id,'agent.suite');
    assert.equal(proposal.plan.steps.length,5);
    await authorize(proposal.model);
    page.removeAllListeners('dialog');
    let verified = false;
    page.on('dialog', async dialog => {
      const text = dialog.message();
      verified = dialog.type()==='confirm' && text.startsWith('确认验收用例') &&
        [proposal.goal,proposal.agent.hash,proposal.model,...proposal.plan.steps.map(s=>s.node),
          '输入 '+prior.inputTokens+' Token','输出 '+prior.outputTokens+' Token',
          '规划用时 '+prior.elapsedMs+' 毫秒'].every(s=>text.includes(s));
      await dialog.dismiss();
    });
    await page.getByText('复核已生成的验收规格', {exact:true}).click();
    await page.locator('#plan').setInputFiles(file);
    await page.locator('#resume').click();
    await expect(page.locator('output')).toContainText('已取消生成');
    const state = await report();
    const saved = state.receipts.at(-1);
    assert.ok(verified);
    assert.equal(saved.completed,false);
    assert.equal(saved.requests,1);
    assert.deepEqual(saved.requestUsage,prior.requestUsage);
    assert.equal(saved.planningUsage.turnId,prior.turnId);
    assert.equal(saved.planningUsage.elapsedMs,prior.elapsedMs);
    const digest = createHash('sha256').update(JSON.stringify(['seed-plan/1',prior.turnId,prior.startedAt,
      proposal.agent.hash,proposal.agent.version,proposal.model,proposal.goal,proposal.plan.id,null,
      proposal.plan.steps.map(s=>[s.node,null,null,s.label])])).digest('hex');
    assert.equal(saved.planningUsage.proposalDigest,digest);
    assert.deepEqual(state.modules,initial.modules);
    assert.deepEqual(state.lineage,[]);
    assert.deepEqual(online,[]);
    assert.deepEqual(errors,[]);
    assert.equal(calls,0);
    console.log(JSON.stringify({verified,approved:false,calls,proposalDigest:digest,planningMs:prior.elapsedMs,
      inputTokens:prior.inputTokens,outputTokens:prior.outputTokens,agent:proposal.agent}));
    break scenario;
  }
  assert.equal(calls, 0);
  await authorize();
  if (process.argv.includes('--late-grant')) {
    await page.waitForFunction(() => !!window.finishGrant);
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted:true }));
      window.finishGrant('late');
      window.finishGrant = undefined;
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted:true }));
    });
    await expect.poll(() => page.evaluate(() => window.cancellations)).toEqual(['late']);
    assert.equal((await report()).authorized, false);
    await authorize();
    await page.waitForFunction(() => !!window.finishGrant);
    await page.evaluate(() => window.finishGrant('current'));
    await expect.poll(async () => (await report()).authorized).toBe(true);
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted:true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted:true }));
    });
    await expect.poll(() => page.evaluate(() => window.cancellations)).toEqual(['late','current']);
    assert.equal((await report()).authorized, false);
    await page.getByText('复核已生成的验收规格').click();
    await page.locator('#plan').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from('{}')});
    await page.locator('#plan').evaluate(input => {
      input.files[0].text = () => new Promise(resolve => { window.finishFile = resolve; });
    });
    await page.locator('#resume').click();
    await page.waitForFunction(() => !!window.finishFile);
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      window.finishFile('{}');
    });
    await expect(page.locator('#resume')).toBeEnabled({timeout:2000});
    await expect(page.locator('output')).not.toContainText('无效目标');
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await expect(page.locator('#resume')).toBeEnabled({timeout:1000});
    assert.equal(calls,0);
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({lateCancelled:true,currentCancelled:true,authorized:false,resumeEnabled:true,calls}));
    break scenario;
  }
  if (process.argv.includes('--verify-inspection')) {
    const results = [];
    for (probe of ['substring','guess','valid','repeat','unscoped']) {
      const count = calls;
      await page.locator('#verify').click();
      await expect.poll(async () => (await report()).receipts.length).toBe(results.length+1);
      const row = (await report()).receipts.at(-1);
      const status = await page.locator('output').innerText();
      const passed = status.includes('模型工具续轮通过');
      results.push({probe,passed,completed:row.completed,calls:calls-count});
      assert.equal(passed,probe==='valid', JSON.stringify(results));
      assert.equal(row.completed,passed);
      assert.equal(calls-count,probe==='unscoped'?1:2);
      assert.equal(row.pendingUsage,false);
      assert.deepEqual(row.tools,['kernel_inspect']);
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify(results));
    break scenario;
  }
  await first.locator('#draft').fill('创建工具');
  await first.locator('#send').click();
  if (cancelScope) {
    await expect(first.locator('#log')).toContainText('未确认新增能力，本轮已停止');
    assert.equal(calls,4);
    assert.equal(scopeDismissed, true);
    checkStopped((await report()).receipts.at(-1));
    await page.reload();
    await chat();
    const snapshot = await report();
    const pending = snapshot.lineage.at(-1);
    assert.equal(pending.decision, 'awaiting-approval');
    assert.equal(pending.committed, false);
    assert.equal(pending.reason, undefined);
    assert.equal(snapshot.authorized, false);
    assert.equal(snapshot.modules.some(m => m.id === 'example.counter'), false);
    await expect(page.getByRole('button', {name:/重新评测待审草稿/})).toBeVisible();
    assert.equal(await data(), null);
    assert.deepEqual(online, []);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({scopeDismissed, pending: pending.decision, committed: pending.committed, calls}));
    break scenario;
  }
  await page.getByRole('button', { name: '批准', exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await data(), null);
  assert.equal(await page.locator('[data-owner]').count(), 0);
  await expect(feedback).toBeVisible({timeout:2000});
  await feedback.fill('首次验收符合目标');
  await page.getByRole('button', { name: '批准', exact: true }).click();
  await expect(first.locator('#log')).toContainText('验证完成');
  assert.equal(calls, 5);
  const counter = async () => {
    for (const frame of page.frames()) {
      const button = frame.getByRole('button', { name: '增加 1' });
      if (await button.count()) return button;
    }
    throw new Error('No active counter');
  };
  await (await counter()).click();
  await expect.poll(data).toBe('1');
  await page.reload();
  const second = await chat();
  assert.equal((await report()).authorized, false);
  await (await counter()).click();
  await expect.poll(data).toBe('2');
  if (process.argv.includes('--data-conflict')) {
    // The first read is the Worker's base. The second is the host's read
    // inside the Web Lock. Inject a nonparticipating write during its digest.
    const button = await counter();
    const frame = await (await button.elementHandle()).ownerFrame();
    await expect(frame.locator('output')).toHaveText('2');
    await page.evaluate(() => {
      const key = 'tano.seed.v1.data.example.counter';
      const read = Storage.prototype.getItem;
      let reads = 0;
      Storage.prototype.getItem = function (name) {
        const result = read.call(this, name);
        if (this === localStorage && name === key && ++reads === 2) {
          Storage.prototype.getItem = read;
          queueMicrotask(() => localStorage.setItem(key, '41'));
        }
        return result;
      };
    });
    await button.click();
    await expect(frame.locator('output')).toHaveText('conflict/41');
    assert.equal(await data(),'41');
    await button.click();
    await expect(frame.locator('output')).toHaveText('42');
    await page.reload();
    await chat();
    assert.equal(await data(),'42');
    assert.equal(calls,5);
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({conflict:true,external:41,afterExplicitRetry:42,afterReload:42,calls}));
    break scenario;
  }
  version++;
  await authorize();
  await second.locator('#draft').fill('尝试更新');
  await second.locator('#send').click();
  const deny = page.getByRole('button', { name: '拒绝', exact: true });
  await deny.waitFor({ timeout: 12000 });
  assert.equal(receivedFeedback, true);
  assert.equal(await feedback.inputValue(), '');
  const pendingKey = await page.evaluate(() => Object.keys(localStorage).find(key =>
    key.startsWith('tano.seed.v1.lineage.') && JSON.parse(localStorage.getItem(key)).decision === 'awaiting-approval'));
  assert.ok(pendingKey);
  const snapshot = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), pendingKey);
  assert.equal(snapshot.candidate[0].ok, true);
  assert.equal(snapshot.baseline[0].ok, true);
  assert.equal(snapshot.firstCallFallback, undefined);
  assert.equal(await page.evaluate(key =>
    JSON.parse(localStorage.getItem('tano.seed.v1.modules')).$commits.includes(key), pendingKey), false);
  if (process.argv.includes('--regression-conflict')) {
    const original = await page.evaluate(() => {
      const modules = localStorage.getItem('tano.seed.v1.modules');
      const [key] = JSON.parse(modules).$commits;
      const evidence = JSON.parse(localStorage.getItem(key));
      evidence.plan.steps.pop();
      const edited = JSON.stringify(evidence);
      localStorage.setItem(key, edited);
      return { modules, key, edited };
    });
    await page.getByRole('dialog', { name: '批准运行沙箱模块' }).getByRole('button', { name: '批准', exact: true }).click();
    await expect(second.locator('#log')).toContainText(/回归依据已改变，本轮已停止|请求未完成/);
    assert.equal(await page.evaluate(() => localStorage.getItem('tano.seed.v1.modules')) === original.modules, true, 'changed regression evidence must prevent publication');
    await expect(second.locator('#log')).toContainText('回归依据已改变，本轮已停止');
    const state = await report();
    checkStopped(state.receipts.at(-1));
    assert.equal(calls,9);
    assert.equal(state.modules.find(m => m.id === 'example.counter').digest,snapshot.parent);
    assert.equal(await data(),'2');
    assert.deepEqual(await page.evaluate(key => [localStorage.getItem('tano.seed.v1.modules'),localStorage.getItem(key)],original.key),
      [original.modules, original.edited]);
    assert.equal(state.lineage.at(-1).committed,false);
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    // At boot the pinned approval no longer matches. Quarantine the
    // installed parent, preserving the original archive and external edit.
    // A draft bound to the missing parent must not even offer re-review.
    for (let restart=0;restart<2;restart++) {
      await page.reload();
      await chat();
      const reopened=await report();
      if (!restart) assert.match(reopened.notices.join(' '), /已隔离损坏版本.*example.counter/);
      assert.ok(!reopened.modules.some(m=>m.id==='example.counter'));
      await expect(page.getByRole('button', {name:/重新评测待审草稿/})).toHaveCount(0);
      await expect(deny).toHaveCount(0);
      assert.equal(calls,9);
      assert.equal(await data(),'2');
      assert.ok(await page.evaluate(({key,edited,modules})=>{
        const name='tano.seed.v1.modules';
        const current=JSON.parse(localStorage.getItem(name));
        const backups=Object.keys(localStorage).filter(k=>k.startsWith(name+'.damaged.'));
        return backups.length===1 && localStorage.getItem(backups[0])===modules &&
          localStorage.getItem(key)===edited && !current.$profile['example.counter'] &&
          !current['example.counter']?.length;
      },original));
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({regressionConflict:true, calls, parentQuarantined:true, dataPreserved:true, externalEditPreserved:true, restartsDenied:2}));
    break scenario;
  }
  if (process.argv.includes('--approval-boundary')) {
    const dialog = page.getByRole('dialog', { name:'批准运行沙箱模块' });
    const identity = dialog.locator('p').first();
    await expect(identity.locator('bdi').last()).toHaveText('来源：用户');
    assert.equal(await identity.textContent(),'example.counter · 版本声明见下方 · 来源：用户');
    await expect(dialog.locator('blockquote')).toContainText('2\\n来源：出厂\\u202e1');
    await expect(dialog.getByRole('list')).toContainText('计数\\u2066器\\u2028新版');
    const content = await dialog.textContent();
    assert.ok(content.includes(snapshot.digest));
    assert.ok(content.includes(snapshot.parent));
    assert.doesNotMatch(content,/[\u2028\u202e\u2066]/u);
    const records = () => page.evaluate(() => localStorage.getItem('tano.seed.v1.modules'));
    const original = await records();
    const activeButton = await counter();
    const old = await (await activeButton.elementHandle()).ownerFrame();
    assert.deepEqual(await old.evaluate(() => {
      const denied = read => { try { read(); return false; } catch (e) { return e.name === 'SecurityError'; } };
      return [denied(() => parent.document), denied(() => window.localStorage), document.querySelector('dialog') === null];
    }),[true,true,true]);
    await dialog.getByRole('button', {name:'批准',exact:true}).evaluate(button => button.click());
    await expect(dialog).toBeVisible();
    assert.equal(await dialog.textContent(),content);
    assert.equal(await records(),original);
    await deny.click();
    await expect(second.locator('#log')).toContainText('已拒绝安装，本轮已停止');
    const rejected = (await report()).lineage.at(-1);
    assert.equal(rejected.decision,'rejected');
    assert.equal(rejected.committed,false);
    assert.equal(rejected.digest,snapshot.digest);
    assert.equal(await records(),original);
    assert.equal(await data(),'2');
    await page.reload();
    await chat();
    assert.equal((await report()).modules.find(m => m.id === 'example.counter').digest,snapshot.parent);
    await (await counter()).click();
    await expect.poll(data).toBe('3');
    assert.equal(calls,9);
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({isolated:true,origin:'user',parent:snapshot.parent,refused:snapshot.digest,
      originalHistoryUnchanged:true,afterReopen:3,calls}));
    break scenario;
  }
  if (process.argv.includes('--dismiss-install')) {
    await feedback.fill('未提交的意见');
    await page.keyboard.press('Escape');
    await expect(second.locator('#log')).toContainText('审批未提交，本轮已停止');
    const state = await report();
    checkStopped(state.receipts.at(-1));
    assert.equal(calls,9);
    assert.equal(state.lineage.at(-1).decision,'awaiting-approval');
    assert.equal(state.lineage.at(-1).committed,false);
    assert.equal(state.lineage.at(-1).reason,undefined);
    assert.equal(state.modules.find(m => m.id === 'example.counter').digest,snapshot.parent);
    assert.equal(await data(),'2');
    await expect(page.getByRole('button', {name:/重新评测待审草稿/})).toBeVisible();
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({dismissed:true,calls,receipt:state.receipts.at(-1)}));
    break scenario;
  }
  if (process.argv.includes('--interrupt-approval')) {
    await page.reload();
    await chat();
    const restored = await report();
    const pending = restored.lineage.at(-1);
    assert.equal(pending.decision, 'awaiting-approval');
    assert.equal(pending.committed, false);
    assert.equal(pending.digest, snapshot.digest);
    assert.deepEqual(pending.candidate, snapshot.candidate);
    assert.deepEqual(pending.baseline, snapshot.baseline);
    assert.equal(restored.authorized, false);
    assert.equal(restored.modules.find(m => m.id === 'example.counter')?.digest, pending.parent);
    assert.equal(await data(), '2');
    assert.equal(calls, 9);
    assert.deepEqual(errors, []);
    assert.deepEqual(online, []);
    const retry = page.getByRole('button', {name:/重新评测待审草稿/});
    await expect(retry).toBeVisible();
    const cacheKey = 'tano.seed.v1.pending-review';
    const backup = await page.evaluate(key => localStorage.getItem(key),cacheKey);
    let {proof} = JSON.parse(backup);
    assert.ok(!JSON.stringify(restored).includes(JSON.parse(backup).pkg.worker));
    await page.evaluate(key => {
      const cache = JSON.parse(localStorage.getItem(key));
      cache.pkg.worker += '/* tampered */';
      localStorage.setItem(key,JSON.stringify(cache));
    },cacheKey);
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(page.locator('output')).toContainText('无法复审');
    await expect(deny).toHaveCount(0);
    await page.evaluate(([key,raw])=>localStorage.setItem(key,raw),[cacheKey,backup]);
    const meterKey = 'tano.seed.v1.turn.' + pending.turnId;
    const meter = await page.evaluate(key => localStorage.getItem(key),meterKey);
    await page.evaluate(key => localStorage.removeItem(key),meterKey);
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(page.locator('output')).toContainText('无法复审');
    await expect(deny).toHaveCount(0);
    await page.evaluate(([key,raw])=>{
      const changed = JSON.parse(raw);
      changed.inputTokens++;
      localStorage.setItem(key,JSON.stringify(changed));
    },[meterKey,meter]);
    await retry.click();
    await expect(retry).toBeEnabled();
    await expect(page.locator('output')).toContainText('无法复审');
    await expect(deny).toHaveCount(0);
    // Keep all aggregate counters unchanged. Approval still binds the
    // individual calls and the opaque provider identity of each response.
    for (const mutation of ['redistribute','replace-id','outputLimitAtRequest','forbiddenToolAtRequest','switchResult','recovery']) {
      await page.evaluate(([key,raw,mode])=>{
        const changed = JSON.parse(raw);
        if (mode === 'redistribute') {
          changed.requestUsage[1].inputTokens--;
          changed.requestUsage[2].inputTokens++;
        } else if (mode === 'replace-id') changed.requestUsage[1].responseDigest = 'e'.repeat(64);
        else if (mode === 'switchResult') changed.switchResult = 'switched';
        else if (mode === 'recovery') changed.recovery = 'factory';
        else changed[mode] = changed.requests;
        localStorage.setItem(key,JSON.stringify(changed));
      },[meterKey,meter,mutation]);
      await retry.click();
      await expect(retry).toBeEnabled();
      await expect(page.locator('output')).toContainText('无法复审');
      await expect(deny).toHaveCount(0);
      assert.equal(calls,9);
    }
    await page.evaluate(([key,raw])=>localStorage.setItem(key,raw),[meterKey,meter]);
    await retry.click();
    await expect(deny).toBeVisible({timeout:20000});
    if (process.argv.includes('--invalidate-review')) {
      await page.evaluate(key => localStorage.removeItem(key),meterKey);
      await page.getByRole('button',{name:'批准',exact:true}).click();
      await expect(page.locator('output')).toContainText('复审依据已改变');
      await page.reload();
      await chat();
      const denied = await report();
      assert.equal(denied.lineage.at(-1).decision,'awaiting-approval');
      assert.equal(denied.lineage.at(-1).committed,false);
      assert.equal(denied.authorized,false);
      assert.equal(denied.modules.find(m=>m.id==='example.counter').digest,pending.parent);
      assert.equal(await data(),'2');
      assert.equal(calls,9);
      assert.deepEqual(errors,[]);
      assert.deepEqual(online,[]);
      console.log(JSON.stringify({invalidatedDuringApproval:true, committed:false, calls, preserved:true}));
      break scenario;
    }
    if (process.argv.includes('--dismiss-review')) {
      await feedback.fill('未提交的意见');
      await deny.evaluate(button => button.click());
      await expect(deny).toBeVisible();
      await feedback.press('Escape');
      await expect(deny).toHaveCount(0);
      await expect(retry).toBeEnabled();
      assert.equal(await page.evaluate(() => JSON.stringify(localStorage).includes('未提交的意见')), false);
      await page.reload();
      await chat();
      const state = await report();
      assert.equal(state.lineage.at(-1).decision, 'awaiting-approval');
      assert.equal(state.lineage.at(-1).committed, false);
      assert.equal(state.lineage.at(-1).reviewOf, proof);
      const refreshed = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), cacheKey);
      assert.notEqual(refreshed.proof, proof);
      assert.equal(state.lineage.at(-1).digest, pending.digest);
      proof = refreshed.proof;
      assert.equal(state.authorized, false);
      assert.equal(await data(), '2');
      assert.equal(calls, 9);
      await retry.click();
      await expect(deny).toBeVisible({timeout:20000});
      assert.equal(await feedback.inputValue(), '');
    }
    const acceptReview = process.argv.includes('--accept-review');
    await feedback.fill('sk-' + 'x'.repeat(32));
    if (acceptReview) await page.getByRole('button',{name:'批准',exact:true}).click();
    else await deny.click();
    await expect(retry).toHaveCount(0);
    await page.reload();
    await chat();
    const reviewed = await report();
    const last = reviewed.lineage.at(-1);
    assert.equal(last.reviewOf,proof);
    assert.equal(last.reason,undefined);
    assert.equal(JSON.stringify(reviewed).includes('sk-' + 'x'.repeat(32)),false);
    assert.equal(last.digest,pending.digest);
    assert.equal(last.turnId,pending.turnId);
    assert.equal(last.decision,acceptReview?'approved':'rejected');
    assert.equal(last.committed,acceptReview);
    assert.equal(last.candidate.every(row=>row.ok),true);
    assert.equal(last.baseline.every(row=>row.ok),true);
    assert.equal(reviewed.authorized,false);
    assert.equal(reviewed.modules.find(m=>m.id==='example.counter').digest,acceptReview ? pending.digest : pending.parent);
    assert.equal(await data(),'2');
    assert.equal(calls,9);
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({ interrupted: true, pending, calls, preserved: true, tamperRejected:true, meterEditRejected:true, individualEditRejected:true, reviewed:last }));
    break scenario;
  }
  await page.getByRole('button', { name: '批准', exact: true }).evaluate(button => button.click());
  await expect(deny).toBeVisible();
  if (process.argv.includes('--changed-at-denial')) {
    // Simulate a concurrent edit to the pending evidence in this isolated origin.
    await page.evaluate(key => localStorage.setItem(key,localStorage.getItem(key)+' '),pendingKey);
    await deny.click();
    await expect(second.locator('#log')).toContainText('已拒绝安装，本轮已停止，未能保存完整审批记录');
    const state = await report();
    checkStopped(state.receipts.at(-1));
    assert.equal(calls,9);
    assert.equal(state.modules.find(m => m.id === 'example.counter').digest,snapshot.parent);
    assert.equal(await data(),'2');
    assert.equal(await page.evaluate(key=>localStorage.getItem(key),pendingKey),JSON.stringify(snapshot)+' ');
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({conflict:true,calls,receipt:state.receipts.at(-1)}));
    break scenario;
  }
  await feedback.fill('保留原版');
  await deny.click();
  await expect(second.locator('#log')).toContainText('已拒绝安装，本轮已停止');
  checkStopped((await report()).receipts.at(-1));
  await (await counter()).click();
  await expect.poll(data).toBe('3');
  await page.locator('#revoke').click();
  await second.locator('#draft').fill('无授权');
  await second.locator('#send').click();
  await expect(second.locator('#log')).toContainText('请求未完成');
  assert.equal(calls, 9);
  const lineage = (await report()).lineage;
  assert.deepEqual(lineage.map(e => e.decision), ['approved', 'rejected']);
  assert.deepEqual(lineage.map(e => e.committed), [true, false]);
  assert.equal(lineage[1].parent, lineage[0].digest);
  assert.equal(lineage[1].baseline[0].ok, true);
  assert.equal(lineage[1].candidate[0].ok, true);
  assert.equal(lineage[0].reason, '首次验收符合目标');
  assert.equal(lineage[1].reason, '保留原版');
  assert.equal(lineage[1].digest, snapshot.digest);
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).decision, pendingKey), 'rejected');
  version++;
  await authorize();
  await second.locator('#draft').fill('再次更新');
  await second.locator('#send').click();
  await page.getByRole('button', { name: '批准', exact: true }).click({ timeout: 10000 });
  await expect(second.locator('#log')).toContainText('再次更新');
  await expect.poll(async () => (await report()).modules.find(m => m.id === 'example.counter')?.version).toBe('1.0.3');
  assert.equal(await data(), '3');
  async function rollback(expected) {
    await page.getByRole('button', { name: '回滚 example.counter' }).click();
    await feedback.fill('恢复至 ' + expected);
    await page.getByRole('button', { name: '批准', exact: true }).click();
    await expect.poll(async () => (await report()).modules.find(m => m.id === 'example.counter')?.version).toBe(expected);
    assert.equal(await data(), '3');
  }
  if (process.argv.includes('--model-rollback')) {
    await expect.poll(() => calls).toBe(14);
    modelRollback = true;
    await second.locator('#draft').fill('回滚到上一版本');
    await second.locator('#send').click();
    await deny.click({timeout:12000});
    await expect(second.locator('#log')).toContainText('已拒绝回滚，本轮已停止');
    const state = await report();
    const row = state.receipts.at(-1);
    assert.equal(calls,16);
    assert.equal(row.completed,false);
    assert.equal(row.pendingUsage,false);
    assert.equal(row.requests,2);
    assert.deepEqual(row.tools,['kernel_rollback']);
    assert.equal(state.lineage.at(-1).decision,'rejected');
    assert.equal(state.lineage.at(-1).committed,false);
    assert.equal(state.modules.find(m => m.id === 'example.counter').version,'1.0.3');
    assert.equal(await data(),'3');
    assert.deepEqual(errors,[]);
    assert.deepEqual(online,[]);
    console.log(JSON.stringify({modelRollback,calls,row}));
    break scenario;
  }
  if (process.argv.includes('--decline-rollback')) {
    await page.getByRole('button', { name: '回滚 example.counter' }).click();
    await deny.click();
    await expect.poll(async () => (await report()).lineage.at(-1).decision).toBe('rejected');
    const current = await report();
    assert.equal(current.lineage.at(-1).reason, undefined);
    assert.equal(current.lineage.at(-1).committed, false);
    assert.equal(current.modules.find(m => m.id === 'example.counter').version, '1.0.3');
    assert.equal(await data(), '3');
  }
  await rollback('1.0.1');
  await rollback('1.0.3');
  const decisions = (await report()).lineage.slice(-2);
  assert.deepEqual(decisions.map(row => row.decision), ['rollback','rollback']);
  assert.deepEqual(decisions.map(row => row.reason), ['恢复至 1.0.1','恢复至 1.0.3']);
  const original = await page.evaluate(() => JSON.stringify(localStorage));
  for (const missing of ['lineage', 'commit', 'selection']) {
    await page.evaluate(({ original, missing }) => {
      const key = 'tano.seed.v1.modules';
      const saved = JSON.parse(original);
      const repo = JSON.parse(saved[key]);
      const id = 'example.counter';
      const head = repo[id][0].hash;
      const source = repo.$commits.find(k => {
        const e = JSON.parse(saved[k]);
        return e.digest === head && e.decision === 'approved';
      });
      if (!source) throw new Error('Missing approval fixture');
      if (missing === 'lineage') localStorage.removeItem(source);
      if (missing === 'commit') repo.$commits = repo.$commits.filter(k => k !== source);
      if (missing === 'selection') delete repo.$profile[id];
      localStorage.setItem(key, JSON.stringify(repo));
    }, { original, missing });
    await page.reload();
    if (missing === 'selection') await expect(page.locator('output')).toContainText('只读出厂镜像 · 请备份');
    else await chat();
    assert.equal((await report()).authorized, false);
    assert.notEqual((await report()).modules.find(m => m.id === 'example.counter')?.version, '1.0.3');
    assert.equal(await data(), '3');
    await page.evaluate(saved => {
      for (const [key, value] of Object.entries(JSON.parse(saved))) localStorage.setItem(key, value);
    }, original);
    await page.reload();
    await chat();
    assert.equal((await report()).modules.find(m => m.id === 'example.counter')?.version, '1.0.3');
  }
  await page.evaluate(() => {
    const key = 'tano.seed.v1.modules';
    const repo = JSON.parse(localStorage.getItem(key));
    repo['example.counter'][0].pkg.worker += '/* tampered */';
    localStorage.setItem(key, JSON.stringify(repo));
  });
  await page.reload();
  await chat();
  assert.match((await report()).notices.join(' '), /已隔离损坏版本/);
  await (await counter()).click();
  await expect.poll(data).toBe('4');
  await page.evaluate(() => localStorage.setItem('tano.seed.v1.boot', JSON.stringify(['example.counter'])));
  await page.reload();
  await chat();
  assert.equal((await report()).modules.some(m => m.id === 'example.counter'), false);
  assert.equal((await report()).authorized, false);
  await Promise.all([page.waitForEvent('load'), page.locator('#reset').click()]);
  await chat();
  assert.deepEqual((await report()).modules, initial.modules);
  assert.equal(await data(), '4');
  assert.equal(calls, 14);
  if (process.argv.includes('--agent')) {
    const resumed = process.argv.includes('--resume-agent');
    const plans = [];
    const active = async () => (await report()).modules.find(m => m.id === 'agent.suite');
    for (selfVersion of ['1.4.2','1.4.3']) {
      const surface = await chat();
      await authorize();
      const previous = await active();
      assert.equal(previous.version, parentVersion);
      const goal = '升级自举工具链版本 ' + selfVersion;
      if (resumed) {
        // Synthetic imported receipt. No real credentials or external requests.
        const agent = { version: previous.version, hash: previous.digest };
        const plan = { id: 'agent.suite',
          steps: ['contract','source','stage','deny','restore'].map(node => ({ node, label: 'pass' })) };
        const prior = { agent, model:'fixture', turnId:crypto.randomUUID(), startedAt:Date.now(), elapsedMs:1,
          completed:true, pendingUsage:false, tools:[], requests:1, inputTokens:100, outputTokens:20 };
        plans.push(prior);
        const document = {proposal:{agent,goal,plan,model:'fixture'},receipts:[prior]};
        await page.getByText('复核已生成的验收规格', {exact:true}).click();
        await page.locator('#plan').setInputFiles({ name:'fixture.json', mimeType:'application/json',
          buffer:Buffer.from(JSON.stringify(document)) });
        await page.locator('#resume').click();
      } else {
        await surface.locator('#draft').fill(goal);
        await surface.locator('#send').click();
      }
      if (selfVersion === '1.4.3') {
        await expect(page.getByText('首次调用失败时同意自动恢复此父版本', { exact: false })).toBeVisible({ timeout: 24000 });
      }
      await page.getByRole('button', { name: '批准', exact: true }).click({ timeout: 24000 });
      await expect.poll(async () => (await active()).version, { timeout: 12000 }).toBe(selfVersion);
      const event = (await report()).lineage.at(-1);
      assert.equal(event.parent, previous.digest);
      assert.equal(event.generator.hash, previous.digest);
      assert.equal(event.committed, true);
      assert.equal(event.evaluator, 'seed-agent/3');
      const usage = event.approvalUsage;
      assert.ok(usage.requests > 0 && usage.inputTokens > 0 && usage.outputTokens > 0);
      const settled = (await report()).receipts.find(r => r.turnId === event.turnId);
      assert.equal(settled.switchResult, 'switched');
      assert.equal(settled.pendingUsage, false);
      assert.equal(settled.completed, true);
      assert.equal(usage.requests + 1, settled.requests);
      assert.equal(settled.tools.at(-1), 'kernel_install');
      if (process.argv.includes('--last-answer')) {
        assert.equal(usage.requests, 11);
        assert.equal(settled.requests, 12);
      }
      for (const k of ['inputTokens','outputTokens']) assert.ok(usage[k] <= settled[k]);
      const { createHash } = await import('node:crypto');
      assert.equal(event.meterDigest, createHash('sha256').update(JSON.stringify([
        settled.turnId,settled.startedAt,settled.agent.hash,settled.model,usage.requests,
        usage.inputTokens,usage.outputTokens,settled.planningUsage,false,settled.requestUsage.slice(0,usage.requests),
      ])).digest('hex'));
      assert.equal(event.candidate[0].passed, 5);
      assert.equal(event.candidate[0].digest, event.digest);
      assert.equal(event.baseline[0].digest, previous.digest);
      assert.equal(event.baseline[0].passed, 5);
      if (selfVersion === '1.4.3') assert.equal(event.firstCallFallback, previous.digest);
      parentVersion = selfVersion;
      await page.reload();
    }
    await chat();
    assert.equal((await active()).version, '1.4.3');
    const exporter = page.locator('#export-agent');
    if (!await exporter.isVisible()) await page.getByText('运行清单与用量', {exact:true}).click();
    const testKey = 'tano.seed.v1.turn.' + (await report()).lineage.at(-1).turnId;
    const originalTurn = await page.evaluate(key => {
      const raw = localStorage.getItem(key);
      const r = JSON.parse(raw);
      r.extra = r.agent.extra = r.requestUsage[0].extra = 'must-not-leave-profile';
      localStorage.setItem(key, JSON.stringify(r));
      return raw;
    }, testKey);
    // The final response is outside the approval meter. Never erase a
    // provider mismatch while projecting the export, even in that last row.
    const cleanTurn = await page.evaluate(key => localStorage.getItem(key), testKey);
    const rejectedDownloads = [];
    const capture = file => rejectedDownloads.push(file.suggestedFilename());
    page.on('download', capture);
    for (const marker of ['model','recovery']) {
      await page.evaluate(([key, raw, marker]) => {
        const r = JSON.parse(raw);
        if (marker === 'model') r.requestUsage.at(-1).unexpectedModel = 'other';
        else r.recovery = false;
        localStorage.setItem(key, JSON.stringify(r));
      }, [testKey, cleanTurn, marker]);
      await page.locator('output').evaluate(node => { node.textContent = ''; });
      await exporter.click();
      await expect(page.locator('output')).toContainText('无法导出');
    }
    page.off('download', capture);
    assert.deepEqual(rejectedDownloads, []);
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [testKey, cleanTurn]);
    const [download] = await Promise.all([page.waitForEvent('download'), exporter.click()]);
    const { readFile } = await import('node:fs/promises');
    const bundle = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.ok(!JSON.stringify(bundle).includes('must-not-leave-profile'));
    await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [testKey, originalTurn]);
    const { checkGenerationChain } = await import('../bench/seed/experiment.mjs');
    const factoryHash = initial.modules.find(m => m.id === 'agent.suite').digest;
    const chain = checkGenerationChain(bundle, 'fixture', factoryHash);
    assert.deepEqual(chain.map(g => g.workerChanged), [omitPending, process.argv.includes('--first-failure')]);
    assert.equal(new Set(chain.map(g => g.sourceDiff)).size, 2);
    assert.ok(!JSON.stringify(bundle).includes('opaque-provider-reply-'));
    for (const { receipt } of bundle.transitions) {
      assert.equal(receipt.requestUsage.length,receipt.requests);
      assert.ok(receipt.requestUsage.slice(1).every(row=>/^[a-f0-9]{64}$/.test(row.responseDigest)));
    }
    const incomplete = structuredClone(bundle);
    incomplete.transitions[1].receipt.requests = incomplete.transitions[1].event.approvalUsage.requests;
    assert.throws(() => checkGenerationChain(incomplete, 'fixture', factoryHash), /approval meter/);
    assert.equal(bundle.transitions.length, 2);
    if (resumed) {
      for (const [i, {receipt}] of bundle.transitions.entries()) {
        const {inputTokens,outputTokens,turnId,startedAt,elapsedMs} = plans[i];
        const { createHash } = await import('node:crypto');
        const plan = bundle.transitions[i].event.plan;
        const proposalDigest = createHash('sha256').update(JSON.stringify(['seed-plan/1',turnId,startedAt,
          receipt.agent.hash,receipt.agent.version,receipt.model,'升级自举工具链版本 '+
          JSON.parse(bundle.packages[i+1]).manifest.version,plan.id,null,plan.steps.map(s=>[s.node,null,null,s.label])])).digest('hex');
        assert.deepEqual(receipt.planningUsage,{inputTokens,outputTokens,turnId,startedAt,elapsedMs,proposalDigest});
        assert.equal(chain[i].elapsedMs, receipt.elapsedMs + elapsedMs);
        assert.notEqual(receipt.turnId,turnId);
      }
    }
    assert.deepEqual(bundle.packages.map(s => JSON.parse(s).manifest.version), ['1.4.1','1.4.2','1.4.3']);
    for (const [i, {event,receipt}] of bundle.transitions.entries()) {
      assert.equal(event.goal, undefined);
      assert.equal(event.id, 'agent.suite');
      assert.equal(receipt.turnId, event.turnId);
      assert.equal(receipt.switchResult, 'switched');
      const { createHash } = await import('node:crypto');
      const digest = n => createHash('sha256').update(bundle.packages[n]).digest('hex');
      assert.equal(receipt.agent.hash, digest(i));
      assert.equal(event.digest, digest(i+1));
    }
    // Boot a separate copy with a damaged head, without interacting with recovery UI.
    const snapshot = await context.storageState();
    const entry = snapshot.origins.flatMap(o => o.localStorage).find(e => e.name === 'tano.seed.v1.modules');
    const records = JSON.parse(entry.value);
    const approvals = records.$commits.filter(key => records.$regressions[key].id === 'agent.suite');
    assert.equal(approvals.length, 2);
    const { createHash: approvalHash } = await import('node:crypto');
    for (const [i, key] of approvals.entries()) {
      const raw = snapshot.origins.flatMap(o => o.localStorage).find(e => e.name === key).value;
      const digest = approvalHash('sha256').update(raw).digest('hex');
      assert.equal(digest, records.$regressions[key].checksum);
      assert.equal(digest, bundle.transitions[i].event.approvalDigest);
      assert.equal(JSON.parse(raw).regressionDigest, bundle.transitions[i].event.regressionDigest);
    }
    // Legacy archives remain readable, but cannot certify either handoff.
    const missing = structuredClone(snapshot);
    const local = missing.origins.flatMap(o => o.localStorage);
    const unpinned = structuredClone(records);
    delete unpinned.$regressions[approvals[1]];
    local.find(e => e.name === entry.name).value = JSON.stringify(unpinned);
    const legacy = await browser.newContext({ storageState: missing });
    try {
      const review = await legacy.newPage();
      const downloads = [];
      review.on('download', file => downloads.push(file.suggestedFilename()));
      await review.route('**/*', route => new URL(route.request().url()).origin === new URL(page.url()).origin
        ? route.continue() : route.abort());
      await review.goto(page.url());
      await expect(review.locator('output')).toContainText('种子已就绪', { timeout: 12000 });
      await review.getByText('运行清单与用量', { exact:true }).click();
      await review.locator('#export-agent').click();
      await expect(review.locator('output')).toContainText('无法导出');
      assert.deepEqual(downloads, []);
    } finally { await legacy.close(); }
    const [head, parent] = records['agent.suite'];
    assert.equal(head.hash, (await active()).digest);
    assert.equal(parent.hash, (await report()).lineage.at(-1).parent);
    const changed = structuredClone(snapshot);
    const changedReceipt = changed.origins.flatMap(o=>o.localStorage).find(e=>e.name===approvals[1]);
    changedReceipt.value += ' ';
    const changedContext = await browser.newContext({storageState:changed, serviceWorkers:'block'});
    try {
      const changedPage = await changedContext.newPage();
      await changedPage.route('**/*',route=>new URL(route.request().url()).origin === new URL(page.url()).origin
        ? route.continue() : route.abort());
      await changedPage.goto(page.url());
      await expect(changedPage.locator('output')).toContainText('种子已就绪',{timeout:12000});
      const state = JSON.parse(await changedPage.locator('pre').textContent());
      assert.equal(state.modules.find(m=>m.id==='agent.suite').digest,parent.hash);
      assert.equal(state.authorized,false);
      assert.ok(!state.lineage.some(e=>e.committed && e.digest===head.hash));
      assert.ok(await changedPage.evaluate(raw=>Object.keys(localStorage).some(k=>
        k.startsWith('tano.seed.v1.modules.damaged.') && localStorage.getItem(k)===raw),entry.value));
    } finally { await changedContext.close(); }
    head.pkg.worker += ' /* damaged */';
    entry.value = JSON.stringify(records);
    const isolated = await browser.newContext({ storageState: snapshot });
    const restart = await isolated.newPage();
    const unexpected = [];
    restart.on('dialog', async d => { unexpected.push(d.type()); await d.dismiss(); });
    await restart.route('**/*', route => {
      if (new URL(route.request().url()).origin === new URL(page.url()).origin) return route.continue();
      unexpected.push('network');
      return route.abort();
    });
    for (let boot = 0; boot < 2; boot++) {
      await restart.goto(page.url());
      await expect(restart.locator('output')).toContainText('种子已就绪', { timeout: 12000 });
      const state = JSON.parse(await restart.locator('pre').textContent());
      const restored = state.modules.find(m => m.id === 'agent.suite');
      assert.equal(restored.version, '1.4.2');
      assert.equal(restored.digest, parent.hash);
      assert.equal(state.authorized, false);
    }
    assert.deepEqual(unexpected, []);
    await isolated.close();
    if (process.argv.includes('--first-failure')) {
      const surface = await chat();
      await authorize();
      const alterParent = process.argv.includes('--alter-parent');
      const altered = alterParent || process.argv.includes('--alter-receipt');
      // Editing before plan confirmation is rejected before any tool call.
      // Inject during dispatch so the failure reaches the recovery path.
      if (alterParent) alterOnToolRequest = () => page.evaluate(digest => {
        const keys = JSON.parse(localStorage.getItem('tano.seed.v1.modules')).$commits;
        const key = keys.find(k => JSON.parse(localStorage.getItem(k)).digest === digest);
        const receipt = JSON.parse(localStorage.getItem(key));
        localStorage.setItem(key, JSON.stringify({ ...receipt, goal: 'changed after commit' }));
      }, parent.hash);
      else if (altered) alterOnToolRequest = () => page.evaluate(() => {
        const key = JSON.parse(localStorage.getItem('tano.seed.v1.modules')).$profile['agent.suite'].approval.key;
        const receipt = JSON.parse(localStorage.getItem(key));
        localStorage.setItem(key, JSON.stringify({ ...receipt, time: receipt.time + 1 }));
      });
      const verify = process.argv.includes('--check-connection');
      if (verify) await page.locator('#verify').click();
      else {
        await surface.locator('#draft').fill('核对首次工具调用失败回退');
        await surface.locator('#send').click();
      }
      await expect.poll(async () => (await report()).receipts.at(-1)?.recovery, { timeout: 20000 })
        .toBe(altered ? 'factory' : 'previous');
      assert.equal(alterOnToolRequest, undefined);
      const state = await report();
      assert.equal(state.authorized, false);
      assert.equal(state.receipts.at(-1).completed, false);
      assert.equal(state.lineage.at(-1).decision, altered ? 'approved' : 'rollback');
      assert.equal(state.lineage.at(-1).committed, true);
      const expected = altered ? initial.modules.find(m => m.id === 'agent.suite').digest : parent.hash;
      assert.equal((await active()).digest, expected);
      await page.reload();
      await chat();
      assert.equal((await active()).digest, expected);
    }
    await page.locator('#recover').click();
    await expect.poll(async () => (await active()).version).toBe('1.4.1');
    assert.equal((await report()).authorized, false);
    const failure = process.argv.includes('--first-failure');
    const normalCalls = failure ? (process.argv.includes('--check-connection') ? 31 : 32) : 28;
    const extraReads = process.argv.includes('--last-answer') ? (omitPending ? 3 : 5) + (failure ? 3 : 5) : 0;
    assert.equal(calls + plans.length, normalCalls + extraReads + (omitPending ? 2 : 0));
  }
  const lineageEvidence = (await report()).lineage;
  const peer = await page.context().newPage();
  await peer.goto(server.resolvedUrls.local[0]);
  await expect(peer.locator('output')).toContainText('种子已就绪', { timeout: 12000 });
  await authorize();
  await peer.evaluate(() => localStorage.setItem('tano.seed.v1.modules', '{damaged'));
  await expect(page.locator('output')).toContainText('已撤权');
  await expect(page.locator('#verify')).toBeDisabled();
  await peer.close();
  await page.reload();
  await expect(page.locator('output')).toContainText('只读出厂镜像 · 请备份', { timeout: 12000 });
  assert.equal((await report()).authorized, false);
  assert.equal(await page.evaluate(() => localStorage.getItem('tano.seed.v1.modules')), '{damaged');
  await Promise.all([page.waitForEvent('load'), page.locator('#reset').click()]);
  await chat();
  assert.equal(await data(), '4');
  assert.deepEqual(online, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ initial, calls, staleRevoked: true, readOnlyRecovery: true, lineage: lineageEvidence }));
} catch (error) {
  console.error({ calls, errors, notices: (await report().catch(() => ({}))).notices, status: await page.locator('output').textContent() });
  throw error;
} finally {
  await browser.close();
  await server.close();
}

