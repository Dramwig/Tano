// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';

const base = 'http://127.0.0.1:43845';
const runtimeUrl = '/@fs/' + fileURLToPath(new URL('../../../packages/workbench/src/runtime.ts', import.meta.url)).replaceAll('\\', '/');
const rootSelector = '#app[data-v-app], #app > [data-v-app]';
const dialog = page => page.getByRole('dialog', { name: '批准运行沙箱模块' });
const takeover = page => page.locator('[data-kernel-takeover]:not([inert])');
const boardView = page => takeover(page).frameLocator('iframe').frameLocator('iframe');
const workbench = page => page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })
  .and(page.locator('[contenteditable="true"]'));
const timeout = ms => new Promise(resolve => setTimeout(resolve, ms));

async function openDemo(page) {
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem('tano.preference.locale', 'zh-CN');
  });
  await page.goto(base);
  await expect(workbench(page)).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await invoke(page, 'inspect')).modules
    .find(entry => entry.manifest.id === 'agent.suite')?.state).toBe('active');
}

function invoke(page, method, ...args) {
  return page.evaluate(async ({ runtimeUrl, rootSelector, method, args }) => {
    const app = document.querySelector(rootSelector).__vue_app__;
    const runtime = await import(runtimeUrl);
    const bridge = runtime.useWorkbenchRuntime(app.config.globalProperties.$pinia).kernel;
    return bridge[method](...args);
  }, { runtimeUrl, rootSelector, method, args });
}

function pkg(id = 'test.task-board', overrides = {}) {
  return {
    manifest: {
      id, version: '1.0.0', origin: 'user', domain: 'sandboxed', abi: 1,
      requires: [{ name: 'workspace.files' }], surfaces: ['root'],
    },
    worker: `
if (typeof tano !== 'undefined') throw new Error('Unexpected plugin SDK');
const files = await kernel.capability('workspace.files').list();
kernel.ui.post({ files });
kernel.ui.onMessage(message => kernel.ui.post({ files, answer: message }));
`,
    ui: {
      html: '<main><h1>任务看板</h1><button id="ping">检查消息</button><ul id="files"></ul><output id="answer"></output></main>',
      css: 'body { margin: 12px; }',
      source: `
document.querySelector('#ping').onclick = () => tanoView.postMessage('往返成功');
tanoView.onState(state => {
  if (!state) return;
  document.querySelector('#files').replaceChildren(...state.files.map(file => {
    const item = document.createElement('li');
    item.textContent = file.path;
    return item;
  }));
  document.querySelector('#answer').textContent = state.answer || '';
});
`,
    },
    ...overrides,
  };
}

async function beginInstall(page, modulePackage, decision = '批准') {
  const staged = await invoke(page, 'stage', modulePackage);
  expect(staged).toMatchObject({ ok: true });
  const result = invoke(page, 'install', staged.draftId).then(value => ({ value }), error => ({ error }));
  await dialog(page).getByRole('button', { name: decision, exact: true }).click();
  return { result };
}

function captureTabs(page, seedDraft = false) {
  return page.evaluate(async ({ rootSelector, seedDraft }) => {
    const app = document.querySelector(rootSelector).__vue_app__;
    const store = app.config.globalProperties.$pinia._s.get('workspace');
    if (seedDraft) {
      await store.openFileInNewTab(store.workspace.files.find(file => file.path === '01-基础块与行内.md'));
      store.active.content += '\n\nP2 local unsaved draft';
      window.__p2Workbench = app;
    }
    return {
      sameMount: window.__p2Workbench === app,
      active: store.active.id,
      content: store.active.content,
      documents: store.documents.map(({ id }) => id),
    };
  }, { rootSelector, seedDraft });
}

test('reads real workspace rows in the sandbox and restores tabs and a draft on exit', async ({ page }) => {
  await openDemo(page);
  const before = await captureTabs(page, true);
  const { result } = await beginInstall(page, pkg());
  expect((await result).value).toMatchObject({ ok: true, id: 'test.task-board' });
  await expect(workbench(page)).toBeHidden();
  await expect(page.locator('#app > [data-v-app]')).toHaveAttribute('inert', '');
  await expect(boardView(page).getByRole('heading', { name: '任务看板' })).toBeVisible();
  await expect(boardView(page).getByText('01-基础块与行内.md', { exact: true })).toBeVisible();
  await boardView(page).getByRole('button', { name: '检查消息' }).click();
  await expect(boardView(page).getByText('往返成功', { exact: true })).toBeVisible();
  await expect.poll(async () => (await invoke(page, 'inspect')).rootStack).toEqual(['tano.workbench', 'test.task-board']);
  await page.getByRole('button', { name: '退出并返回工作台' }).click();
  await expect(workbench(page)).toBeVisible();
  expect(await captureTabs(page)).toEqual(before);
});

