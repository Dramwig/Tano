// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const base = 'http://127.0.0.1:43845';
const select = page => page.getByRole('combobox', { name: '对话界面', exact: true });
const overlay = page => page.locator('[data-sandbox-tab-overlay="agent.chat"]:not([inert])');
const view = page => overlay(page).locator('iframe').contentFrame().locator('iframe').contentFrame();
const approval = page => page.getByRole('dialog', { name: '批准运行沙箱模块' });

async function open(page) {
  await page.route('**/distro/kernel/client-kernel.ts*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replace('const { inspect, inspectSummary,', 'window.p6Kernel = kernel; const { inspect, inspectSummary,');
    expect(body).not.toBe(source);
    await route.fulfill({ response, body });
  });
  await page.route('**/packages/workbench/src/shell/use-workbench.ts*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source.replace('const tabsEnabled = native && !mobile;', 'const tabsEnabled = !mobile;') });
  });
  await page.goto(base);
  await page.getByRole('button', { name: '打开同页助手', exact: true }).click();
}
async function enable(page) {
  await select(page).selectOption('agent');
  await expect(approval(page).getByText('将成为你与助手对话的界面')).toBeVisible();
  await approval(page).getByRole('button', { name: '批准', exact: true }).click();
  await expect(view(page).locator('#draft')).toBeVisible();
}

test('factory conversation shares the live draft and restores the trusted panel', async ({ page }) => {
  await open(page);
  if (process.env.TANO_E2E_STATIC_WORKBENCH === '1') {
    await expect(select(page)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: '给助手的任务' })).toBeVisible();
    return;
  }
  const factory = page.getByRole('textbox', { name: '给助手的任务' });
  await factory.fill('P6 shared draft');
  await enable(page);
  await expect(view(page).locator('#draft')).toHaveValue('P6 shared draft');
  await view(page).locator('#draft').fill('P6 updated draft');
  await select(page).selectOption('factory');
  await expect(factory).toHaveText('P6 updated draft');
  await select(page).selectOption('agent');
  await page.getByRole('button', { name: '恢复出厂对话界面' }).click();
  await page.getByRole('button', { name: '确认恢复' }).click();
  await expect(factory).toHaveText('P6 updated draft');
  await expect(overlay(page)).toHaveCount(0);
});

