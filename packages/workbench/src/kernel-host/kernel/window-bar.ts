// SPDX-License-Identifier: Apache-2.0
import type { KernelNotice } from '@tano.page/kernel';
import { createTakeoverBar as createBar, type WindowControls } from '@tano.page/kernel/dom';

const copy = {
  bar: '内核窗口栏',
  exit: '退出并返回工作台',
  restore: '恢复出厂 Agent',
  drag: '拖动窗口',
  minimize: '最小化',
  maximize: '最大化',
  close: '关闭窗口',
  unmaximize: '还原窗口',
};
export const createTakeoverBar = (native?: WindowControls, restoreAgent?: () => void) =>
  createBar({ native, restoreAgent, copy });

export function createKernelHostChrome(doc = document, restoreAgent?: () => void) {
  const style = doc.createElement('style');
  style.textContent =
    ':root[data-kernel-root-taken] body > :not(#app):not([data-kernel-chrome]):not([data-tano-trust-surface]),' +
    ':root[data-kernel-root-taken] [data-shell-window-actions] { display:none!important; }';
  doc.head.append(style);
  let notice: HTMLElement | undefined;
  return {
    onTakeover(active: boolean) { doc.documentElement.toggleAttribute('data-kernel-root-taken', active); },
    onNotice(event: KernelNotice) {
      notice?.remove();
      notice = doc.createElement('div');
      notice.dataset.kernelChrome = 'notice';
      notice.setAttribute('role', 'status');
      notice.style.cssText = 'position:fixed;inset:48px 16px auto auto;max-width:min(440px,85vw);z-index:2147483647;padding:12px;border:1px solid ButtonBorder;border-radius:6px;background:Canvas;color:CanvasText;font:14px system-ui,sans-serif';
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
