// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { pomodoroId, pomodoroPackage, pomodoroPrompt } from './sandbox-contributions-fixture.mjs';

const base = 'http://127.0.0.1:43845';
const approval = page => page.getByRole('dialog', { name: '批准运行沙箱模块', exact: true });
const overlay = page => page.locator('[data-sandbox-tab-overlay]');
const timer = page => overlay(page).locator('iframe').contentFrame().locator('iframe').contentFrame();
const timerTab = page => page.getByRole('tab', { name: '番茄钟', exact: true });
const modelUrl = '/@fs/' + fileURLToPath(new URL('./sandbox-contributions-fixture.mjs', import.meta.url)).replaceAll('\\', '/');

async function prepare(page) {
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem('tano.preference.locale', 'zh-CN');
  });
  await page.route('**/kernel-host/kernel/client-kernel.ts*', async route => {
    const response = await route.fetch();
    const script = await response.text();
    const body = script.replace(
      /const\s*\{\s*inspect,\s*inspectSummary,/s,
      'window.p4SandboxKernel = kernel; const { inspect, inspectSummary,',
    );
    if (body === script) throw new Error('client-kernel.ts 注入点未匹配，请同步更新 window.p4SandboxKernel 的 e2e 钩子');
    await route.fulfill({ response, body });
  });
  await page.route('**/packages/distro-docs/src/shell/use-workbench.ts*', async route => {
    const response = await route.fetch();
    const script = await response.text();
    const body = script.replace('const tabsEnabled = native && !mobile;', 'const tabsEnabled = !mobile;');
    expect(body).not.toBe(script);
    await route.fulfill({ response, body });
  });
  await page.route(url => url.pathname.endsWith('/kernel/demo.ts'), async route => {
    const response = await route.fetch();
    const source = await response.text();
    const renamed = source.replace('export function demoKernelFrame(', 'function originalDemoKernelFrame(');
    expect(renamed).not.toBe(source);
    await route.fulfill({ response, body: renamed + `
import { pomodoroModelFrame } from ${JSON.stringify(modelUrl)};
export function demoKernelFrame(request, question, english) {
  return pomodoroModelFrame(request, question) ?? originalDemoKernelFrame(request, question, english);
}` });
  });
  await page.goto(base);
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
}

async function install(page, pkg) {
  const stage = await page.evaluate(pkg => window.p4SandboxKernel.stage(pkg), pkg);
  expect(stage, JSON.stringify(stage)).toMatchObject({ ok: true });
  const installing = page.evaluate(draftId => window.p4SandboxKernel.install(draftId), stage.draftId);
  await approve(page);
  return installing;
}

async function approve(page) {
  await expect(approval(page).getByRole('list', { name: '工作台贡献' }).getByRole('listitem'))
    .toHaveText(['添加标签页「番茄钟」', '添加命令「开始」', '添加命令「暂停」']);
  await approval(page).getByRole('button', { name: '批准', exact: true }).click();
}

async function command(page, title) {
  // If focus is inside the iframe, bring it back without switching tabs.
  await page.locator('.workspace-view-tabs').first().focus();
  await page.keyboard.press('ControlOrMeta+Shift+P');
  const palette = page.getByRole('dialog', { name: '命令中心', exact: true });
  await palette.getByRole('combobox', { name: '搜索命令' }).fill(title);
  await palette.getByRole('option').filter({ hasText: title }).click();
}

