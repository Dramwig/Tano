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

const port = await freePort();
const preview = spawn(
  process.execPath,
  [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--outDir', dist, '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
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

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const browser = await chromium.launch();
const editorTimes = [];
const workspaceTimes = [];
try {
  for (let i = 0; i <= runs; i++) {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });
    const page = await context.newPage();
    const start = performance.now();
    await page.goto(url);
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
} finally {
  await browser.close();
  preview.kill();
}

console.log(
  JSON.stringify({
    label,
    runs: editorTimes,
    medianEditorMs: median(editorTimes),
    medianWorkspaceMs: median(workspaceTimes),
  }),
);
