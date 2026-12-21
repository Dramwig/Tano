// SPDX-License-Identifier: Apache-2.0
/**
 * Host-owned trusted decision dialog primitive (ADR 0007 S4).
 *
 * Leaf module with zero shell, theme, Pinia, or Vue dependencies.
 * Renders directly into the host document using native `<dialog>` and system
 * colors (`Canvas` / `CanvasText` / `ButtonFace` / `ButtonText` / `ButtonBorder`).
 */

export interface TrustedDecisionList {
  readonly label: string;
  readonly items: readonly string[];
}

export interface TrustedDecisionCollapsible {
  readonly summary: string;
  readonly code: string;
}

export type TrustedDecisionKind =
  | 'decision'
  | 'module-approval'
  | 'profile-approval'
  | 'plugin-approval'
  | 'factory-restore';

export interface TrustedDecisionRequest {
  readonly title: string;
  readonly summary?: string;
  /** Render each summary field in its own directional isolate. */
  readonly summarySeparator?: string;
  readonly quote?: string;
  readonly highlights?: readonly string[];
  readonly list?: TrustedDecisionList;
  readonly details?: readonly string[];
  readonly collapsible?: TrustedDecisionCollapsible;
  readonly approveLabel?: string;
  readonly rejectLabel?: string;
  readonly ariaLabel?: string;
  readonly kind?: TrustedDecisionKind;
  readonly chromeTag?: string;
  readonly timeoutMs?: number;
}

export interface TrustedDecisionOptions {
  readonly allowUntrustedForTest?: boolean;
  /** Optional host input, delivered only on a deliberate button decision. */
  readonly feedback?: { readonly label: string; submit(value: string): void };
}

/**
 * Renders a host-owned native `<dialog>` completely isolated from shell CSS/components.
 * Always rejects synthetic (`!event.isTrusted`) approvals unless explicitly allowed in tests.
 * Defaults focus to the reject button and fails closed on Escape, cancel, abort, or timeout.
 */
