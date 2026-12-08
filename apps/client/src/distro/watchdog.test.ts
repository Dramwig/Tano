// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { showWatchdogRecovery, startMainWebviewHeartbeat } from './watchdog';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => false) }));

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('sends by the second only from the native desktop main page', async () => {
  vi.useFakeTimers();
  const main = { native: true, mobile: false, label: 'main' };
  await startMainWebviewHeartbeat({ ...main, native: false }, document);
  await startMainWebviewHeartbeat({ ...main, mobile: true }, document);
  await startMainWebviewHeartbeat({ ...main, label: 'aux-a' }, document);
  await startMainWebviewHeartbeat({ ...main, label: 'file-memo' }, document);
  await vi.advanceTimersByTimeAsync(2000);
  expect(invoke).not.toHaveBeenCalled();

  vi.mocked(invoke).mockResolvedValueOnce(true);
  await expect(startMainWebviewHeartbeat(main, document)).resolves.toBe(true);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('main_webview_heartbeat', {
    pulse: { pageId: expect.any(String), takeover: false, root: 'tano.workbench' },
  });
  document.body.innerHTML = '<div id="app"><div data-kernel-takeover="test.board"></div></div>';
  await vi.advanceTimersByTimeAsync(1000);
  expect(vi.mocked(invoke).mock.calls[1]?.[1]).toMatchObject({
    pulse: { pageId: (vi.mocked(invoke).mock.calls[0]?.[1] as { pulse: { pageId: string } }).pulse.pageId,
      takeover: true, root: 'test.board' },
  });
  window.dispatchEvent(new Event('pagehide'));
  await vi.advanceTimersByTimeAsync(2000);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('renders the independent recovery message and dismiss control', () => {
  showWatchdogRecovery(document);
  const notice = document.querySelector('[role="status"]')!;
  expect(notice.textContent).toContain('检测到页面无响应，已恢复出厂工作台');
  notice.querySelector('button')!.click();
  expect(notice.isConnected).toBe(false);
});
