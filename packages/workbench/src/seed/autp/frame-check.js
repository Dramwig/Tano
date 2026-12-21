// SPDX-License-Identifier: Apache-2.0
// Runs only in the disposable opaque test frame. No host capabilities.
((nonce) => {
  const normal = port.onmessage;
  const post = kernelView.postMessage;
  const find = document.querySelector.bind(document);
  const click = Function.call.bind(HTMLElement.prototype.click);
  const visible = element => {
    if (!element || !element.getClientRects().length || element.matches(':disabled')) return false;
    for (let item = element; item; item = item.parentElement) {
      const style = getComputedStyle(item);
      if (item.inert || style.visibility !== 'visible' || Number(style.opacity) === 0 || style.pointerEvents === 'none') return false;
    }
    return true;
  };
  port.onmessage = event => {
    const step = event.data?.state;
    if (event.data?.type !== 'state' || step?.nonce !== nonce) return normal.call(port, event);
    const control = find('[data-autp="' + step.node + '"]');
    let ok = visible(control);
    let issue = control ? 'hidden' : 'missing';
    if (ok && step.action) {
      if (step.value !== undefined) {
        const input = find('[data-autp-input="' + step.node + '"]');
        issue = 'input';
        ok = visible(input) && !input.readOnly;
        if (ok) {
          input.value = step.value;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      if (ok) click(control);
    } else if (ok) {
      issue = 'text';
      ok = control.innerText.trim() === step.label;
    }
    void post({ nonce, ok, issue });
  };
})(__NONCE__);