test('terminates a stuck Worker without replacing a working sandbox view', async ({ page }) => {
  await openDemo(page);
  const original = pkg();
  const first = await beginInstall(page, original);
  expect((await first.result).value).toMatchObject({ ok: true });
  const stuck = await beginInstall(page, {
    ...original, manifest: { ...original.manifest, version: '2.0.0' }, worker: 'while (true) {}',
  });
  expect((await stuck.result).value).toMatchObject({ ok: false, error: expect.stringContaining('heartbeat') });
  await expect(boardView(page).getByRole('heading', { name: '任务看板' })).toBeVisible();
  await page.getByRole('button', { name: '退出并返回工作台' }).click();
  await expect(workbench(page)).toBeVisible();
  const snapshot = await invoke(page, 'inspect');
  expect(snapshot.moduleHistory[0].versions.map(entry => entry.version)).toEqual(['1.0.0']);
});

test('returns staged for a real write RPC with no changes to the demo document', async ({ page }) => {
  await openDemo(page);
  const readStored = () => page.evaluate(async ({ runtimeUrl, rootSelector }) => {
    const app = document.querySelector(rootSelector).__vue_app__;
    return (await import(runtimeUrl)).useWorkbenchRuntime(app.config.globalProperties.$pinia).adapter.read('00-从这里开始.md');
  }, { runtimeUrl, rootSelector });
  const before = await readStored();
  const original = pkg('test.write');
  const { result } = await beginInstall(page, {
    ...original,
    manifest: { ...original.manifest, requires: [...original.manifest.requires, { name: 'workspace.write' }] },
    worker: `
const files = await kernel.capability('workspace.files').list();
const file = files.find(entry => entry.path === '00-从这里开始.md');
const base = await kernel.capability('workspace.files').read(file.id);
const write = await kernel.capability('workspace.write').writeIfMatch(file.id, 'candidate replacement', base.hash);
kernel.ui.post({ files: [], answer: write.reason });
`,
  });
  expect((await result).value).toMatchObject({ ok: true });
  await expect(boardView(page).getByText('staged', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '退出并返回工作台' }).click();
  expect(await readStored()).toEqual(before);
});

test('denies approval without creating a sandbox or changing the live state', async ({ page }) => {
  await openDemo(page);
  const before = await invoke(page, 'inspect');
  const { result } = await beginInstall(page, pkg(), '拒绝');
  expect((await result).value).toMatchObject({ ok: false, phase: 'approval' });
  expect(await invoke(page, 'inspect')).toEqual(before);
  await expect(takeover(page)).toHaveCount(0);
  await expect(workbench(page)).toBeVisible();
});

test('opens a task board through the demo assistant and reports a failed replacement', async ({ page }, testInfo) => {
  await openDemo(page);
  await page.getByRole('button', { name: '打开同页助手', exact: true }).click();
  await page.getByRole('button', { name: '选择助手模型', exact: true }).click();
  await page.getByRole('button', { name: '使用模型 模拟响应', exact: true }).click();
  const ask = async question => {
    await page.getByRole('textbox', { name: '给助手的任务' }).fill(question);
    await page.getByRole('button', { name: '发送给助手', exact: true }).click();
    await expect(dialog(page)).toBeVisible();
  };
  await ask('把这个工作区变成一个任务看板');
  await page.screenshot({ path: testInfo.outputPath('browser-approval.png') });
  await dialog(page).getByRole('button', { name: '批准', exact: true }).click();
  await expect(boardView(page).getByRole('heading', { name: '任务看板' })).toBeVisible();
  await expect(boardView(page).locator('li').first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('browser-takeover.png') });
  await page.getByRole('button', { name: '退出并返回工作台' }).click();
  await expect(page.getByText('任务看板已打开。', { exact: false })).toBeVisible();
  await ask('请故意写一个任务看板错误版本');
  await dialog(page).getByRole('button', { name: '批准', exact: true }).click();
  await expect(page.getByText('Demo candidate activation failed', { exact: false }).last()).toBeVisible();
  await expect(workbench(page)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('browser-rollback.png') });
  const snapshot = await invoke(page, 'inspect');
  expect(snapshot.moduleHistory[0].versions.map(entry => entry.version)).toEqual(['1.0.0']);
});

