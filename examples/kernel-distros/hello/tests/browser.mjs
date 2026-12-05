// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { serve } from '../serve.mjs';

// Uses the platform browser over loopback CDP so the installed sample needs no test packages.
test('browser installation, recovery, self-hosting and executor conformance', { timeout: 120000 }, async () => {
  const executable = process.env.CHROME_BIN || (process.platform === 'win32'
    ? join(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe')
    : process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
  const profile = await realpath(await mkdtemp(join(tmpdir(), 'hello-browser-')));
  const server = await serve(0, true);
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const child = spawn(executable, ['--headless', '--no-first-run', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let socket, launchError;
  child.on('error', e => { launchError = e; });
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    let port;
    for (let i = 0; i < 200 && !port; i++) {
      if (launchError) throw launchError;
      if (child.exitCode !== null) throw new Error('Browser exited at startup');
      try { port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch {}
      if (!port) await delay(50);
    }
    assert.ok(port, 'Browser did not start. Set CHROME_BIN to a Chromium executable.');
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
    let id = 0;
    const requests = new Map();
    socket.onmessage = ({ data }) => {
      const reply = JSON.parse(data);
      if (requests.has(reply.id)) { requests.get(reply.id)(reply); requests.delete(reply.id); }
    };
    const rpc = (method, params) => new Promise((ok, fail) => {
      const key = ++id;
      requests.set(key, reply => reply.error ? fail(new Error(reply.error.message)) : ok(reply.result));
      socket.send(JSON.stringify({ id: key, method, params }));
    });
    for (const step of ['exercise', 'checkRestart']) {
      await rpc('Page.navigate', { url: url + '?case=' + step });
      let loaded = false;
      for (let i = 0; i < 200 && !loaded; i++) {
        await delay(25);
        loaded = (await rpc('Runtime.evaluate', { expression: `location.search === '?case=${step}' && document.readyState === 'complete'` })).result.value;
      }
      assert.ok(loaded);
      const result = await rpc('Runtime.evaluate', { expression: `import('./tests/scenarios.js').then(m => m.${step}())`, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
  } finally {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: -1, method: 'Browser.close' }));
    socket?.close();
    const force = setTimeout(() => child.kill(), 3000);
    await closed; clearTimeout(force);
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    if (await realpath(profile) === profile) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
});
