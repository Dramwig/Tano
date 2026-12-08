// SPDX-License-Identifier: Apache-2.0
import { invoke } from '@tauri-apps/api/core';

const HEARTBEAT_MS = 1000;

export function startMainWebviewHeartbeat(
  platform: { native: boolean; mobile: boolean; label: string },
  document: Document,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!platform.native || platform.mobile || platform.label !== 'main' || signal?.aborted) {
    return Promise.resolve(false);
  }
  const window = document.defaultView!;
  const pageId = crypto.randomUUID();
  let inFlight = false;
  async function heartbeat() {
    if (inFlight || signal?.aborted) return false;
    inFlight = true;
    const top = document.querySelector<HTMLElement>('#app [data-kernel-takeover]:not([inert])');
    try {
      return await invoke<boolean>('main_webview_heartbeat', {
        pulse: {
          pageId,
          takeover: Boolean(top),
          root: top?.dataset.kernelTakeover ?? 'tano.workbench',
        },
      });
    } catch {
      return false;
    } finally {
      inFlight = false;
    }
  }
  const timer = window.setInterval(() => { void heartbeat(); }, HEARTBEAT_MS);
  function stop() {
    window.clearInterval(timer);
    window.removeEventListener('pagehide', stop);
    signal?.removeEventListener('abort', stop);
  }
  window.addEventListener('pagehide', stop, { once: true });
  signal?.addEventListener('abort', stop, { once: true });
  return heartbeat();
}

export function showWatchdogRecovery(document: Document) {
  const notice = document.createElement('div');
  notice.dataset.kernelChrome = 'watchdog';
  notice.setAttribute('role', 'status');
  notice.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;align-items:center;gap:12px;max-width:calc(100vw - 32px);padding:12px;border:1px solid var(--line,#aaa);border-radius:6px;background:var(--paper,#fff);color:var(--text,#222);font:14px system-ui,sans-serif';
  const message = document.createElement('span');
  message.textContent = '检测到页面无响应，已恢复出厂工作台';
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = '关闭提示';
  dismiss.addEventListener('click', () => notice.remove());
  notice.append(message, dismiss);
  document.body.append(notice);
}
