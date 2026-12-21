// SPDX-License-Identifier: Apache-2.0
// Windows/WebView2 desktop cold-start benchmark for the ADR 0002 D5 gate (median regression <= 10%).
//
// Usage:
//   node scripts/bench/benchmark-desktop-cold-start.mjs --build [--runs 9] [--label dev] [--out-exe <path>]
//   node scripts/bench/benchmark-desktop-cold-start.mjs --exe <path-to-tano.exe> [--runs 9] [--label core-v0.20.0]
//
// Each run spawns an isolated Tauri desktop binary against a fresh local Markdown workspace,
// a fresh WEBVIEW2_USER_DATA_FOLDER, and a clean application-data directory for the benchmark
// identifier (`app.tano.cold-start-bench`), so process startup, WebView2 initialization, native
// storage/SQLite initialization, kernel boot, workspace open, and editor readiness are all
// included in the measurement. The first run is discarded as an OS file-cache warm-up.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import net from 'node:net';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectDesktop, inspectHints, inspectWithdrawal, seedDeviceProfile } from './composition-desktop.mjs';
import { watchOpen } from './composition/watch-open.mjs';
import { prepareDataProbe } from './composition-data.mjs';
import { chromium } from '@playwright/test';

if (process.platform !== 'win32') {
  throw new Error('Desktop cold-start benchmark currently requires Windows and WebView2.');
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const hasFlag = (name) => args.includes(`--${name}`);
const option = (name, fallback = '') => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
};

const shouldBuild = hasFlag('build');
const buildOnly = hasFlag('build-only');
const matrix = option('matrix', '');
const selection = option('profile', '');
if (selection && !['blank', 'writing'].includes(selection)) throw new Error('Unknown benchmark profile');
const masks = matrix === 'all' ? Array.from({ length: 64 }, (_, i) => i) : matrix.split(',').map(Number);
const runs = matrix ? masks.length - 1 : Number(option('runs', '9'));
const identifier = option('identifier', 'app.tano.cold-start-bench');
if (!/^app\.tano\.cold-start-bench(?:[.-][a-z0-9-]+)*$/.test(identifier)) {
  throw new Error('Use an isolated app.tano.cold-start-bench identifier for disposable benchmark data.');
}
const label = option('label', shouldBuild ? 'head' : 'desktop');
const outExe = option('out-exe', '');
const targetDir = option('target-dir', join(root, 'apps/client/src-tauri/target'));

const freePort = () =>
  new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });

async function runCommand(command, commandArgs, options = {}) {
  const child = spawn(command, commandArgs, {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
    ...options,
  });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${command} ${commandArgs.join(' ')} failed (${code})`);
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } catch {
    // Process may have already exited.
  }
}

async function createFixtureWorkspace(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'README.md'),
    [
      '# 同页桌面冷启动基准工作区',
      '',
      '本工作区用于测量桌面端冷启动耗时（进程启动、WebView2、原生存储初始化、内核加载与编辑器就绪）。',
      '',
      '## 检查项',
      '',
      '- [x] 原生文件系统扫描与 SQLite 索引',
      '- [x] 内核出厂模块按需激活',
      '- [ ] 编辑器首帧可编辑',
      '',
      '```ts',
      'export const benchmark = { kind: "desktop-cold-start", version: 1 };',
      '```',
      '',
    ].join('\n'),
  );
  await writeFile(
    join(dir, 'notes.md'),
    '# 会议纪要\n\n- 确认内核单一启动路径\n- 对比 0.20.0、0.20.1 与 dev 的桌面冷启动中位数\n',
  );
  await writeFile(
    join(dir, 'tasks.md'),
    '# 待办清单\n\n- [ ] 核对桌面冷启动预算\n- [ ] 更新冷启动取证文档\n',
  );
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const artifacts = join(root, 'artifacts');
await mkdir(artifacts, { recursive: true });
const scratchDir = await mkdtemp(join(artifacts, 'desktop-cold-start-'));