export function presentTrustedDecision(
  doc: Document,
  request: TrustedDecisionRequest,
  signal?: AbortSignal,
  options?: TrustedDecisionOptions,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  const previousFocus = doc.activeElement;
  const layer = doc.createElement('div');
  layer.dataset.tanoTrustSurface = 'decision-layer';
  if (request.chromeTag) {
    layer.dataset.kernelChrome = request.chromeTag;
  }

  const dialog = doc.createElement('dialog');
  dialog.dataset.tanoTrustSurface = 'decision';
  dialog.dataset.tanoTrustKind = request.kind ?? 'decision';
  dialog.setAttribute('aria-label', request.ariaLabel ?? request.title);
  dialog.style.cssText =
    'box-sizing:border-box;width:min(560px,92vw);max-height:84vh;overflow:auto;' +
    'border:1px solid ButtonBorder;border-radius:12px;padding:20px;' +
    'background:Canvas;color:CanvasText;font:14px/1.55 system-ui,sans-serif;' +
    'box-shadow:0 16px 48px rgba(0,0,0,0.28);z-index:2147483647;';

  const heading = doc.createElement('h2');
  heading.textContent = request.title;
  heading.style.cssText = 'margin:0 0 10px;font-size:16px;font-weight:600;';
  dialog.append(heading);

  if (request.summary) {
    const summary = doc.createElement('p');
    const separator = request.summarySeparator;
    if (!separator) summary.textContent = request.summary;
    else {
      summary.dir = 'ltr';
      request.summary.split(separator).forEach((part, index) => {
        const field = doc.createElement('bdi');
        field.textContent = part;
        if (index) summary.append(separator);
        summary.append(field);
      });
    }
    summary.style.cssText = 'margin:0 0 10px;white-space:pre-line;overflow-wrap:anywhere;';
    dialog.append(summary);
  }

  if (request.quote) {
    const quote = doc.createElement('blockquote');
    quote.textContent = request.quote;
    quote.style.cssText =
      'margin:8px 0 10px;padding:8px 12px;border-left:3px solid ButtonBorder;' +
      'white-space:pre-line;overflow-wrap:anywhere;';
    dialog.append(quote);
  }

  for (const highlight of request.highlights ?? []) {
    const p = doc.createElement('p');
    p.textContent = highlight;
    p.style.cssText =
      'margin:8px 0;padding:10px;border:1px solid currentColor;border-radius:6px;' +
      'font-weight:600;white-space:pre-line;overflow-wrap:anywhere;';
    dialog.append(p);
  }

  if (request.list && request.list.items.length > 0) {
    const ul = doc.createElement('ul');
    ul.setAttribute('aria-label', request.list.label);
    ul.style.cssText = 'margin:8px 0;padding-left:20px;';
    for (const itemText of request.list.items) {
      const li = doc.createElement('li');
      li.textContent = itemText;
      li.style.cssText = 'margin:4px 0;overflow-wrap:anywhere;';
      ul.append(li);
    }
    dialog.append(ul);
  }

  for (const detail of request.details ?? []) {
    const p = doc.createElement('p');
    p.textContent = detail;
    p.style.cssText =
      'margin:6px 0;font-size:13px;opacity:0.88;white-space:pre-line;overflow-wrap:anywhere;';
    dialog.append(p);
  }

  if (request.collapsible) {
    const details = doc.createElement('details');
    details.style.cssText = 'margin:10px 0;';
    const summary = doc.createElement('summary');
    summary.textContent = request.collapsible.summary;
    summary.style.cssText = 'cursor:pointer;font-size:13px;';
    const pre = doc.createElement('pre');
    pre.textContent = request.collapsible.code;
    pre.style.cssText =
      'margin:8px 0 0;padding:10px;max-height:240px;overflow:auto;border:1px solid ButtonBorder;' +
      'border-radius:6px;font:12px/1.45 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;';
    details.append(summary, pre);
    dialog.append(details);
  }

  const feedback = options?.feedback;
  const input = feedback && doc.createElement('textarea');
  if (input && feedback) {
    const label = doc.createElement('label');
    label.textContent = feedback.label;
    input.maxLength = 512;
    input.autocomplete = 'off';
    input.rows = 2;
    input.style.cssText = 'display:block;box-sizing:border-box;width:100%;margin-top:6px;font:inherit;';
    label.append(input);
    dialog.append(label);
  }

  const actions = doc.createElement('div');
  actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px;';
  dialog.append(actions);

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (accepted: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (typeof dialog.close === 'function' && dialog.open) {
        try { dialog.close(); } catch { /* noop */ }
      }
      layer.remove();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus({ preventScroll: true });
      }
      resolve(accepted);
    };
    const onAbort = () => finish(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => finish(false), request.timeoutMs ?? 120_000);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      }
    });

    const addButton = (label: string, accepted: boolean, role: 'approve' | 'reject') => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.dataset.tanoTrustAction = role;
      btn.textContent = label;
      btn.style.cssText =
        'border:1px solid ButtonBorder;border-radius:8px;padding:7px 14px;cursor:pointer;' +
        'background:ButtonFace;color:ButtonText;font:inherit;';
      if (role === 'reject') {
        btn.autofocus = true;
      }
      btn.addEventListener('click', (event) => {
        if (settled || signal?.aborted) return;
        if ((accepted || feedback) && !event.isTrusted && !options?.allowUntrustedForTest) return;
        if (input && feedback) feedback.submit(input.value.trim());
        finish(accepted);
      });
      actions.append(btn);
      return btn;
    };

    const rejectBtn = addButton(request.rejectLabel ?? '拒绝', false, 'reject');
    addButton(request.approveLabel ?? '批准', true, 'approve');

    layer.append(dialog);
    doc.body.append(layer);
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    } else {
      dialog.setAttribute('open', '');
    }
    rejectBtn.focus({ preventScroll: true });
    dialog.scrollTop = 0;
  });
}
