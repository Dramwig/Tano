// SPDX-License-Identifier: Apache-2.0
// Isolated browser profiles, real application import / download and persistence.
// Only file completion order is controlled. No module installs or credentials.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

process.env.VITE_TANO_CHANNEL = 'dev';
const server = await createServer({
  root: 'apps/client', server: { host: '127.0.0.1', port: 43972, strictPort: true, hmr: false, watch: null },
});
await server.listen();
const origin = server.resolvedUrls.local[0];
const browser = await chromium.launch();
const errors = [], outside = [];
const profile = {
  version: 1, distroId: 'tano.document-workbench', suites: ['tano.suite.model-gateway', 'future.suite'],
  modules: { 'tano.plans': false, 'future.enabled': true, 'future.disabled': false },
  home: 'view:future',
};
const delayed = { ...profile, suites: ['tano.suite.writing', 'tano.suite.knowledge'], modules: { 'old.choice': true } };
const file = (data, name = 'choice.json') => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
async function round(data, race) {
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
  try {
    await context.route('**/*', route => {
      if (route.request().url().startsWith(origin)) return route.continue();
      outside.push(route.request().resourceType());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', e => errors.push(e.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const input = page.locator('.composition-backdrop input[type=file]');
    const diff = page.locator('.composition-backdrop .diff');
    await page.goto(origin);
    await page.getByText('导入档案', { exact: true }).click();
    const stored = () => page.evaluate(id => {
      const prefix = 'tano.profiles.v1:' + id + ':';
      return Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith(prefix)).sort()
        .map(k => [k.slice(prefix.length), localStorage.getItem(k)]));
    }, profile.distroId);
    const before = await stored();
    assert.ok(before.current && before['revision:' + before.current]);
    const cancel = async () => {
      await button('取消').click();
      await expect(button('预览并应用')).toBeEnabled();
      assert.deepEqual(await stored(), before);
    };
    if (race) {
      await page.evaluate(() => {
        const original = File.prototype.text;
        File.prototype.text = async function () {
          const text = await original.call(this);
          if (this.name === 'delayed.json') await new Promise(resolve => { window.releaseRead = resolve; });
          return text;
        };
      });
      await input.setInputFiles(file(delayed, 'delayed.json'));
      await page.waitForFunction(() => !!window.releaseRead);
      await expect(button('预览并应用')).toBeDisabled();
    }
    await input.setInputFiles(file(data));
    await expect(diff).toContainText('future.suite');
    if (race) {
      const release = async () => page.evaluate(async () => {
        window.releaseRead();
        delete window.releaseRead;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await release();
      await expect(diff).not.toContainText('old.choice');
      await expect(diff).toContainText('future.suite');
      await input.setInputFiles(file(delayed));
      await expect(diff).toContainText('old.choice');
      await button('单个模块').click();
      const workspace = page.locator('label.module').filter({ hasText: '文件工作区' });
      await expect(workspace).toContainText('写作、知识库');
      await input.setInputFiles(file(profile, 'delayed.json'));
      await expect(button('预览并应用')).toBeDisabled();
      await page.waitForFunction(() => !!window.releaseRead);
      await workspace.locator('select').selectOption('off');
      await expect(button('预览并应用')).toBeEnabled();
      await release();
      await expect(workspace.locator('select')).toHaveValue('off');
      await expect(workspace).toContainText('写作、知识库、手动');
      await button('预览并应用').click();
      const shared = page.getByRole('dialog', { name: '确认组合变更' });
      await expect(shared).toContainText('tano.suite.writing、tano.suite.knowledge');
      await expect(shared).toContainText('手动关 tano.workspace');
      await cancel();
      await input.setInputFiles(file(data));
      await expect(diff).toContainText('future.suite');
    }
    await expect(page.locator('label.module').filter({ hasText: /^首页/ }).locator('select')).toHaveValue('view:future');
    await button('预览并应用').click();
    const dialog = page.getByRole('dialog', { name: '确认组合变更' });
    await expect(dialog).toContainText('future.enabled');
    await expect(dialog).toContainText('view:future');
    await expect(dialog).toContainText('手动开 future.enabled');
    await expect(dialog).toContainText('手动关 tano.plans、future.disabled');
    await cancel();
    await input.setInputFiles(file({ ...delayed, grants: ['test-only'] }));
    await expect(page.locator('.composition-backdrop [role=alert]')).toContainText('已保留导入前的草稿');
    await expect(diff).toContainText('future.suite');
    await expect(diff).not.toContainText('old.choice');
    assert.deepEqual(await stored(), before);
    await expect(button('跳过')).toBeVisible();
    await button('预览并应用').click();
    await button('确认应用').click();
    // The requested home is unavailable. The product must open the module
    // center after commit and on reload. A transient unmount is not readiness.
    const center = page.getByRole('heading', { name: '套件与模块', exact: true });
    await expect(center).toBeVisible();
    await expect(button('关闭')).toBeEnabled();
    await expect(diff).toContainText('future.suite');
    const committed = await stored();
    assert.notEqual(committed.current, before.current);
    const doc = JSON.parse(committed['revision:' + committed.current]);
    assert.equal(doc.previousHash, before.current);
    assert.deepEqual(doc.profiles.find(p => p.id === doc.currentId).selection, data);
    await page.reload();
    await expect(center).toBeVisible();
    await expect(button('关闭')).toBeEnabled();
    await page.getByText('切换与管理档案', { exact: true }).click();
    await page.getByText('导入档案', { exact: true }).click();
    await input.setInputFiles(file({ ...delayed, grants: ['local-test'] }));
    await expect(page.locator('.composition-backdrop [role=alert]')).toBeVisible();
    await expect(diff).toContainText('future.suite');
    assert.deepEqual(await stored(), committed);
    const download = page.waitForEvent('download');
    await button('导出选择').click();
    const saved = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    assert.deepEqual(saved, profile);
    return saved;
  } finally { await context.close(); }
}
try {
  const first = await round(profile, true);
  const second = await round(first, false);
  assert.deepEqual(second, first);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ contexts: 2, reloads: 2, downloads: 2, selection: second, outside, errors }));
} finally {
  await browser.close();
  await server.close();
}
