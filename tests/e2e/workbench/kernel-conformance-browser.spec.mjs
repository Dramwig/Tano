// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

test('client executor implements the public browser contract', async ({ page }) => {
  await page.goto('http://127.0.0.1:43845');
  const completed = await page.evaluate(async ([executorPath, testingPath]) => {
    const { clientSandboxExecutor } = await import(executorPath);
    const { checkExecutor, conformanceCases } = await import(testingPath);
    const host = document.createElement('div'); document.body.append(host);
    try {
      for (const scenario of conformanceCases) await checkExecutor(clientSandboxExecutor, host, scenario);
      return conformanceCases;
    } finally { host.remove(); }
  }, [
    '/@fs/' + fileURLToPath(new URL('../../../packages/workbench/src/kernel-host/kernel/sandbox-executor.ts', import.meta.url)).replaceAll('\\', '/'),
    '/@fs/' + fileURLToPath(new URL('../../../packages/kernel/src/testing/index.ts', import.meta.url)).replaceAll('\\', '/'),
  ]);
  expect(completed).toEqual([
    'lifecycle',
    'message-size',
    'message-rate',
    'navigation',
    'capability-events',
    'capability-event-bail',
  ]);
});
