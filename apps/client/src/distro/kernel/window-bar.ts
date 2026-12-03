// SPDX-License-Identifier: Apache-2.0
import type { KernelNotice, TakeoverRenderer } from '@tano/kernel';
import type { Window } from '@tauri-apps/api/window';

type NativeWindow = Pick<Window, 'isMaximized' | 'startDragging' | 'toggleMaximize' | 'minimize' | 'close'>;

export function createTakeoverBar(native?: NativeWindow, restoreAgent?: () => void): TakeoverRenderer {
  return (bar, manifest, exit) => {
    const doc = bar.ownerDocument;
    bar.setAttribute('aria-label', '内核窗口栏');
    bar.style.cssText = 'box-sizing:border-box;display:flex;align-items:center;gap:8px;height:38px;padding:0 10px;flex:none;border-bottom:1px solid var(--line,#ccc);background:var(--paper,#fff);font:13px system-ui,sans-serif;user-select:none';
    const title = doc.createElement('strong');
    title.textContent = manifest.id;
    title.style.cssText = 'min-width:0;flex:1;align-self:stretch;display:flex;align-items:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    bar.append(title);
    function button(label: string, content = label) {
      const node = doc.createElement('button');
      node.type = 'button';
      node.setAttribute('aria-label', label);
      node.title = label;
      node.textContent = content;
      node.style.cssText = 'padding:4px 8px;border:1px solid var(--line,#ccc);border-radius:4px;background:var(--paper,#fff);color:var(--text,#222);font:inherit;cursor:pointer;white-space:nowrap';
      bar.append(node);
      return node;
    }
    button('退出并返回工作台').addEventListener('click', exit);
    if (restoreAgent) button('恢复出厂 Agent').addEventListener('click', restoreAgent);
    if (!native) return;
    const wnd = native;
    title.title = '拖动窗口';
    title.dataset.kernelWindowDrag = '';
    const minimize = button('最小化', '−');
    const maximize = button('最大化', '□');
    const close = button('关闭窗口', '×');
    let disposed = false;
    function invoke(action: () => Promise<unknown>) {
      void action().catch(error => { if (!disposed) bar.title = String(error); });
    }
    async function updateMaximized() {
      const maximized = await wnd.isMaximized();
      if (disposed) return;
      const label = maximized ? '还原窗口' : '最大化';
      maximize.setAttribute('aria-label', label);
      maximize.title = label;
      maximize.textContent = maximized ? '❐' : '□';
    }
    const toggleMaximize = () => invoke(async () => { await wnd.toggleMaximize(); await updateMaximized(); });
    title.addEventListener('mousedown', event => {
      if (event.button === 0 && event.detail === 1) invoke(() => wnd.startDragging());
    });
    title.addEventListener('dblclick', toggleMaximize);
    minimize.addEventListener('click', () => invoke(() => wnd.minimize()));
    maximize.addEventListener('click', toggleMaximize);
    close.addEventListener('click', () => invoke(() => wnd.close()));
    invoke(updateMaximized);
    return () => { disposed = true; };
  };
}

export function createKernelHostChrome(doc = document, restoreAgent?: () => void) {
  const style = doc.createElement('style');
  style.textContent = ':root[data-kernel-root-taken] body > :not(#app):not([data-kernel-chrome]),' +
    ':root[data-kernel-root-taken] .desktop-window-actions { display:none!important; }';
  doc.head.append(style);
  let notice: HTMLElement | undefined;
  return {
    onTakeover(active: boolean) { doc.documentElement.toggleAttribute('data-kernel-root-taken', active); },
    onNotice(event: KernelNotice) {
      notice?.remove();
      notice = doc.createElement('div');
      notice.dataset.kernelChrome = 'notice';
      notice.setAttribute('role', 'status');
      notice.style.cssText = 'position:fixed;inset:48px 16px auto auto;max-width:min(440px,85vw);z-index:2147483647;padding:12px;border:1px solid var(--line,#aaa);border-radius:6px;background:var(--paper,#fff);color:var(--text,#222);font:14px system-ui,sans-serif';
      const text = doc.createElement('span');
      text.textContent = event.kind === 'boot-skip'
        ? `上次启动中断，已跳过模块「${event.id}」。`
        : event.kind === 'factory-agent-restored' ? event.message : `模块「${event.id}」已退出：${event.message}`;
      notice.append(text);
      if (restoreAgent && (event.kind === 'boot-skip' || (event.id === 'agent.suite' && event.kind === 'sandbox-failure'))) {
        const restore = doc.createElement('button');
        restore.type = 'button';
        restore.textContent = '恢复出厂 Agent';
        restore.addEventListener('click', restoreAgent);
        notice.append(restore);
      }
      const dismiss = doc.createElement('button');
      dismiss.type = 'button';
      dismiss.textContent = '关闭提示';
      const current = notice;
      dismiss.addEventListener('click', () => current.remove());
      notice.append(dismiss);
      doc.body.append(notice);
    },
  };
}
