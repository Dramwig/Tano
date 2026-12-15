import { readFileSync } from 'node:fs';
// SPDX-License-Identifier: Apache-2.0
import { resolve } from 'node:path';

export async function toggleBuiltin(page, expect, id, enabled) {
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openPluginsTab({ section: 'plugins' });
  });
  const toggle = page.locator(`[aria-label="内置插件"] [data-autp-id="market-builtin-toggle-${id}"]`);
  await expect(toggle).toHaveAttribute('aria-checked', String(!enabled));
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(enabled));
  if (enabled) {
    await page.evaluate(async id => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      const plugin = store.installedPlugins.find(p => p.manifest.id === id);
      if (!plugin.authorized) await store.authorizePlugin(id, plugin.rule.integrity, store.workspace.id);
    }, id);
  }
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

export async function reloadBuiltin(page, expect, id) {
  const snapshot = () => page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    // Include any pending browser-demo identity writes before comparing both sides.
    await store.refresh();
    return { files: store.workspace.files.map(f => [f.path, f.contentHash]), objects: store.objects.map(o => o.object) };
  });
  const before = await snapshot();
  await toggleBuiltin(page, expect, id, false);
  expect(await snapshot()).toEqual(before);
  await toggleBuiltin(page, expect, id, true);
  expect(await snapshot()).toEqual(before);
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
