// SPDX-License-Identifier: Apache-2.0
import { createSandboxExecutor, viewFrame, type ViewFrame } from '@tano.page/kernel/dom';
import { resolvedTheme } from '../../appearance/theme';
import product from '../../kernel-host/kernel/tano-view-client.js?raw';
import probe from './frame-check.js?raw';
import type { Specification } from '../evaluation';

export function createViewProbe() {
  let issue = 'unknown';
  let disconnected = false;
  let frame: ViewFrame | undefined;
  const nonce = crypto.randomUUID();
  let resolve: ((ok: boolean) => void) | undefined;
  const executor = createSandboxExecutor({
    createView(container, ui, state, send, fail, log, options) {
      frame = viewFrame(container, ui, state, async value => {
        if (value && typeof value === 'object' && !Array.isArray(value) && value.nonce === nonce) {
          issue = typeof value.issue === 'string' && ['hidden', 'missing', 'input', 'text'].includes(value.issue) ? value.issue : 'unknown';
          resolve?.(value.ok === true);
          return;
        }
        await send(value);
      }, error => { disconnected = true; fail(error); }, log, { ...options, scriptsOnly: true, theme: resolvedTheme,
        clientSource: product + '\n' + probe.replace('__NONCE__', JSON.stringify(nonce)) });
      return frame;
    },
  });
  async function check(step: Specification['steps'][number]) {
    if (!frame) throw new Error('缺少交互视图');
    return new Promise<boolean>((done, reject) => {
      const timer = setTimeout(() => { resolve = undefined; reject(new Error('视图检查超时')); }, 1000);
      resolve = ok => { clearTimeout(timer); resolve = undefined; done(ok); };
      frame!.update({ ...step, nonce });
    });
  }
  return { executor, check, issue: () => disconnected ? 'disconnected' : issue };
}
