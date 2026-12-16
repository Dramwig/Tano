// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';

test('trial worker intercepts V2 calls, invokes commands and messages, and aborts', async ({ page }) => {
  const entry = fileURLToPath(new URL('../../../packages/workbench/src/distro-api/plugin-trial.ts', import.meta.url));
  await page.goto('http://127.0.0.1:43845');
  const result = await page.evaluate(async url => {
    const { createPluginTrialWorker } = await import(url);
    const calls = [];
    const logs = [];
    const controller = new AbortController();
    const worker = createPluginTrialWorker(`
      await tano.commands.register('hello', async data => console.log(data.name));
      tano.views.onMessage('card', data => console.log(data.title));
      console.log((await tano.context()).label);
    `, {
      signal: controller.signal,
      onCall(method, params) {
        calls.push([method, params]);
        return method === 'context' ? { label: 'simulated' } : null;
      },
      onLog(_, message) { logs.push(message); },
    });
    try {
      await Promise.all([worker.activate(), worker.activate()]);
      await worker.invokeCommand('hello', { name: 'command' });
      await worker.dispatch('message', 'card', { title: 'message' });
      controller.abort();
      const aborted = await worker.activate().then(() => false, () => true);
      return { calls, logs, aborted };
    } finally {
      worker.dispose();
    }
  }, '/@fs/' + entry.replaceAll('\\', '/'));
  expect(result.calls).toEqual([['commands.register', { id: 'hello' }], ['context', {}]]);
  expect(result.logs).toEqual(['simulated', 'command', 'message']);
  expect(result.aborted).toBe(true);
});
