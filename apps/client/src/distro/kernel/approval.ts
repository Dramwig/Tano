// SPDX-License-Identifier: Apache-2.0
import type { ApprovalPresenter } from '@tano/kernel';

export function createApprovalPresenter(doc = document): ApprovalPresenter {
  let pending = false;
  return async (request, signal) => {
    if (pending || signal?.aborted) return false;
    pending = true;
    const layer = doc.createElement('div');
    layer.dataset.kernelChrome = 'approval';
    // Keep workbench portals, including the native controls popover, out of this dialog.
    const shadow = layer.attachShadow({ mode: 'open' });
    const dialog = doc.createElement('dialog');
    dialog.setAttribute('aria-labelledby', 'kernel-approval-title');
    dialog.style.cssText = 'box-sizing:border-box;width:min(620px,94vw);max-height:86dvh;overflow:auto;padding:24px;border:1px solid var(--line,#aaa);border-radius:10px;background:var(--paper,#fff);color:var(--text,#222);font:14px/1.55 system-ui,sans-serif';
    const title = doc.createElement('h2');
    title.id = 'kernel-approval-title';
    title.textContent = request.operation === 'rollback' ? '批准切回模块版本' : '批准运行沙箱模块';
    title.style.marginTop = '0';
    dialog.append(title);

    function paragraph(text: string) {
      const node = doc.createElement('p');
      node.textContent = text;
      dialog.append(node);
      return node;
    }
    paragraph(`${request.manifest.id} · ${request.manifest.version} · 来源：${request.manifest.origin === 'factory' ? '出厂' : '用户'}`);
    if (request.takesRoot) {
      const warning = paragraph('此模块将接管整个窗口。可从内核窗口栏退出并返回当前工作台。');
      warning.style.cssText = 'border:1px solid currentColor;padding:10px;border-radius:4px;font-weight:600';
    }
    const capabilities = request.manifest.requires ?? [];
    const capabilityNames = capabilities.map(({ name, optional }) => optional ? `${name}（可选）` : name);
    paragraph(`申请能力：${capabilityNames.join('、') || '无'}`);
    if (request.bindings.length) {
      const bindings = doc.createElement('ul');
      bindings.setAttribute('aria-label', '工作台贡献');
      for (const description of request.bindings) {
        const item = doc.createElement('li');
        item.textContent = description;
        bindings.append(item);
      }
      dialog.append(bindings);
    }
    if (request.privileged) {
      const warning = paragraph('特权能力：可修改其他模块。安装或切换模块版本仍需要你的批准。');
      warning.style.cssText = 'border:2px solid currentColor;padding:10px;border-radius:4px;font-weight:700';
    }
    if (capabilities.some(capability => capability.name === 'workspace.write')) {
      paragraph('批准后，模块可在接管期间对当前工作区执行条件写入。');
    }
    paragraph(`源码大小：${request.bytes.toLocaleString('zh-CN')} 字节`);
    paragraph(`SHA-256：${request.hash}`).style.overflowWrap = 'anywhere';
    for (const warning of request.report.warnings) paragraph(`预检警告 · ${warning.location} · ${warning.message}`);

    const details = doc.createElement('details');
    const summary = doc.createElement('summary');
    summary.textContent = '查看源码差异';
    const diff = doc.createElement('pre');
    diff.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:38dvh;overflow:auto;padding:10px;background:var(--surface,#eee)';
    diff.textContent = request.diff;
    details.append(summary, diff);
    dialog.append(details);

    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:18px';
    function button(label: string, primary: boolean) {
      const element = doc.createElement('button');
      element.type = 'button';
      element.textContent = label;
      element.style.cssText = 'padding:7px 15px;border:1px solid var(--line,#aaa);border-radius:4px;font:inherit;cursor:pointer';
      element.style.background = primary ? '#262626' : 'var(--paper,#fff)';
      element.style.color = primary ? '#fff' : 'inherit';
      actions.append(element);
      return element;
    }
    const reject = button('拒绝', false);
    reject.autofocus = true;
    const accept = button('批准', true);
    dialog.append(actions);
    shadow.append(dialog);
    const focus = doc.activeElement as HTMLElement | null;
    try {
      return await new Promise<boolean>(resolve => {
        let finished = false;
        const no = () => finish(false);
        function finish(approved: boolean) {
          if (finished) return;
          finished = true;
          signal?.removeEventListener('abort', no);
          layer.remove();
          if (focus?.isConnected) focus.focus({ preventScroll: true });
          resolve(approved);
        }
        reject.addEventListener('click', no);
        accept.addEventListener('click', () => finish(true));
        dialog.addEventListener('cancel', event => { event.preventDefault(); no(); });
        dialog.addEventListener('keydown', event => {
          if (event.key === 'Escape') { event.preventDefault(); no(); }
        });
        signal?.addEventListener('abort', no, { once: true });
        if (signal?.aborted) { no(); return; }
        doc.body.append(layer);
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.open = true;
        reject.focus();
      });
    } finally {
      pending = false;
      layer.remove();
    }
  };
}