async function launchIsolatedBrowser(profile) {
  // Manage the process outside Playwright so recovery can restart a hung renderer.
  const portFile = join(profile, 'DevToolsActivePort');
  await mkdir(profile, { recursive: true });
  await rm(portFile, { force: true });
  const processGroup = process.platform !== 'win32';
  const child = spawn(chromium.executablePath(), [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true, detached: processGroup });
  const exited = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  async function stop() {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      if (processGroup) {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      } else {
        try {
          execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 });
        } catch (error) {
          // taskkill can report a disappearing renderer even after closing the browser.
          const stopped = await Promise.race([exited.then(() => true), timeout(1_000).then(() => false)]);
          if (!stopped && !child.kill()) throw error;
        }
      }
    }
    await exited;
  }
  try {
    let port;
    await expect.poll(async () => {
      const contents = await readFile(portFile, 'utf8').catch(() => '');
      [port] = contents.split(/\r?\n/);
      return port;
    }, { timeout: 12_000 }).toMatch(/^\d+$/);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 10_000 });
    return { page: browser.contexts()[0].pages()[0], stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

test('measures a stalled UI in a disposable browser profile and verifies recovery', async ({}, testInfo) => {
  test.setTimeout(90_000);
  const profile = testInfo.outputPath('kernel-ui-profile');
  let browser = await launchIsolatedBrowser(profile);
  try {
    const { page } = browser;
    await openDemo(page);
    const original = pkg('test.ui-stall');
    const staged = await invoke(page, 'stage', {
      ...original, worker: 'kernel.ui.post({ files: [] });', ui: { ...original.ui, source: 'while (true) {}' },
    });
    expect(staged).toMatchObject({ ok: true });
    const result = invoke(page, 'install', staged.draftId).then(value => ({ value }), error => ({ error }));
    const approve = dialog(page).getByRole('button', { name: '批准', exact: true });
    await expect(approve).toBeVisible();
    // Get the dispatch acknowledgement before the candidate starts running.
    await approve.evaluate(button => { setTimeout(() => button.click(), 0); });
    const outcome = await Promise.race([result, timeout(7_000).then(() => null)]);
    let observation;
    if (outcome) {
      expect(outcome.value).toMatchObject({
        ok: false, error: expect.stringMatching(/Sandbox (heartbeat|startup|UI probe) timed out/),
      });
      expect(['activate', 'observe']).toContain(outcome.value.phase);
      await expect(workbench(page)).toBeVisible();
      observation = `Host stayed reachable (${outcome.value.phase}): ${outcome.value.error}`;
    } else {
      const responded = await Promise.race([page.evaluate(() => true), timeout(2_000).then(() => false)]);
      expect(responded).toBe(false);
      await browser.stop();
      browser = await launchIsolatedBrowser(profile);
      const recovered = browser.page;
      await openDemo(recovered);
      await expect(recovered.getByRole('status').filter({ hasText: '已跳过模块「test.ui-stall」' })).toBeVisible();
      await expect(takeover(recovered)).toHaveCount(0);
      observation = 'Host became unresponsive. Reopening the same profile skipped test.ui-stall.';
      await recovered.screenshot({ path: testInfo.outputPath('browser-boot-recovery.png') });
    }
    testInfo.annotations.push({ type: 'UI stall', description: observation });
    console.log(observation);
  } finally {
    await browser.stop();
  }
});

test('boots an approved module from an existing ABI 1 storage record', async ({ page }) => {
  const manifest = { id: 'legacy.counter', version: '1', abi: 1, origin: 'user', domain: 'sandboxed' };
  const pkg = { manifest, worker: 'kernel.log("info", "legacy ready");' };
  const bytes = Buffer.from(JSON.stringify(pkg));
  const stored = { [manifest.id]: [{ pkg, bytes: bytes.length, hash: createHash('sha256').update(bytes).digest('hex'), approvedAt: 1 }] };
  await page.addInitScript(value => {
    if (window.top === window) localStorage.setItem('tano.kernel.modules.v1', JSON.stringify(value));
  }, stored);
  await openDemo(page);
  await expect.poll(async () => (await invoke(page, 'inspect')).modules.find(m => m.manifest.id === 'legacy.counter')?.state).toBe('active');
  await expect(dialog(page)).toHaveCount(0);
});
