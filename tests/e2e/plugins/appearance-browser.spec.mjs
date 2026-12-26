// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { factoryPluginTestUrl as origin, toggleBuiltin } from '../../fixtures/factory-plugin.mjs';

const runtime = '/@fs/' + resolve('packages/workbench/src/runtime.ts').replaceAll('\\', '/');
test.use({ viewport: { width: 1440, height: 940 }, locale: 'zh-CN' });

async function files(page) {
  return page.evaluate(() => {
    const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.workspace.files.map(file => [file.path, file.contentHash]).sort();
  });
}

async function settings(page) {
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.locator('.settings-nav').getByRole('button', { name: /^(界面)?外观$/ }).click();
}

async function contrast(page) {
  return page.evaluate(() => {
    const css = getComputedStyle(document.documentElement);
    const luminance = name => {
      const color = css.getPropertyValue('--' + name).trim();
      if (!color) throw new Error('Missing token ' + name);
      const probe = document.createElement('span');
      probe.style.color = color;
      document.body.append(probe);
      const rgb = getComputedStyle(probe).color.match(/\d+/g).map(Number);
      probe.remove();
      return rgb.reduce((sum, channel, i) => {
        const v = channel / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      }, 0);
    };
    const [a, b] = [luminance('text'), luminance('paper')].sort((x, y) => x - y);
    return (b + 0.05) / (a + 0.05);
  });
}

const modules = [
  ['theme-paper', 'color', 'paper'],
  ['theme-tide', 'color', 'tide'],
  ['theme-contrast', 'color', 'contrast'],
  ['theme-layouts', 'layout', 'paper'],
  ['material-icon-theme', 'icons', 'material'],
  ['vscode-icons', 'icons', 'classic'],
];

for (const [id, kind, key] of modules) test(`factory appearance ${id}`, async ({ page }) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(8000);
  const manifest = JSON.parse(await readFile(resolve('packages/distro-docs/src/plugins', id, 'manifest.json'), 'utf8'));
  const dir = resolve('artifacts/plugins', id);
  await mkdir(dir, { recursive: true });
  const errors = [], messages = [], bundles = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (['warning', 'error'].includes(message.type())) messages.push(message.text().slice(0, 200));
  });
  page.on('request', req => {
    if (req.url().includes('/' + id + '/bundle.tano-plugin.json')) bundles.push(req.url());
  });
  await page.goto(origin);
  await expect(page.locator('.ProseMirror').first()).toBeVisible({ timeout: 20000 });
  expect(new URL(page.url()).origin).toBe(new URL(origin).origin);
  expect(await page.title()).toMatch(/Tano|同页/i);

  await page.evaluate(() => {
    document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace')
      .openPluginsTab({ section: 'plugins' });
  });
  const install = page.locator('[data-autp-id="market-install-' + id + '"]');
  await expect(install).toBeVisible();
  expect(bundles).toEqual([]);
  await page.waitForFunction(() => {
    const store = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    // The demo creates its local identity asynchronously. Include it in the baseline.
    return !store.workspaceLoading.objects && !store.workspaceLoading.plugins &&
      store.objects.some(item => item.object.name === '浏览器模拟');
  });
  const before = await files(page);
  const inspect = await page.evaluate(async ([url, id]) => {
    const pinia = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
    const host = (await import(url)).resolveWorkbenchUiTreeHost(pinia);
    return (await host.inspect({ nodeId: 'market-install-' + id, format: 'json', depth: 2 })).root;
  }, [runtime, id]);
  expect(inspect).toMatchObject({ id: 'market-install-' + id, kind: 'button' });
  await install.focus();
  await install.press('Space');
  await expect(page.locator('[data-plugin-catalog-id="' + id + '"]')).toHaveClass(/is-installed/);
  const shot = name => page.screenshot({ path: resolve(dir, name + '.png'), animations: 'disabled' });
  await shot('market');
  expect(bundles.length).toBeGreaterThan(0);
  await settings(page);
  const value = id + ':' + key;
  const labels = { icons: '文件与目录图标', color: '配色主题', layout: '布局风格', theme: '显示模式' };
  const select = axis => page.getByRole('combobox', { name: labels[axis], exact: true });
  await select(kind).selectOption(value);
  if (kind === 'color') await select('icons').selectOption(value);
  if (kind === 'layout') {
    await select(kind).selectOption(id + ':islands');
    await expect(page.locator('html')).toHaveAttribute('data-layout-theme', id + ':islands');
    await shot('islands');
    await select(kind).selectOption(value);
  }
  const active = async enabled => {
    const expected = enabled ? value : 'builtin:tano';
    if (kind === 'icons') {
      const icons = page.locator('[data-icon-theme="' + value + '"] image');
      if (enabled) await expect(icons.first()).toBeAttached();
      else await expect(icons).toHaveCount(0);
    } else await expect(page.locator('html')).toHaveAttribute('data-' + kind + '-theme', expected);
  };
  await active(true);
  for (const mode of ['light', 'dark', 'system']) {
    await select('theme').selectOption(mode);
    for (const resolved of mode === 'system' ? ['light', 'dark'] : [mode]) {
      await page.emulateMedia({ colorScheme: resolved });
      await expect(page.locator('html')).toHaveAttribute('data-theme', resolved);
      const ratio = await contrast(page);
      console.log(id, mode, resolved, ratio.toFixed(3));
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
    await select(kind).scrollIntoViewIfNeeded();
    await shot(mode);
  }
  await select('theme').selectOption('light');
  await page.keyboard.press('Escape');
  const checkReplacement = await swap(page, manifest, kind);
  await shot('swap');
  await toggleBuiltin(page, expect, id, false, { executable: false });
  await active(false);
  await toggleBuiltin(page, expect, id, true, { executable: false });
  await active(true);
  await checkReplacement();
  expect(await files(page)).toEqual(before);
  await page.reload();
  const migration = page.getByRole('button', { name: '保持停用', exact: true });
  const workbench = page.locator('.app-shell');
  await expect(migration.or(workbench)).toBeVisible({ timeout: 20000 });
  if (await migration.isVisible()) await migration.click();
  await expect(workbench).toBeVisible({ timeout: 20000 });
  await active(true);
  const editor = page.locator('.ProseMirror').first();
  const welcome = page.getByRole('treeitem', { name: '00-从这里开始', exact: true });
  await expect(editor.or(welcome).first()).toBeVisible({ timeout: 20000 });
  if (!(await editor.isVisible())) await welcome.click();
  await expect(editor).toBeVisible({ timeout: 20000 });
  await checkReplacement();
  await shot('document');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
  await shot('mobile');
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  if (messages.length) console.log(id, [...new Set(messages)].slice(0, 4));
  expect(errors).toEqual([]);
});