test('keeps a contributed timer alive, replaces it in place and withdraws its entries', async ({ page }) => {
  test.setTimeout(90_000);
  await prepare(page);
  await page.getByRole('button', { name: '打开同页助手', exact: true }).click();
  await page.getByRole('button', { name: '选择助手模型', exact: true }).click();
  await page.getByRole('button', { name: '使用模型 模拟响应', exact: true }).click();
  await page.getByRole('textbox', { name: '给助手的任务' }).fill(pomodoroPrompt);
  await page.getByRole('button', { name: '发送给助手', exact: true }).click();
  await approve(page);
  await expect(page.getByText('P4 番茄钟已安装。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '收起助手', exact: true }).click();
  await expect(timerTab(page)).toHaveCount(0);
  await expect(overlay(page)).toHaveAttribute('inert', '');
  const entry = page.getByRole('tab', { name: '打开 番茄钟', exact: true });
  await entry.click();
  await expect(timerTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(timer(page).getByRole('heading', { name: '番茄钟 v1' })).toBeVisible();
  await expect(timer(page).locator('#status')).toHaveText('已暂停');
  const loaded = await timer(page).locator('#load').textContent();
  await command(page, pomodoroId + '：开始');
  await expect(timer(page).locator('#status')).toHaveText('运行中');
  await expect.poll(async () => Number(await timer(page).locator('#ticks').textContent())).toBeGreaterThan(0);
  await command(page, pomodoroId + '：暂停');
  await expect(timer(page).locator('#status')).toHaveText('已暂停');
  const ticks = await timer(page).locator('#ticks').textContent();
  await timerTab(page).hover();
  await page.getByRole('button', { name: '关闭 番茄钟', exact: true }).click();
  await expect(timerTab(page)).toHaveCount(0);
  await expect(overlay(page)).toHaveAttribute('inert', '');
  await command(page, '打开 番茄钟');
  await expect(timer(page).locator('#load')).toHaveText(loaded);
  await expect(timer(page).locator('#ticks')).toHaveText(ticks);

  const otherTab = page.locator('.desktop-tab-switch').filter({ hasText: '00-从这里开始' }).first();
  await otherTab.click();
  await expect(overlay(page)).toHaveAttribute('inert', '');
  await timerTab(page).click();
  await expect(timer(page).locator('#load')).toHaveText(loaded);
  await expect(timer(page).locator('#ticks')).toHaveText(ticks);

  const tabId = await page.evaluate(() => {
    const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const id = store.activeId;
    store.moveTabToWindow(id, 'main', { paneId: store.activePaneId, side: 'right' });
    return id;
  });
  await expect(page.locator('.workspace-pane:visible')).toHaveCount(2);
  await expect(timer(page).locator('#load')).toHaveText(loaded);
  await expect(timer(page).locator('#ticks')).toHaveText(ticks);
  const sidebar = page.locator('aside.sidebar');
  await expect(sidebar).toBeVisible();
  await command(page, '收起侧栏');
  await expect(sidebar).toBeHidden();
  await expect(timer(page).locator('#load')).toHaveText(loaded);
  await expect(timer(page).locator('#ticks')).toHaveText(ticks);

  const bad = await page.evaluate(pkg => window.p4SandboxKernel.stage(pkg), pomodoroPackage('2', { icon: 'InvalidIcon' }));
  expect(bad).toMatchObject({ ok: false, phase: 'stage' });
  await expect(approval(page)).toHaveCount(0);

  const failed = await install(page, pomodoroPackage('2', { empty: true }));
  expect(failed).toMatchObject({ ok: false, phase: 'observe' });
  await expect(timer(page).locator('#load')).toHaveText(loaded);
  await expect(timerTab(page)).toHaveAttribute('aria-selected', 'true');
  expect(await install(page, pomodoroPackage('3'))).toMatchObject({ ok: true, version: '3' });
  await expect(timer(page).getByRole('heading', { name: '番茄钟 v3' })).toBeVisible();
  const active = await page.evaluate(() =>
    document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace').activeId,
  );
  expect(active).toBe(tabId);
  await page.evaluate(id => window.p4SandboxKernel.unload(id), pomodoroId);
  await expect(overlay(page)).toHaveCount(0);
  await expect(timerTab(page)).toHaveCount(0);
  await expect(entry).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+P');
  const palette = page.getByRole('dialog', { name: '命令中心', exact: true });
  await palette.getByRole('combobox', { name: '搜索命令' }).fill(pomodoroId);
  await expect(palette.getByRole('option')).toHaveCount(0);
  const bindings = await page.evaluate(() => window.p4SandboxKernel.inspect().bindings);
  expect(bindings.filter(({ moduleId }) => moduleId === pomodoroId)).toEqual([]);
});