test.describe('rewritable conversation', () => {
  test.skip(process.env.TANO_E2E_STATIC_WORKBENCH === '1', 'Requires the sandbox executor');
  test.setTimeout(100000);
  const factoryPath = '/@fs/' + fileURLToPath(new URL('../../../apps/client/src/distro/agent-chat/index.ts', import.meta.url)).replaceAll('\\', '/');
  async function candidate(page, edit) {
    const pkg = await page.evaluate(async path => {
      const { factoryAgentChat } = await import(path);
      return structuredClone(factoryAgentChat);
    }, factoryPath);
    pkg.manifest.origin = 'user';
    pkg.manifest.version = 'test-2';
    edit(pkg);
    const stage = await page.evaluate(pkg => window.p6Kernel.stage(pkg), pkg);
    expect(stage, JSON.stringify(stage)).toMatchObject({ ok: true });
    const installed = page.evaluate(id => window.p6Kernel.install(id), stage.draftId);
    await approval(page).getByRole('button', { name: '批准', exact: true }).click();
    return installed;
  }
  async function chooseModel(page) {
    await page.getByRole('button', { name: '选择助手模型', exact: true }).click();
    await page.getByRole('button', { name: '使用模型 模拟响应', exact: true }).click();
  }

  test('scripted model edits the chat through agent.suite and preserves a draft across activation', async ({ page }) => {
    await open(page);
    await chooseModel(page);
    const prompt = page.getByRole('textbox', { name: '给助手的任务' });
    await prompt.fill('给对话里每条助手消息加一个复制按钮');
    await page.getByRole('button', { name: '发送给助手', exact: true }).click();
    await expect(approval(page)).toBeVisible({ timeout: 30000 });
    await page.evaluate(() => {
      const pinia = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
      pinia._s.get('assistant').prompt = '切换前保留的草稿';
    });
    await approval(page).getByRole('button', { name: '批准', exact: true }).click();
    await expect(view(page).getByRole('button', { name: '复制', exact: true }).first()).toBeVisible();
    await expect(view(page).locator('#draft')).toHaveValue('切换前保留的草稿');
    await expect(view(page).locator('#log')).toContainText('已为助手消息添加复制按钮。');
    const response = view(page).locator('article[data-role="assistant"]').filter({ hasText: '已为助手消息添加复制按钮。' });
    await response.getByRole('button', { name: '复制', exact: true }).click();
    await view(page).locator('#draft').press('Control+a');
    await view(page).locator('#draft').press('Control+v');
    await expect(view(page).locator('#draft')).toHaveValue(/已为助手消息添加复制按钮。/);
    await select(page).selectOption('factory');
    await expect(page.locator('.assistant-messages')).toContainText('已为助手消息添加复制按钮。');
  });

  test('long drafts round trip beyond the iframe packet limit and latest host references survive activation', async ({ page }) => {
    await open(page);
    const text = '原稿🙂'.repeat(3700) + '结束';
    await page.getByRole('textbox', { name: '给助手的任务' }).fill(text);
    await enable(page);
    const field = view(page).locator('#draft');
    await expect(field).toHaveValue(text);
    const revised = '改完🙂'.repeat(4400) + '结束';
    await field.fill(revised);
    await expect.poll(() => page.evaluate(() => document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant').prompt)).toBe(revised);
    await select(page).selectOption('factory');
    await expect(page.getByRole('textbox', { name: '给助手的任务' })).toHaveText(revised);
  });

  test('hot replacement preserves folded tools and projects current connection notices', async ({ page }) => {
    await open(page);
    await enable(page);
    await page.evaluate(() => {
      const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant');
      if (!store.session) store.newSession();
      store.session.messages = [{ id: 'fold-test', role: 'assistant', content: '保留展开状态', createdAt: Date.now(),
        activity: [{ kind: 'tool', name: 'read', status: 'succeeded' }] }];
      store.error = '连接暂时中断';
      store.connectionQuotaResults[store.connectionId] = { fingerprint: '', result: { checkedAt: Date.now(),
        items: [{ label: '本周额度', remaining: 27, unit: '次' }] } };
    });
    const frame = view(page);
    await expect(frame.locator('#log')).toContainText('本周额度 · 剩余 27 次');
    await expect(frame.locator('#log')).toContainText('连接暂时中断');
    await frame.locator('summary').click();
    await expect(frame.locator('details')).not.toHaveAttribute('open', '');
    const installed = await candidate(page, pkg => { pkg.ui.source += '\n// Preserve the host view state.'; });
    expect(installed).toMatchObject({ ok: true });
    await expect(view(page).locator('[data-message-id="fold-test"] details')).not.toHaveAttribute('open', '');
    await expect(view(page).locator('summary')).toBeVisible();
    await page.evaluate(() => {
      const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant');
      store.error = ''; store.connectionQuotaResults = {};
    });
    await expect(view(page).locator('#log')).not.toContainText('本周额度');
  });

  test('binding probes reject missing rendered sample and missing staged send while retaining the old UI', async ({ page }) => {
    await open(page);
    await enable(page);
    await view(page).locator('#draft').fill('private-session-canary');
    const noSample = await candidate(page, pkg => { pkg.ui.source = 'document.querySelector("main").textContent = "其他界面";'; });
    expect(noSample).toMatchObject({ ok: false, phase: 'probe', error: expect.stringContaining('样例') });
    const noSend = await candidate(page, pkg => { pkg.worker = pkg.worker.replace("await session.send('样例消息', []);", ''); });
    expect(noSend).toMatchObject({ ok: false, phase: 'probe', error: expect.stringContaining('send') });
    await expect(view(page).locator('#draft')).toHaveValue('private-session-canary');
  });

  test('records the candidate wire: reads return fixtures, send is staged, model remains idle', async ({ page }) => {
    await page.route('**/packages/workbench/src/assistant/transport.ts*', async route => {
      const response = await route.fetch();
      const source = await response.text();
      const method = 'async request(_connectionId, request, signal, chunk) {';
      const body = source.replace(method, method + 'window.p6ModelRequests = (window.p6ModelRequests ?? 0) + 1;');
      expect(body).not.toBe(source);
      await route.fulfill({ response, body });
    });
    await page.route('**/packages/kernel/src/dom/sandbox-executor.ts*', async route => {
      const response = await route.fetch();
      const source = await response.text();
      const marker = 'const value = parseFrameJson(message,';
      const body = source.replace('const call = callFrom(value);', 'const call = callFrom(value); if(pkg.manifest.version === "isolation") (window.p6Methods ??= []).push({id,method:call.method});').replace(marker, 'if(pkg.manifest.version === "isolation") (window.p6Wire ??= []).push(structuredClone(message)); ' + marker);
      expect(body).not.toBe(source);
      await route.fulfill({ response, body });
    });
    await open(page);
    const probe = await page.evaluate(() => {
      const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant');
      if (!store.session) store.newSession();
      store.prompt = 'private-P6-draft-marker';
      store.session.messages.push({ id: 'm', role: 'user', content: 'private-P6-user-marker', createdAt: Date.now() });
      return store.session.id;
    });
    const prompt = page.getByRole('textbox', { name: '给助手的任务' });
    await expect(prompt).toContainText('private-P6-draft-marker');
    await expect.poll(() => page.evaluate(() => document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant').prompt)).toContain('@00-');
    const baseline = await page.evaluate(() => document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant').prompt);
    const result = await candidate(page, pkg => {
      pkg.manifest.version = 'isolation';
      pkg.worker = pkg.worker.replace("await session.answerQuestion('sample-input'", "return; await session.answerQuestion('sample-input'");
    });
    expect(result).toMatchObject({ ok: false, phase: 'probe', error: expect.stringContaining('answerQuestion') });
    const wire = await page.evaluate(() => window.p6Wire);
    expect(JSON.stringify(wire)).toContain('样例用户');
    expect(JSON.stringify(wire)).not.toContain('private-P6-');
    expect(JSON.stringify(wire)).not.toContain(probe);
    const methods = await page.evaluate(() => window.p6Methods);
    for (const method of ['setDraft', 'send', 'applyProposal']) {
      const { id } = methods.find(call => call.method === method);
      expect(wire).toContainEqual({ type: 'result', id, result: { ok: false, reason: 'staged' } });
    }
    expect(await page.evaluate(() => window.p6ModelRequests ?? 0)).toBe(0);
    expect(await page.evaluate(() => {
      const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant');
      return [store.busy, store.session.messages.length, store.queuedMessages.length, store.prompt];
    })).toEqual([false, 1, 0, baseline]);
  });

  test('factory send, mentions, stop, questions and direct proposal adoption use one host session', async ({ page }) => {
    await open(page); await chooseModel(page); await enable(page);
    const frame = view(page);
    await frame.locator('#draft').fill('@00-');
    await frame.locator('#mentions button').first().click();
    await frame.locator('#draft').press('End');
    await frame.locator('#draft').pressSequentially(' 建议修改当前文档');
    await frame.locator('#draft').press('Enter');
    await frame.getByRole('button', { name: '采纳', exact: true }).click({ timeout: 15000 });
    await expect(frame.locator('.proposal')).toContainText('applied');
    await expect(page.getByRole('dialog', { name: '确认采纳提案' })).toHaveCount(0);
    await frame.locator('#draft').fill('开始草稿');
    await frame.locator('#draft').press('Enter');
    const fields = frame.locator('fieldset');
    await fields.first().locator('textarea').fill('计划');
    await fields.nth(1).locator('input').first().check();
    await frame.getByRole('button', { name: '提交回答' }).click();
    await expect(fields.first().locator('textarea')).toBeDisabled();
    await expect(frame.locator('#stop')).toBeHidden();
    await frame.locator('#draft').fill('总结当前文档');
    await frame.locator('#draft').press('Enter');
    await frame.getByRole('button', { name: '停止', exact: true }).click();
    await expect(frame.locator('#stop')).toBeHidden();
    await select(page).selectOption('factory');
    await expect(page.locator('.assistant-messages')).toContainText('开始草稿');
    await expect(page.locator('.assistant-messages')).toContainText('计划');
  });

  test('opens the original extension card in a trusted host dialog', async ({ page }) => {
    await page.route('**/packages/workbench/src/runtime.ts*', async route => {
      const response = await route.fetch();
      const source = await response.text();
      const hook = 'function configureWorkbench(pinia, runtime) {';
      const body = source.replace(hook, hook + `
        if (!runtime.assistantExtension) return configureWorkbenchWithCloudExtension(pinia, runtime, {
          apiVersion: 1, createWorkbenchExtensions: runtime.extensions,
          assistant: { listTools: () => [], proposalCard: () => ({ component: { render() { return 'Cloud P6 Card'; } } }) }
        });`);
      expect(body).not.toBe(source);
      await route.fulfill({ response, body });
    });
    await open(page);
    await page.evaluate(() => {
      const pinia = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
      const store = pinia._s.get('assistant');
      if (!store.session) store.newSession();
      store.session.messages.push({ id: 'reply', role: 'assistant', content: '扩展提案', createdAt: Date.now(),
        proposals: [{ id: 'custom', runId: 'reply', workspaceId: store.session.workspaceId, kind: 'extension', path: '扩展卡片', status: 'ready',
          reason: '摘要', base: 'private custom payload', content: 'private custom content',
          extensionAction: { namespace: 'fixture', action: 'test', payload: {} } }] });
    });
    await enable(page);
    await expect(view(page).locator('.proposal')).toContainText('摘要');
    await expect(view(page).locator('.proposal')).not.toContainText('private custom');
    await view(page).getByRole('button', { name: '打开详情' }).click();
    await expect(page.getByRole('dialog', { name: '提案详情' })).toContainText('Cloud P6 Card');
  });

  test('restores the installed view at startup and keeps its version history after removal', async ({ page }) => {
    await open(page); await enable(page);
    expect((await candidate(page, pkg => { pkg.manifest.version = '1.0.2'; })).ok).toBe(true);
    const history = () => page.evaluate(() => window.p6Kernel.inspect().moduleHistory.find(item => item.id === 'agent.chat')?.versions.map(v => v.version));
    const versions = await history();
    expect(versions).toContain('1.0.2');
    await page.reload();
    await page.getByRole('button', { name: '打开同页助手', exact: true }).click();
    await expect(view(page).locator('#draft')).toBeVisible();
    await expect(select(page)).toHaveValue('agent');
    await page.getByRole('button', { name: '恢复出厂对话界面' }).click();
    await page.getByRole('button', { name: '确认恢复' }).click();
    await expect(overlay(page)).toHaveCount(0);
    expect(await history()).toEqual(versions);
    await page.reload();
    await page.getByRole('button', { name: '打开同页助手', exact: true }).click();
    await expect(select(page)).toHaveValue('factory');
    expect(await history()).toEqual(versions);
  });

  test('interrupted activation boots into the trusted panel with a notice', async ({ page }) => {
    await open(page); await enable(page);
    await page.evaluate(() => localStorage.setItem('tano.kernel.boot.v1', JSON.stringify(['agent.chat'])));
    await page.reload();
    await expect(page.locator('[data-kernel-chrome="notice"]')).toContainText('agent.chat');
    await page.getByRole('button', { name: '打开同页助手', exact: true }).click();
    await expect(select(page)).toHaveValue('factory');
    await expect(overlay(page)).toHaveCount(0);
  });

  test('sidebar resize and tab drag pass over the conversation frame, menus remain hittable', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await open(page);
    await page.evaluate(() => document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant').setDisplayMode('sidebar'));
    await expect(page.locator('.assistant-panel-sidebar')).toBeVisible();
    await enable(page);
    const frame = await overlay(page).boundingBox();
    const separator = page.getByRole('separator', { name: '调整侧栏宽度' });
    const tab = page.locator('.desktop-tab-switch').first();
    for (const handle of [separator, tab]) {
      const rect = await handle.boundingBox();
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 250), { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      await page.mouse.down();
      await page.mouse.move(frame.x + 20, frame.y + 20, { steps: 6 });
      expect(await overlay(page).evaluate(e => getComputedStyle(e).pointerEvents), hit).toBe('none');
      await page.mouse.up();
      await expect.poll(() => overlay(page).evaluate(e => getComputedStyle(e).pointerEvents)).toBe('auto');
    }
    const assertOnTop = async menu => {
      await expect(menu).toBeVisible();
      expect(await menu.evaluate(e => {
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.left + 10, r.top + 10));
      })).toBe(true);
    };
    const actions = page.getByRole('button', { name: '文档操作', exact: true });
    await actions.click();
    await assertOnTop(page.locator('.document-dropdown'));
    await page.keyboard.press('Escape');
    await tab.click({ button: 'right' });
    const menu = page.getByRole('menu').last();
    await assertOnTop(menu);
    await menu.getByRole('menuitem', { name: '向右分屏' }).click();
    const divider = page.getByRole('separator', { name: '调整左右分屏大小' });
    await divider.hover();
    const rect = await divider.boundingBox();
    const dividerHit = await page.evaluate(r => document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.outerHTML.slice(0, 250), rect);
    await page.mouse.down();
    await page.mouse.move(frame.x + 20, frame.y + 20, { steps: 6 });
    expect(await overlay(page).evaluate(e => getComputedStyle(e).pointerEvents), dividerHit).toBe('none');
    await page.mouse.up();
    const dt = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['test'], 'p6.txt', { type: 'text/plain' }));
      return transfer;
    });
    await page.locator('body').dispatchEvent('dragenter', { dataTransfer: dt });
    expect(await overlay(page).evaluate(e => getComputedStyle(e).pointerEvents)).toBe('none');
    await page.locator('body').dispatchEvent('drop', { dataTransfer: dt });
    expect(await overlay(page).evaluate(e => getComputedStyle(e).pointerEvents)).toBe('auto');
    await dt.dispose();
  });

  test('measures visible streaming latency, paging and switching with 300 messages', async ({ page }, testInfo) => {
    const start = Date.now();
    await open(page);
    const factoryFirstMs = Date.now() - start;
    await page.evaluate(() => {
      const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant');
      if (!store.session) store.newSession();
      store.session.messages = Array.from({ length: 300 }, (_, i) => ({ id: 'perf-' + i, role: i % 2 ? 'assistant' : 'user',
        content: '历史消息 ' + i, createdAt: Date.now() + i }));
    });
    await select(page).selectOption('agent');
    const approved = Date.now();
    await approval(page).getByRole('button', { name: '批准', exact: true }).click();
    const frame = view(page);
    await expect(frame.locator('#log')).toContainText('历史消息 299');
    const firstAfterApprovalMs = Date.now() - approved;
    const row = frame.locator('[data-message-id="perf-299"]');
    const latencies = [];
    for (let i = 0; i < 24; i++) {
      const marker = '流式测量 ' + i + '。';
      await frame.locator('#log').evaluate((log, marker) => {
        window.p6Paint = new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (!log.lastElementChild?.textContent.includes(marker)) return;
            observer.disconnect();
            requestAnimationFrame(() => { clearTimeout(timer); resolve(performance.timeOrigin + performance.now()); });
          });
          const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Missing stream update: ' + marker)); }, 5000);
          observer.observe(log, { childList: true, characterData: true, subtree: true });
        });
      }, marker);
      const updated = await page.evaluate(marker => {
        const s = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant');
        const now = performance.timeOrigin + performance.now(); s.session.messages.at(-1).content = marker; return now;
      }, marker);
      const measured = await frame.locator('#log').evaluate(() => window.p6Paint);
      latencies.push(measured - updated);
    }
    const paging = Date.now();
    await frame.getByRole('button', { name: '加载更早' }).click();
    await expect(frame.locator('#log article')).toHaveCount(100);
    const pageMs = Date.now() - paging;
    await frame.locator('#scroll').evaluate(e => { e.scrollTop = 120; });
    const before = await frame.locator('#scroll').evaluate(e => e.scrollTop);
    await page.evaluate(() => {
      document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('assistant').session.messages.at(-1).content = '滚动稳定性';
    });
    await expect(row).toHaveText('滚动稳定性');
    const after = await frame.locator('#scroll').evaluate(e => e.scrollTop);
    expect(Math.abs(after - before)).toBeLessThan(2);
    const switching = Date.now();
    await select(page).selectOption('factory');
    await expect(page.locator('.assistant-messages')).toContainText('滚动稳定性');
    const toFactoryMs = Date.now() - switching;
    const warm = Date.now();
    await select(page).selectOption('agent'); await expect(row).toHaveText('滚动稳定性');
    const sorted = [...latencies].sort((a,b) => a-b);
    const evidence = { count: 300, factoryAppOpenMs: factoryFirstMs, firstAfterApprovalMs, toFactoryMs, toChatMs: Date.now()-warm,
      pageMs, before, after, latencies, medianMs: (sorted[11]+sorted[12])/2, p95Ms: sorted[22] };
    console.log('P6_PERFORMANCE ' + JSON.stringify(evidence));
    await testInfo.attach('conversation-performance.json', { body: JSON.stringify(evidence), contentType: 'application/json' });
  });

  test('host confirms user-origin apply and preserves proposal contents when declined', async ({ page }) => {
    await open(page);
    await chooseModel(page);
    await page.getByRole('textbox', { name: '给助手的任务' }).fill('建议修改当前文档');
    await page.getByRole('button', { name: '发送给助手' }).click();
    await expect(page.locator('.assistant-change-list').first()).toBeVisible();
    const result = await candidate(page, pkg => {
      // Exercise an unsolicited intent at the first active snapshot through the documented API.
      pkg.worker += "\nlet requested = false; kernel.events.on('conversation.snapshot', async s => { if (requested || s.session.id === 'sample') return; const p = s.messages.flatMap(m => m.parts).find(p => p.kind === 'proposal'); if (p) { requested = true; await session.applyProposal(p.id); } });";
    });
    expect(result.ok).toBe(true);
    const dialog = page.getByRole('dialog', { name: '确认采纳提案' });
    await expect(dialog.getByRole('region', { name: '修改差异' })).toBeVisible();
    const disk = () => page.evaluate(async () => {
      const app = document.querySelector('#app > [data-v-app]').__vue_app__;
      const pinia = app.config.globalProperties.$pinia;
      const workspace = pinia._s.get('workspace');
      const p = pinia._s.get('assistant').session.messages.flatMap(m => m.proposals || [])[0];
      const module = performance.getEntriesByType('resource').find(e => /packages\/workbench\/src\/runtime\.ts/.test(e.name));
      const runtime = (await import(module.name)).useWorkbenchRuntime(pinia);
      return (await runtime.adapter.read(workspace.workspace.files.find(f => f.id === p.fileId).path)).content;
    });
    const before = await disk();
    // A human can spend longer reviewing the diff than a Worker takes to boot.
    await new Promise(resolve => setTimeout(resolve, 16000));
    await expect(dialog).toBeVisible();
    expect(await disk()).toBe(before);
    await dialog.getByRole('button', { name: '拒绝' }).click();
    expect(await disk()).toBe(before);
    await view(page).getByRole('button', { name: '采纳', exact: true }).click();
    await dialog.getByRole('button', { name: '确认', exact: true }).click();
    await expect.poll(disk).not.toBe(before);
  });
});
