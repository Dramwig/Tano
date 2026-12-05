// SPDX-License-Identifier: Apache-2.0

export interface RecoveryCopy {
  title: string;
  recentErrors: string;
  restart: string;
  restoreAgent: string;
  copyErrors: string;
  copyFailed: string;
}

const defaultCopy: RecoveryCopy = {
  title: 'Startup failed',
  recentErrors: 'Recent errors',
  restart: 'Restart',
  restoreAgent: 'Restore factory Agent',
  copyErrors: 'Copy error details',
  copyFailed: 'Copy failed. Copy the selected error details manually.',
};

export function renderRecovery(
  host: HTMLElement,
  reason: string,
  errors: readonly string[],
  copyOverride?: Partial<RecoveryCopy>,
  restart?: () => void,
  restoreAgent?: () => void,
  actions: readonly { label: string; run(): void }[] = [],
): void {
  const copy = { ...defaultCopy, ...copyOverride };
  const details = errors.length ? [reason, '', copy.recentErrors, ...errors].join('\n') : reason;
  try {
    const doc = host.ownerDocument;
    const shell = doc.createElement('main');
    shell.style.cssText =
      'box-sizing:border-box;min-height:100dvh;padding:32px;background:var(--paper,#fff);color:var(--text,#222);font:14px/1.6 system-ui,sans-serif';
    const title = doc.createElement('h1');
    title.textContent = copy.title;
    const log = doc.createElement('pre');
    log.textContent = details;
    log.style.cssText = 'max-width:70ch;white-space:pre-wrap;overflow-wrap:anywhere';
    const buttons = doc.createElement('div');
    buttons.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';

    function addButton(label: string, action: () => void) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.style.cssText =
        'padding:6px 12px;border:1px solid var(--line,#aaa);border-radius:4px;background:var(--paper,#fff);color:inherit;font:inherit;cursor:pointer';
      button.addEventListener('click', action);
      buttons.append(button);
    }

    const status = doc.createElement('p');
    status.setAttribute('role', 'status');
    addButton(copy.restart, restart ?? (() => doc.defaultView?.location.reload()));
    if (restoreAgent) addButton(copy.restoreAgent, restoreAgent);
    for (const action of actions) addButton(action.label, action.run);
    addButton(copy.copyErrors, async () => {
      try {
        const clipboard = doc.defaultView?.navigator.clipboard;
        if (!clipboard) throw new Error('Clipboard unavailable');
        await clipboard.writeText(details);
        status.textContent = '';
      } catch {
        doc.getSelection()?.selectAllChildren(log);
        status.textContent = copy.copyFailed;
      }
    });
    shell.append(title, log, buttons, status);
    host.replaceChildren(shell);
  } catch {
    host.textContent = `${copy.title}\n${details}`;
  }
}
