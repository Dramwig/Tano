// SPDX-License-Identifier: Apache-2.0
import type { TakeoverRenderer } from '../index.js';

export interface WindowControls {
  isMaximized(): Promise<boolean>;
  startDragging(): Promise<void>;
  toggleMaximize(): Promise<void>;
  minimize(): Promise<void>;
  close(): Promise<void>;
}
const defaultCopy = {
  bar: 'Module window',
  exit: 'Exit takeover',
  restore: 'Restore factory Agent',
  drag: 'Drag window',
  minimize: 'Minimize',
  maximize: 'Maximize',
  close: 'Close window',
  unmaximize: 'Restore window',
};

export function createTakeoverBar(options: { native?: WindowControls; restoreAgent?: () => void; copy?: Partial<typeof defaultCopy>; barClass?: string } = {}): TakeoverRenderer {
  const { native, restoreAgent } = options;
  const copy = { ...defaultCopy, ...options.copy };
  return (bar, manifest, exit) => {
    const doc = bar.ownerDocument;
    if (options.barClass) bar.classList.add(options.barClass);
    bar.setAttribute('aria-label', copy.bar);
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
    button(copy.exit).addEventListener('click', exit);
    if (restoreAgent) button(copy.restore).addEventListener('click', restoreAgent);
    if (!native) return;
    const wnd = native;
    title.title = copy.drag;
    title.dataset.kernelWindowDrag = '';
    const minimize = button(copy.minimize, '−');
    const maximize = button(copy.maximize, '□');
    const close = button(copy.close, '×');
    let disposed = false;
    function invoke(action: () => Promise<unknown>) {
      void action().catch(error => { if (!disposed) bar.title = String(error); });
    }
    async function updateMaximized() {
      const maximized = await wnd.isMaximized();
      if (disposed) return;
      const label = maximized ? copy.unmaximize : copy.maximize;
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

