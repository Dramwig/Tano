// SPDX-License-Identifier: Apache-2.0
// Browser cold-start benchmark for the ADR 0002 D5 gate (median regression <= 10%).
//
// Usage:
//   node scripts/bench/benchmark-cold-start.mjs [--dist <dir>] [--runs 11] [--label head]
//
// Builds nothing by itself: pass a production bundle produced by
// `npx vite build --outDir <dir>` in apps/client (default: apps/client/dist).
// Each run opens a fresh browser context, so caches and storage start empty.
// The first run is discarded as an OS file-cache warm-up.
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const dist = path.resolve(option('dist', path.join(root, 'apps/client/dist')));
const runs = Number(option('runs', 11));
const label = option('label', path.basename(dist));

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function serve(directory) {
  const port = await freePort();
  const preview = spawn(
    process.execPath,
    [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--outDir', directory, '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    { cwd: path.join(root, 'apps/client'), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const url = `http://127.0.0.1:${port}`;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('vite preview did not start')), 30000);
    const onData = (chunk) => {
      if (String(chunk).includes(String(port))) {
        clearTimeout(timer);
        resolve();
      }
    };
    preview.stdout.on('data', onData);
    preview.stderr.on('data', onData);
    preview.once('exit', (code) => reject(new Error(`vite preview exited with ${code}`)));
  });

  return { preview, url, directory, editorTimes: [], workspaceTimes: [] };
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const browser = await chromium.launch();
const profile = option('profile', '');
if (profile && !['writing', 'blank'].includes(profile)) throw new Error('Unknown benchmark profile');

// Persist only the product selection and the factory seed choices confirmed in
// this same isolated benchmark. Demo files and sessions must start empty.
async function onboard(url) {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });
  const button = name => page.getByRole('button', { name, exact: true });
  try {
    await page.goto(url);
    if (profile === 'writing') await page.locator('.cards button').first().click();
    await button(profile === 'writing' ? '预览并应用' : '跳过').click();
    await button('确认应用').click();
    if (profile === 'writing') await button('批准').click();
    await page.locator('.composition-backdrop').waitFor({ state: 'detached' });
    const state = await page.context().storageState();
    for (const origin of state.origins) {
      origin.localStorage = origin.localStorage.filter(item =>
        item.name.startsWith('tano.profiles.v1:') || item.name === 'tano.kernel.modules.v1');
    }
    return state;
  } finally { await page.context().close(); }
}
// Repeat --compare <dist> for alternating, same-browser measurements.
const servers = [];
try {
  for (const directory of [dist, ...args.flatMap((arg, i) => arg === '--compare' ? [path.resolve(args[i + 1])] : [])]) {
    const server = await serve(directory);
    servers.push(server);
    if (profile && directory === dist) server.storageState = await onboard(server.url);
  }
  for (let i = 0; i <= runs; i++) {
    for (const { url, workspaceTimes, editorTimes, storageState } of servers) {
      const context = await browser.newContext({ storageState, locale: 'zh-CN', viewport: { width: 1440, height: 940 } });
      const page = await context.newPage();
      const start = performance.now();
      await page.goto(url);
      if (profile === 'blank') {
        await page.locator('.composition-home').waitFor({ state: 'visible' });
        if (i > 0) editorTimes.push(Math.round(performance.now() - start));
        if (await page.locator('.ProseMirror').count() ||
            await page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('/MarkdownEditor')))) {
          throw new Error('Blank profile unexpectedly requested the editor');
        }
        await context.close();
        continue;
      }
      await page.waitForFunction(
        () => {
          const store = document
            .querySelector('#app[data-v-app], #app > [data-v-app]')
            ?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace');
          return Boolean(
            store?.workspace &&
              store.workspace.files?.length > 0 &&
              !store.workspaceLoading?.objects &&
              !store.workspaceLoading?.plugins,
          );
        },
        null,
        { timeout: 60000 },
      );
      const workspaceReady = performance.now();
      await page.locator('.ProseMirror, .cm-content').first().waitFor({ state: 'visible', timeout: 60000 });
      const editorReady = performance.now();
      if (i > 0) {
        workspaceTimes.push(Math.round(workspaceReady - start));
        editorTimes.push(Math.round(editorReady - start));
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  for (const { preview } of servers) preview.kill();
}

for (const { directory, editorTimes, workspaceTimes } of servers) {
  console.log(JSON.stringify({
    label: directory === dist ? label : directory,
    ...(profile && directory === dist && { profile }),
    runs: editorTimes,
    workspaceTimes,
    [profile === 'blank' ? 'medianHomeMs' : 'medianEditorMs']: median(editorTimes),
    medianWorkspaceMs: median(workspaceTimes),
  }));
}
