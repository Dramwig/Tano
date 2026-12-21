// SPDX-License-Identifier: Apache-2.0
// ADR 0005 C0. Only the temporary production bundle includes the measurements.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../../apps/client/', import.meta.url));
const outDir = await mkdtemp(path.join(tmpdir(), 'tano-c0-'));
const probes = {
  '/workbench/src/plugins/host.ts': [
    ["await instance.call(tanoPluginDispatchCapability(pluginId), 'activate', [], 15000);",
      `performance.mark('c0:sdkBegin:' + pluginId); $& performance.mark('c0:sdkEnd:' + pluginId);`],
  ],
  '/kernel/src/sandbox/activation.ts': [
    ['const sandbox = executor.start(pkg, {', `performance.mark('c0:executor:' + pkg.manifest.id); $&`],
    ['instance.terminate();', `performance.mark('c0:terminate:' + pkg.manifest.id); $&`],
  ],
  '/workbench/src/kernel-host/factory/modules.ts': [
    ['manifestVersion = manifest.version;', `
      for (const entry of manifest.modules) performance.mark('c0:catalog:' + entry.id);
      manifestVersion = manifest.version;`],
    ['for (const entry of resolved) {', `for (const entry of resolved) {
      performance.mark('c0:eligible:' + entry.id);`],
    ['enabledTargets.push(target);', `performance.mark('c0:enabled:' + target.entry.id);
      enabledTargets.push(target);`],
    ['memoizeDefinitionLoader(loader)', 'memoizeDefinitionLoader(loader, entry.id)'],
    ['memoizeDefinitionLoader(loader: () => Promise<FactoryContributionDefinition>)',
      'memoizeDefinitionLoader(loader: () => Promise<FactoryContributionDefinition>, id: string)'],
    ['cached ??= loader().catch', `if (!cached) performance.mark('c0:fetch:' + id);
      cached ??= loader().then(value => {
        performance.mark('c0:loaded:' + id);
        return value;
      }).catch`],
  ],
  '/workbench/src/kernel-host/factory/sandbox-loader.ts': [
    ['const raw = unwrapDefaultExport(await options.loadBundle());',
      `performance.mark('c0:fetch:' + options.id);
      const raw = unwrapDefaultExport(await options.loadBundle());`],
    ['locked = digest;', `locked = digest; performance.mark('c0:loaded:' + options.id);`],
    ['const raw = await options.loadPackage();',
      `performance.mark('c0:fetch:' + options.id);
       const raw = await options.loadPackage();`],
  ],
  '/kernel/src/kernel.ts': [
    ['function register(module: LoadableModule, manifest: ModuleManifest, hash?: string): ModuleRecord {',
      `$& performance.mark('c0:register:' + manifest.id);`],
    ['function markActive(record: ModuleRecord) {', `$& performance.mark('c0:active:' + record.scope.manifest.id);`],
    ['await module.activate(context);', `performance.mark('c0:begin:' + id); $& performance.mark('c0:end:' + id);`],
    ["phase = 'activate';", `$& performance.mark('c0:begin:' + id);`],
    ["phase = 'migrate';", `performance.mark('c0:end:' + id); $&`],
  ],
};
const seen = new Set();
await build({
  root, logLevel: 'error', build: { outDir },
  plugins: [{
    name: 'c0-activation-marks', enforce: 'pre',
    transform(source, id) {
      const suffix = Object.keys(probes).find(key => id.endsWith(key));
      if (!suffix) return;
      seen.add(suffix);
      for (const [from, to] of probes[suffix]) {
        if (!source.includes(from)) throw new Error(`Probe drift in ${id}: ${from}`);
        source = source.replaceAll(from, to);
      }
      return source;
    },
  }],
});
if (seen.size !== Object.keys(probes).length) throw new Error('Missing probes');
console.error(outDir);
if (process.argv.includes('--build-only')) process.exit(0);
const server = await preview({ root, logLevel: 'error', build: { outDir }, preview: { port: 0, host: '127.0.0.1' } });
try {
  const browser = await chromium.launch();
  try {
    const samples = [];
    for (let i = 0; i <= 11; i++) {
      const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });
      const page = await context.newPage();
      await page.goto(server.resolvedUrls.local[0]);
      await page.locator('.ProseMirror, .cm-content').first().waitFor({ state: 'visible' });
      await page.waitForTimeout(4000);
      const marks = await page.evaluate(() => performance.getEntriesByType('mark')
        .filter(mark => mark.name.startsWith('c0:')).map(mark => [mark.name, Number(mark.startTime.toFixed(3))]));
      if (!marks.some(([name]) => name === 'c0:active:tano.workspace')) throw new Error('No active workspace');
      if (i) samples.push({ marks, workers: page.workers().length });
      await context.close();
    }
    console.log(JSON.stringify({ browser: browser.version(), samples }));
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
