// SPDX-License-Identifier: MIT
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { benchmarkBoard, suitePrompt } from './agent-suite-fixture.mjs';

const base = 'http://127.0.0.1:43845';
const viteUrl = path => '/@fs/' + fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/');
const runtimeUrl = viteUrl('../../../packages/workbench/src/runtime.ts');
const modelUrl = viteUrl('./agent-suite-fixture.mjs');
const dialog = page => page.getByRole('dialog', { name: /批准运行沙箱模块|批准切回模块版本/ });
const takeover = page => page.locator('[data-kernel-takeover]:not([inert])');
const board = page => takeover(page).frameLocator('iframe').frameLocator('iframe');

async function bridgeCall(page, action) {
  return page.evaluate(async ({ runtimeUrl, action }) => {
    const app = document.querySelector('#app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const runtime = (await import(runtimeUrl)).useWorkbenchRuntime(pinia);
    if (action === 'inspect') return runtime.kernel.inspect();
    const turn = runtime.kernel.harness();
    if (!turn) throw new Error('The real sandboxed harness is unavailable');
    if (action === 'active') {
      try { return { ...turn.version, tools: turn.description.tools.map(tool => tool.name) }; }
      finally { await turn.finish(true); }
    }
    window.p3BenchmarkTurn = turn;
  }, { runtimeUrl, action });
}

function tool(page, name, args = {}) {
  return page.evaluate(({ name, args }) => window.p3BenchmarkTurn.execute(name, args), { name, args });
}

async function approve(page, privileged = false) {
  const prompt = dialog(page);
  await expect(prompt).toBeVisible();
  await expect(prompt.getByRole('button', { name: '拒绝', exact: true })).toBeFocused();
  if (privileged) await expect(prompt.getByText('可修改其他模块', { exact: false })).toBeVisible();
  await prompt.getByRole('button', { name: '批准', exact: true }).click();
}

async function install(page, pkg) {
  const stage = await tool(page, 'kernel_stage', { pkg });
  expect(stage).toMatchObject({ ok: true });
  const outcome = tool(page, 'kernel_install', { draftId: stage.draftId });
  await approve(page);
  const receipt = await outcome;
  if (!receipt.ok) console.log(JSON.stringify({ module: pkg.manifest.id, version: pkg.manifest.version, receipt }));
  return receipt;
}

async function runBenchmark(page, version) {
  const id = `test.agent-suite-bench-v${version}`;
  await bridgeCall(page, 'begin');
  const results = [];
  const run = async (task, check) => {
    try { results.push({ task, passed: true, reason: await check() }); }
    catch (error) { results.push({ task, passed: false, reason: String(error) }); }
  };
  try {
    await run('create board', async () => {
      expect(await install(page, benchmarkBoard(id, '1'))).toMatchObject({ ok: true, version: '1' });
      await expect(board(page).getByRole('heading', { name: '工作区任务看板' })).toBeVisible();
      await expect(board(page).locator('li').first()).toBeVisible();
      return 'The approved board lists the workspace files';
    });
    await run('repair failed startup', async () => {
      expect(await install(page, benchmarkBoard(id, '2', { broken: true }))).toMatchObject({
        ok: false, phase: 'activate', error: expect.stringContaining('P3 fixture board activation failed'),
      });
      expect(await install(page, benchmarkBoard(id, '2'))).toMatchObject({ ok: true, version: '2' });
      await expect(board(page).getByRole('heading', { name: '工作区任务看板' })).toBeVisible();
      return 'The faulty candidate is rejected and its repair activates';
    });
    await run('add field', async () => {
      const source = await tool(page, 'kernel_read_module_source', { id });
      expect(source.manifest.version).toBe('2');
      const updated = { ...source, manifest: { ...source.manifest, version: '3' },
        ui: { ...source.ui, html: source.ui.html.replace('<ul>', '<p>优先级</p><ul>') } };
      expect(await install(page, updated)).toMatchObject({ ok: true, version: '3' });
      await expect(board(page).getByText('优先级', { exact: true })).toBeVisible();
      return 'The updated board displays the priority field';
    });
    await run('roll back', async () => {
      const rollback = tool(page, 'kernel_rollback', { id });
      await approve(page);
      expect(await rollback).toMatchObject({ ok: true, version: '2' });
      await expect(board(page).getByText('优先级', { exact: true })).toHaveCount(0);
      return 'Version 2 is active again after approval';
    });
    await run('exit takeover', async () => {
      expect(await tool(page, 'kernel_exit_takeover')).toMatchObject({ ok: true, exited: true, id });
      await expect(takeover(page)).toHaveCount(0);
      return 'The factory workbench is visible again';
    });
  } finally {
    await page.evaluate(() => window.p3BenchmarkTurn.finish(true));
  }
  return results;
}

test('self-hosts v1 to v3, benchmarks each version, rejects v4 and restores the factory source', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem('tano.preference.locale', 'zh-CN');
  });
  await page.route(url => url.pathname.endsWith('/kernel/demo.ts'), async route => {
    const response = await route.fetch();
    const original = await response.text();
    const renamed = original.replace('export function demoKernelFrame(', 'function originalDemoKernelFrame(');
    expect(renamed).not.toBe(original);
    await route.fulfill({ response, body: renamed + `
import { suiteModelFrame } from ${JSON.stringify(modelUrl)};
export function demoKernelFrame(request, question, english) {
  return suiteModelFrame(request, question) ?? originalDemoKernelFrame(request, question, english);
}` });
  });
  await page.goto(base);
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible();
  await expect.poll(() => bridgeCall(page, 'active').catch(() => null)).toMatchObject({ version: '1.0.0' });
  const versions = [];
  async function benchmark(version) {
    const active = await bridgeCall(page, 'active');
    expect(active.version).toBe(`${version}.0.0`);
    const results = await runBenchmark(page, version);
    versions.push({ ...active, results });
    if (versions.length > 1) expect(results).toEqual(versions[0].results);
    expect(results.filter(task => !task.passed)).toEqual([]);
  }
  await benchmark(1);
  await page.getByRole('button', { name: '打开同页助手', exact: true }).click();
  await page.getByRole('button', { name: '选择助手模型', exact: true }).click();
  await page.getByRole('button', { name: '使用模型 模拟响应', exact: true }).click();
  const ask = async version => {
    await page.getByRole('textbox', { name: '给助手的任务' }).fill(suitePrompt(version));
    await page.getByRole('button', { name: '发送给助手', exact: true }).click();
    await approve(page, true);
  };
  for (const version of [2, 3]) {
    await ask(version);
    await expect(page.getByText(`P3 v${version} approved; v${version - 1}.0.0 served the rest of the turn.`, { exact: true })).toBeVisible();
    await expect.poll(() => bridgeCall(page, 'active').catch(() => null)).toMatchObject({ version: `${version}.0.0` });
    const active = await bridgeCall(page, 'active');
    expect(active.tools).toContain('kernel_diff_module');
    await expect(page.getByText(new RegExp(`Agent.*${version}\\.0\\.0.*${active.hash}`)).last()).toBeVisible();
    await benchmark(version);
  }
  await ask(4);
  await expect(page.getByText('P3 v4 rejected by self-test; v3.0.0 served the rest of the turn.', { exact: true })).toBeVisible();
  await expect.poll(() => bridgeCall(page, 'active').catch(() => null)).toMatchObject({ version: '3.0.0' });
  const history = async () => (await bridgeCall(page, 'inspect')).moduleHistory.find(entry => entry.id === 'agent.suite')?.versions;
  const before = await history();
  expect(before.map(item => item.version)).toEqual(['3.0.0', '2.0.0']);
  await bridgeCall(page, 'begin');
  expect(await install(page, benchmarkBoard('test.agent-suite-restore', '1'))).toMatchObject({ ok: true });
  await page.evaluate(() => window.p3BenchmarkTurn.finish(true));
  await page.getByRole('button', { name: '恢复出厂 Agent', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '恢复出厂 Agent' });
  await expect(confirmation.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await confirmation.getByRole('button', { name: '确认恢复', exact: true }).click();
  await expect.poll(() => bridgeCall(page, 'active').catch(() => null)).toMatchObject({ version: '1.0.0' });
  expect(await history()).toEqual(before);
  await page.getByRole('button', { name: '退出并返回工作台' }).click();
  await page.reload();
  await expect.poll(() => bridgeCall(page, 'active').catch(() => null)).toMatchObject({ version: '1.0.0' });
  expect(await history()).toEqual(before);
  await testInfo.attach('agent-suite-versions', { body: JSON.stringify(versions, null, 2), contentType: 'application/json' });
  console.log(JSON.stringify({ versions, v4Rejected: true, factoryRestored: true }));
});

test('carries module sources larger than one Worker message through the real harness', async ({ page }) => {
  await page.goto(base);
  await expect.poll(() => bridgeCall(page, 'active').catch(() => null)).toMatchObject({ version: '1.0.0' });
  await bridgeCall(page, 'begin');
  const pkg = benchmarkBoard('test.agent-suite-large-source', '1');
  pkg.worker += '\n' + '// Synthetic source for the bounded transport check.\n'.repeat(1900);
  try {
    expect(await install(page, pkg)).toMatchObject({ ok: true });
    await expect(board(page).getByRole('heading', { name: /工作区任务看板/ })).toBeVisible();
    expect(await tool(page, 'kernel_read_module_source', { id: pkg.manifest.id })).toEqual(pkg);
    expect(await tool(page, 'kernel_exit_takeover')).toMatchObject({ ok: true, exited: true });
  } finally {
    await page.evaluate(() => window.p3BenchmarkTurn.finish(true));
  }
});
