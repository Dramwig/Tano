// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const factoryPluginTestUrl = process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845/?distro=factory';

async function openFactoryMarket(page) {
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.openPluginsTab({ section: 'plugins' });
  });
}

export async function toggleBuiltin(page, expect, id, enabled, { executable = true } = {}) {
  await openFactoryMarket(page);
  const card = page.locator('[data-plugin-catalog-id="' + id + '"]');
  const install = card.locator('[data-autp-id="market-install-' + id + '"]');
  if (enabled) {
    await expect(install).toBeVisible();
    await install.click();
    await expect(card).toHaveClass(/is-installed/);
  } else {
    await card.locator('.entry-main').click();
    await page.locator('.plugin-detail-page').getByRole('button', { name: '停用插件', exact: true }).click();
    await openFactoryMarket(page);
    await expect(install).toBeVisible();
  }
  if (enabled) {
    await expect.poll(() => page.evaluate(id => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      const plugin = store.installedPlugins.find(p => p.manifest.id === id);
      return plugin?.factory && plugin.authorized;
    }, id)).toBe(true);
  }
  if (!executable) return;
  await expect.poll(() => page.evaluate(id => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.pluginRuntime.find(r => r.id === id)?.status ?? 'unloaded';
  }, id)).toMatch(enabled ? /^(idle|running)$/ : /^unloaded$/);
}

export async function inspectPlugin(page, expect, label) {
  await expect.poll(() => page.evaluate(async ({ url, label }) => {
    const pinia = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia;
    const host = (await import(url)).resolveWorkbenchUiTreeHost(pinia);
    const { matches } = await host.query({ labelContains: label });
    const node = matches.find(item => /:c?pv:/.test(item.id));
    return node && JSON.stringify(await host.inspect({ nodeId: node.id, format: 'json' }));
  }, { url: '/@fs/' + resolve('packages/workbench/src/runtime.ts').replaceAll('\\', '/'), label })).toContain(label);
}

export function workspaceSnapshot(page) {
  return page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.refresh();
    return { files: store.workspace.files.map(f => [f.path, f.contentHash]), objects: store.objects.map(o => o.object) };
  });
}

export async function reloadBuiltin(page, expect, id) {
  const before = await workspaceSnapshot(page);
  await toggleBuiltin(page, expect, id, false);
  expect(await workspaceSnapshot(page)).toEqual(before);
  await toggleBuiltin(page, expect, id, true);
  expect(await workspaceSnapshot(page)).toEqual(before);
}

export async function captureThemes(page, id, ready) {
  const paper = JSON.parse(readFileSync('examples/plugins/theme-paper/manifest.json', 'utf8')).appearance.colors[0];
  for (const mode of ['light', 'dark', 'paper']) {
    await page.evaluate(async ({ url, mode, paper }) => {
      const theme = await import(url);
      theme.applyAppearance(mode === 'paper' ? paper : undefined, undefined, undefined, mode === 'dark' ? 'dark' : 'light');
    }, { mode, paper, url: '/@fs/' + resolve('packages/workbench/src/appearance/theme.ts').replaceAll('\\', '/') });
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await ready?.();
    await page.screenshot({ path: 'artifacts/plugins/' + id + '/' + mode + '.png', animations: 'disabled' });
  }
}