async function swap(page, manifest, kind) {
  await page.evaluate(async url => {
    const pinia = document.querySelector('#app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
    window.appearanceTurn = (await import(url)).useWorkbenchRuntime(pinia).kernel.harness();
  }, runtime);
  const call = (name, args) => page.evaluate(([name, args]) => window.appearanceTurn.execute(name, args), [name, args]);
  const { id, appearance } = manifest;
  const css = name => page.evaluate(name => getComputedStyle(document.documentElement).getPropertyValue(name).trim(), name);
  const before = kind === 'color' ? appearance.colors[0].light.paper :
    kind === 'layout' ? '760' : appearance.iconRefs[0].label;
  const changed = kind === 'color' ? '#fcdfa1' : kind === 'layout' ? '824' : 'Agent 试用图标';
  async function check() {
    if (kind === 'icons') {
      await settings(page);
      await expect(page.getByRole('combobox', { name: '文件与目录图标' }).locator('option:checked')).toContainText(changed);
      await page.keyboard.press('Escape');
    } else if (kind === 'layout') {
      await expect.poll(() => css('--layout-page-width')).toBe('824px');
    } else {
      await expect.poll(() => css('--paper')).toBe(changed);
    }
  }
  try {
    for (const [version, next] of [[manifest.version, '1.2.0'], ['1.2.0', '1.3.0']]) {
      const broken = version === '1.2.0';
      const { copyId } = await call('kernel_checkout', { id });
      const edit = async (path, oldText, newText) => {
        const file = await call('kernel_read_module_file', { ref: copyId, path });
        expect(file.text).toContain(oldText);
        expect(await call('kernel_edit_module_file', { copyId, path, oldText, newText, baseHash: file.baseHash })).toMatchObject({ ok: true });
      };
      await edit('manifest.json', '"version": "' + version + '"', '"version": "' + next + '"');
      const token = value => kind === 'color' ? '"paper": "' + value + '"' :
        kind === 'layout' ? '"pageWidth": ' + value : '"label": "' + value + '"';
      await edit('manifest.json', token(broken ? changed : before), token(broken ? before : changed));
      if (broken) await edit('worker.js', '// Declarative', 'setTimeout(() => { throw Error("appearance probe"); }, 10); // Declarative');
      const staged = await call('kernel_stage', { copyId });
      expect(staged).toMatchObject({ ok: true });
      const installed = call('kernel_install', { draftId: staged.draftId });
      await page.getByRole('button', { name: '批准', exact: true }).click({ timeout: 6000 });
      const outcome = await installed;
      console.log('swap', outcome);
      expect(outcome).toMatchObject(broken ? { ok: false, phase: 'observe' } : { ok: true, version: next });
      await check();
    }
    return check;
  } finally {
    await page.evaluate(() => window.appearanceTurn.finish(true));
  }
}
