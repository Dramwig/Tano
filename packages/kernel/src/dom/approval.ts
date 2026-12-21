// SPDX-License-Identifier: Apache-2.0
import type { ApprovalPresenter, ModuleApproval } from '../index.js';

const defaultCopy = {
  rollback: 'Approve version rollback',
  install: 'Approve sandbox module',
  identity: (request: ModuleApproval) => `${request.manifest.id} · ${request.manifest.version} · Source: ${request.manifest.origin}`,
  takeover: 'This module will take over the window. Use the window bar to exit.',
  optional: (name: string) => `${name} (optional)`,
  capabilities: (capabilityNames: string[]) => `Requested capabilities: ${capabilityNames.join(', ') || 'None'}`,
  intercepts: (events: string[]) => `Participates in decisions for: ${events.join(', ')}`,
  bindings: 'Contributions',
  privileged: 'Privileged capability: may modify other modules. Installation and rollback require your approval.',
  size: (request: ModuleApproval) => `Source size: ${request.bytes.toLocaleString('en')} bytes`,
  digest: (request: ModuleApproval) => `SHA-256: ${request.hash}`,
  warning: (warning: ModuleApproval['report']['warnings'][number]) => `Preflight warning · ${warning.location} · ${warning.message}`,
  diff: 'Review source diff',
  reject: 'Reject',
  approve: 'Approve',
};
export type ApprovalCopy = typeof defaultCopy;

export function createApprovalPresenter(options: { document?: Document; copy?: Partial<ApprovalCopy>; dialogClass?: string; notice?: (request: ModuleApproval) => string | undefined } = {}): ApprovalPresenter {
  const doc = options.document ?? document;
  const copy = { ...defaultCopy, ...options.copy };
  let pending = false;
  return async (request, signal) => {
    if (pending || signal?.aborted) return false;
    pending = true;
    const layer = doc.createElement('div');
    layer.dataset.kernelChrome = 'approval';
    // Keep workbench portals, including the native controls popover, out of this dialog.
    const shadow = layer.attachShadow({ mode: 'open' });
    const dialog = doc.createElement('dialog');
    if (options.dialogClass) {
      layer.className = options.dialogClass;
      dialog.className = options.dialogClass;
    }
    dialog.setAttribute('part', 'dialog');
    dialog.setAttribute('aria-labelledby', 'kernel-approval-title');
    dialog.style.cssText = 'box-sizing:border-box;width:min(620px,94vw);max-height:86dvh;overflow:auto;padding:24px;border:1px solid var(--line,#aaa);border-radius:10px;background:var(--paper,#fff);color:var(--text,#222);font:14px/1.55 system-ui,sans-serif';
    const title = doc.createElement('h2');
    title.id = 'kernel-approval-title';
    title.textContent = request.operation === 'rollback' ? copy.rollback : copy.install;
    title.style.marginTop = '0';
    dialog.append(title);

    function paragraph(text: string) {
      const node = doc.createElement('p');
      node.textContent = text;
      dialog.append(node);
      return node;
    }
    paragraph(copy.identity(request));
    if (request.takesRoot) {
      const warning = paragraph(copy.takeover);
      warning.style.cssText = 'border:1px solid currentColor;padding:10px;border-radius:4px;font-weight:600';
    }
    const capabilities = request.manifest.requires ?? [];
    const capabilityNames = capabilities.map(({ name, optional }) => optional ? copy.optional(name) : name);
    paragraph(copy.capabilities(capabilityNames));
    const intercepts = capabilities.flatMap(({ name, intercepts: events }) =>
      (events ?? []).map(event => `${name}:${event}`),
    );
    if (intercepts.length > 0) {
      const interceptNote = paragraph(copy.intercepts(intercepts));
      interceptNote.style.cssText = 'border:1px solid currentColor;padding:10px;border-radius:4px;font-weight:600';
    }
    if (request.bindings.length) {
      const bindings = doc.createElement('ul');
      bindings.setAttribute('aria-label', copy.bindings);
      for (const description of request.bindings) {
        const item = doc.createElement('li');
        item.textContent = description;
        bindings.append(item);
      }
      dialog.append(bindings);
    }
    if (request.privileged) {
      const warning = paragraph(copy.privileged);
      warning.style.cssText = 'border:2px solid currentColor;padding:10px;border-radius:4px;font-weight:700';
    }
    const extra = options.notice?.(request);
    if (extra) paragraph(extra);
    paragraph(copy.size(request));
    paragraph(copy.digest(request)).style.overflowWrap = 'anywhere';
    for (const warning of request.report.warnings) paragraph(copy.warning(warning));

    const details = doc.createElement('details');
    const summary = doc.createElement('summary');
    summary.textContent = copy.diff;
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
    const reject = button(copy.reject, false);
    reject.autofocus = true;
    const accept = button(copy.approve, true);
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
        accept.addEventListener('click', event => { if (event.isTrusted) finish(true); });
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