let observer;
let executable = option('exe', '');
try {
  if (shouldBuild) {
    const npmCmd = process.env.npm_execpath ? process.execPath : 'npm.cmd';
    const npmPrefix = process.env.npm_execpath ? [process.env.npm_execpath] : [];
    await runCommand(npmCmd, [...npmPrefix, 'run', 'build']);
    await runCommand(npmCmd, [...npmPrefix, 'run', 'mcp:build']);
    const cargoEnv = {
      ...process.env,
      CARGO_TARGET_DIR: targetDir,
      TAURI_CONFIG: JSON.stringify({ identifier }),
    };
    await runCommand(
      'cargo',
      [
        'build',
        '--release',
        '--locked',
        '--features',
        'tauri/custom-protocol',
        '--manifest-path',
        'apps/client/src-tauri/Cargo.toml',
      ],
      { env: cargoEnv },
    );
    const built = join(targetDir, 'release', 'tano.exe');
    const destination = outExe ? resolve(outExe) : join(scratchDir, 'tano-cold-start.exe');
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(built, destination);
    executable = destination;
  } else {
    executable = resolve(executable || join(targetDir, 'release', 'tano.exe'));
  }

  if (buildOnly) {
    console.log(JSON.stringify({ label, builtExecutable: executable }));
    process.exit(0);
  }

  const appDataDir = process.env.APPDATA ? join(process.env.APPDATA, identifier) : '';
  const localAppDataDir = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, identifier) : '';

  const windows = new Map();
  observer = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-File', join(root, 'scripts/bench/watch-tauri-window.ps1'),
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const lines = createInterface({ input: observer.stdout });
  const [ready] = await Promise.race([once(lines, 'line'), once(observer, 'exit')]);
  if (ready !== 'ready') throw new Error('Tauri window observer failed to start');
  lines.on('line', line => {
    const [pid, timestamp] = line.split(' ').map(Number);
    if (!windows.has(pid)) windows.set(pid, timestamp);
  });

  const windowTimes = [];
  const windowToEditorTimes = [];
  const cdpTimes = [];
  const workspaceTimes = [];
  const editorTimes = [];
  const moduleSamples = [];
  const samples = [];
  if ((matrix || selection) && !/^app\.tano\.cold-start-bench\.c6(?:-[a-z0-9-]+)?$/.test(identifier)) {
    throw new Error('Use only a dedicated c6 benchmark identifier');
  }

  for (let i = 0; i <= runs; i++) {
    if (appDataDir) await rm(appDataDir, { recursive: true, force: true });
    if (localAppDataDir) await rm(localAppDataDir, { recursive: true, force: true });

    const mask = matrix ? masks[i] : selection === 'writing' ? 1 : 0;
    if (matrix || selection) await seedDeviceProfile(appDataDir, mask);
    const runDir = join(scratchDir, `run-${i}`);
    const workspace = join(runDir, 'workspace');
    const webviewData = join(runDir, 'webview');
    await createFixtureWorkspace(workspace);
    if (hasFlag('hints')) {
      if (!matrix || mask !== 1) throw new Error('Hints require the writing-only desktop matrix');
      await writeFile(join(workspace, 'sample.eml'), 'Subject: Sample\r\n\r\nPrivate fixture\r\n');
      await writeFile(join(workspace, 'sample.table.json'), '{}');
    }

    const watched = hasFlag('watch-open');
    if (watched && !(matrix && hasFlag('portable-data'))) throw new Error('Use --watch-open with --portable-data --matrix');
    const probe = matrix && (hasFlag('data') || hasFlag('portable-data')) && await prepareDataProbe(workspace, hasFlag('portable-data'), watched);
    const port = await freePort();
    let app;
    let browser;
    let hostOutput = '';
    const verifyOpen = watched && await watchOpen(join(runDir, 'other', 'outside.md'));
    try {
      const epoch = Date.now();
      const start = performance.now();
      app = spawn(executable, (matrix || selection) && !(mask & 19) ? [] : ['--open-folder', workspace], {
        cwd: runDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          WEBVIEW2_USER_DATA_FOLDER: webviewData,
          WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
            `--remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 ` +
            '--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows',
        },
      });
      for (const stream of [app.stdout, app.stderr]) {
        stream?.on('data', (chunk) => {
          hostOutput = (hostOutput + chunk.toString()).slice(-64 * 1024);
        });
      }

      let endpoint = '';
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (app.exitCode !== null) {
          throw new Error(`Desktop host exited early (${app.exitCode}): ${hostOutput}`);
        }
        try {
          const response = await fetch(`http://127.0.0.1:${port}/json/version`);
          if (response.ok) {
            const payload = await response.json();
            if (payload.webSocketDebuggerUrl) {
              endpoint = payload.webSocketDebuggerUrl;
              break;
            }
          }
        } catch {
          // Wait for WebView2 remote debugging endpoint.
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      if (!endpoint) {
        throw new Error(`WebView2 CDP endpoint did not start within 30s: ${hostOutput}`);
      }

      browser = await chromium.connectOverCDP(endpoint);
      const context = browser.contexts()[0];
      let page = context.pages()[0];
      if (!page) page = await context.waitForEvent('page', { timeout: 15_000 });
      const cdpReady = performance.now();

      if (matrix) {
        const sample = await inspectDesktop(page, mask);
        if (probe) sample.data = await probe(page, sample.workspace);
        if (hasFlag('recovery')) {
          await page.locator('[data-seed-recovery]').click({ timeout: 8000 });
          const root = page.locator('.seed-page');
          await root.locator('output').filter({ hasText: '模型未授权' }).waitFor({ timeout: 16000 });
          const state = JSON.parse(await root.locator('pre').textContent());
          if (!state.ready || state.authorized || state.modules.length !== 5 ||
              !await root.locator('#reset').isEnabled() || !await root.locator('#recover').isEnabled()) {
            throw new Error('Recovery unavailable for selection ' + mask);
          }
          sample.recovery = { ready: state.ready, authorized: state.authorized, modules: state.modules.length };
        }
        if (hasFlag('hints')) sample.hints = await inspectHints(page, workspace);
        if (hasFlag('withdrawal')) {
          if (identifier !== 'app.tano.cold-start-bench.c6' || executable !== resolve(root, 'artifacts/adr5-c6/withdrawal.exe')) {
            throw new Error('Use only the dedicated withdrawal fixture');
          }
          const grants = spawn('pwsh', ['-NoProfile','-NonInteractive','-File',
            join(root,'scripts/bench/gateways/withdrawal.ps1'), '-HostPid', String(app.pid)],
          { windowsHide: true, stdio: ['ignore','pipe','inherit'] });
          grants.stdout.pipe(process.stderr, { end: false });
          try { sample.withdrawal = await inspectWithdrawal(page, mask, workspace, appDataDir); }
          finally { grants.kill(); }
        }
        samples.push(sample);
        console.error('Desktop mask', mask, sample.active.length, 'active');
        continue;
      }
      if (selection === 'blank') {
        await page.locator('.composition-home').waitFor({ timeout: 20000 });
        const created = windows.get(app.pid);
        if (!created) throw new Error('Missing HWND event');
        if (i > 0) windowToEditorTimes.push(Math.round(performance.now() - start) - (created - epoch));
        continue;
      }
      if (selection === 'writing') {
        const approve = page.getByRole('button', { name: /^(批准|Approve)$/ });
        void approve.click({ timeout: 10000 }).catch(() => {});
      }
      await page.waitForFunction(
        (targetPath) => {
          const store = document
            .querySelector('#app[data-v-app], #app > [data-v-app]')
            ?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace');
          if (!store?.workspace?.path) return false;
          const normalize = (value) => value.replaceAll('\\', '/').replace(/^\/\/\?\//, '').toLowerCase();
          return (
            normalize(store.workspace.path) === normalize(targetPath) &&
            store.workspace.files?.length > 0 &&
            !store.workspaceLoading?.objects &&
            !store.workspaceLoading?.plugins
          );
        },
        workspace,
        { timeout: 60_000 },
      );
      const workspaceReady = performance.now();

      await page.locator('.ProseMirror, .cm-content').first().waitFor({ state: 'visible', timeout: 60_000 });
      const editorReady = performance.now();
      if (hasFlag('module-marks')) {
        await page.waitForTimeout(5000);
        const marks = await page.evaluate(() => performance.getEntriesByType('mark')
          .filter(mark => mark.name.startsWith('c0:')).map(mark => [mark.name, mark.startTime]));
        if (!marks.some(([name]) => name === 'c0:active:tano.workspace')) {
          throw new Error('Expected an instrumented desktop build with C0 marks');
        }
        if (i > 0) moduleSamples.push({ marks, workers: page.workers().length, browser: browser.version() });
      }

      const created = windows.get(app.pid);
      if (!created) throw new Error('Missing Tauri HWND event for ' + app.pid);
      windows.delete(app.pid);
      if (i > 0) {
        windowTimes.push(created - epoch);
        windowToEditorTimes.push(Math.round(editorReady - start) - (created - epoch));
        cdpTimes.push(Math.round(cdpReady - start));
        workspaceTimes.push(Math.round(workspaceReady - start));
        editorTimes.push(Math.round(editorReady - start));
      }
    } finally {
      try {
        await browser?.close();
      } catch {
        // Ignore CDP disconnect errors during shutdown.
      }
      if (app?.pid) killProcessTree(app.pid);
      await new Promise((r) => setTimeout(r, 200));
      if (verifyOpen) {
        try {
          if (app && app.exitCode === null && app.signalCode === null) {
            await once(app, 'exit', { signal: AbortSignal.timeout(5000) });
          }
        } finally { await verifyOpen(); }
        if (samples.length === i + 1) samples[i].data.externalOpenControl = 'passed';
      }
      await rm(runDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (appDataDir) await rm(appDataDir, { recursive: true, force: true }).catch(() => {});
  if (localAppDataDir) await rm(localAppDataDir, { recursive: true, force: true }).catch(() => {});

  console.log(
    JSON.stringify(matrix ? { label, samples } : selection === 'blank'
      ? { label, selection, runsWindowToHomeMs: windowToEditorTimes, medianWindowToHomeMs: median(windowToEditorTimes) } : {
      label, ...(selection && { selection }),
      executable,
      runsWindowMs: windowTimes,
      runsWindowToEditorMs: windowToEditorTimes,
      medianWindowToEditorMs: median(windowToEditorTimes),
      runsCdpMs: cdpTimes,
      runsWorkspaceMs: workspaceTimes,
      runsEditorMs: editorTimes,
      medianCdpMs: median(cdpTimes),
      medianWorkspaceMs: median(workspaceTimes),
      medianEditorMs: median(editorTimes),
      ...(moduleSamples.length && { moduleSamples }),
    }),
  );
} finally {
  observer?.kill();
  await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
}
