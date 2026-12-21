// SPDX-License-Identifier: Apache-2.0
// Use the product tray action in the disposable Windows fixture. Verify the
// OS window state independently of DOM visibility or WebView throttling.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

async function visible(page, expected) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const shown = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('plugin:window|is_visible', { label: 'main' }));
    if (shown === expected) return;
    await delay(100);
  }
  assert.fail('Main window visibility did not change to ' + expected);
}

export async function checkTray(page, inference) {
  const button = name => page.getByRole('button', { name, exact: true });
  await button('管理模型网关').click();
  const dialog = page.getByRole('dialog', { name: '管理模型网关' });
  await button('保留监听并隐藏到托盘').waitFor();
  await visible(page, true);
  await button('保留监听并隐藏到托盘').click();
  await visible(page, false);
  await inference('hidden in tray');
  await visible(page, false);
  // Turning the preference off removes this test tray and restores main.
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('window_set_minimize_to_tray', { enabled: false }));
  await visible(page, true);
  await inference('restored from tray');
  await button('管理模型网关').click();
  await dialog.getByText('已上报 18 Token · 0 次未报告', { exact: false }).waitFor();
  await dialog.getByText('已上报 36 Token · 0 次未报告', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  console.log('tray visibility true/false/true and reported tokens 36/18 verified');
}
