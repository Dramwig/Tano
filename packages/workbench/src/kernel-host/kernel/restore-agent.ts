// SPDX-License-Identifier: Apache-2.0
import type { InstallResult } from '@tano.page/kernel';

export function createFactoryAgentRestore(
  restore: () => Promise<InstallResult>,
  report: (message: string, succeeded: boolean) => void,
  doc = document,
): () => void {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    const focus = doc.activeElement;
    const layer = doc.createElement('div');
    layer.dataset.kernelChrome = 'restore-agent';
    const shadow = layer.attachShadow({ mode: 'open' });
    const dialog = doc.createElement('dialog');
    dialog.setAttribute('aria-label', '恢复出厂 Agent');
    dialog.style.cssText = 'max-width:min(420px,90vw);padding:20px;border:1px solid var(--line,#aaa);border-radius:8px;background:var(--paper,#fff);color:var(--text,#222);font:14px system-ui,sans-serif';
    const text = doc.createElement('p');
    text.textContent = '切回出厂 Agent 工具链？已保存的用户版本会保留。';
    const cancel = doc.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '取消';
    cancel.autofocus = true;
    const accept = doc.createElement('button');
    accept.type = 'button';
    accept.textContent = '确认恢复';
    accept.style.marginLeft = '8px';
    dialog.append(text, cancel, accept);
    shadow.append(dialog);

    function dismiss() {
      layer.remove();
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
    }
    function decline() { dismiss(); pending = false; }
    cancel.addEventListener('click', decline);
    dialog.addEventListener('cancel', event => { event.preventDefault(); decline(); });
    accept.addEventListener('click', () => {
      dismiss();
      void (async () => {
        try {
          const outcome = await restore();
          report(outcome.ok ? `已恢复出厂 Agent ${outcome.version}。` : `恢复出厂 Agent 失败：${outcome.error}`, outcome.ok);
        } catch (error) {
          report(`恢复出厂 Agent 失败：${String(error)}`, false);
        } finally {
          pending = false;
        }
      })();
    }, { once: true });
    doc.body.append(layer);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.open = true;
    cancel.focus();
  };
}
