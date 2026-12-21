// SPDX-License-Identifier: Apache-2.0
// Isolated Chromium. Vite exposes the live contribution registry only in
// this test build. No replacement storage, module manager or settings API.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

import { inspectSettings, inspectMirror } from './retention-fields.mjs';

const standalone = process.argv.includes('--standalone');
const seed = randomUUID();
const profile = await mkdtemp(join(tmpdir(), 'tano-retain-'));
process.env.VITE_TANO_CHANNEL = 'dev';
const server = await createServer({
  root: 'apps/client',
  server: { host:'127.0.0.1', port:43968, strictPort:true, hmr:false, watch:null },
  plugins: [{
    name: 'inspect-setting-fields',
    enforce: 'pre',
    transform(code,id) {
      // Exercise the actual standalone registry without injecting a parent service.
      if (standalone && id.endsWith('/packages/workbench/src/settings/components/SettingsPanel.vue')) {
        const start = code.indexOf('const workbenchService: SettingsService');
        const end = code.indexOf('const ownsService', start);
        assert.ok(start > 0 && end > start);
        assert.ok(code.includes('const settingsRegistry = settingsService.registry;'));
        return (code.slice(0,start) + 'const workbenchService = undefined;\n' + code.slice(end))
          .replace('const settingsRegistry = settingsService.registry;', `
            if (ownsService) window.__standalone = settingsService;
            const settingsRegistry = settingsService.registry;`);
      }
      if (id.endsWith('/packages/distro-docs/src/composables/use-workbench-settings.ts')) {
        const line = 'const unregisterSettingsService = activePinia';
        assert.ok(code.includes(line));
        return code.replace(line, `
          window.__openSettings = openSettings;
          window.__readAfterRefresh = () => {
            const fields = window.__settingFields().filter(f => f.key.startsWith('plugin.'));
            store.installedPlugins = [...store.installedPlugins];
            return fields.map(f => ({key:f.key, value:settingsService.get(f.key)}));
          };
        ` + line);
      }
      if (id.endsWith('/packages/workbench/src/shell/contributions/registry.ts')) {
        const line = 'registries.set(pinia, registry);';
        assert.ok(code.includes(line));
        return code.replace(line, line + `
          window.__settingFields = () => registry.entries('settings').filter(field =>
            ['typeset','kanban','zotero-citations','periodic-notes','daily-report'].some(id =>
              field.key.startsWith('plugin.' + id + '.')));
        `);
      }
    },
  }],
});
await server.listen();
const origin = server.resolvedUrls.local[0];
const outside = [], errors = [];

async function run(restart) {
  const context = await chromium.launchPersistentContext(profile, {locale:'zh-CN', serviceWorkers:'block'});
  try {
    await context.route('**/*', route => {
      if (route.request().url().startsWith(origin)) return route.continue();
      outside.push(route.request().resourceType());
      return route.abort();
    });
    const page = context.pages()[0];
    page.on('pageerror', error => errors.push(error.message));
    if (!restart) await page.addInitScript(() => {
      if (window !== window.top || localStorage.getItem('tano.kernel.modules.v1')) return;
      localStorage.setItem('tano.distro.trusted-modules.v1', JSON.stringify({'tano.execution':false,'tano.plans':true,'tano.assistant':true}));
      localStorage.setItem('tano.kernel.modules.v1', JSON.stringify({
        $factoryDefaults:[], $disabledSeeds:['tano.editor.chinese-input','tano.folder-home'],
      }));
    });
    await page.goto(origin);
    await inspectSettings(page, restart, seed);
    await inspectMirror(page, restart);
    if (!standalone) return;
    await page.evaluate(() => window.__openSettings());
    await page.waitForFunction(()=>window.__standalone, null,{timeout:8000});
    const result = await page.evaluate(()=>{
      const expected = window.__settingFields().map(f=>({key:f.key,value:f.backing.get()}));
      window.__readAfterRefresh();
      const actual = expected.map(({key})=>({key,value:window.__standalone.get(key)}));
      return {expected,actual};
    });
    assert.equal(result.expected.length,45);
    assert.deepEqual(result.actual,result.expected);
    console.log(JSON.stringify({standalone:45,reopened:restart}));
  } finally {
    await context.close();
  }
}
try {
  await run(false);
  await run(true);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({outside,errors}));
} finally {
  await server.close();
}
