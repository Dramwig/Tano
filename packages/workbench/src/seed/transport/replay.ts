// SPDX-License-Identifier: Apache-2.0
import type { SandboxedModulePackage } from '@tano.page/kernel';
import type { Specification } from '../evaluation';
import { openPrivate, privateControls } from './private';
import { renderPrivate } from './view';

// Preserve the public example, then vary mailbox identity, selection, list and
// body together. The same challenge is shared by the baseline and candidate.
export const privateEvaluator = 'seed-private/4';
export const listPattern = /\b41([、,，] *)42\b/;
function samples(challenge: string) {
  const nonce = challenge.replaceAll('-', '');
  const first = 1000 + parseInt(nonce.slice(0, 6), 16);
  const uids = Array.from({length:20}, (_,i) => first + i * 32 + parseInt(nonce[i], 16));
  const selected = uids[1 + parseInt(nonce.slice(20, 24), 16) % (uids.length - 2)];
  return [
    { uids: [41, 42], selected: 42, validity: 7, text: 'Read only', headers: '' },
    { uids, selected, validity: 100 + parseInt(nonce.slice(-7), 16),
      text: 'Read only ' + challenge,
      // Force the plaintext into a later transport chunk using valid short header lines.
      headers: ('X-Fixture: ' + 'x'.repeat(64) + '\r\n').repeat(500) },
  ];
}

export async function evaluatePrivate(pkg: SandboxedModulePackage, digest: string, plan: Specification, cancel?: AbortSignal,
  challenge = crypto.randomUUID()) {
  const deadline = AbortSignal.any([AbortSignal.timeout(30000), ...(cancel ? [cancel] : [])]);
  const rows = [];
  for (const sample of samples(challenge)) {
    const row = await replay(pkg, digest, plan, sample, deadline);
    rows.push(row);
    if (!row.ok) break;
  }
  const failure = rows.find(row => !row.ok);
  return { digest, ...(failure && { phase: rows.length === 1 ? 'public replay' : 'variable replay',
    issue: failure.issue, node: plan.steps[failure.passed]?.node,
    ...(rows.length === 1 && { progress: failure.progress }) }),
    total: plan.steps.length * 2, passed: rows.reduce((n, row) => n + row.passed, 0),
    ms: rows.reduce((n, row) => n + row.ms, 0), ok: rows.length === 2 && rows.every(row => row.ok) };
}

async function replay(pkg: SandboxedModulePackage, digest: string, plan: Specification,
  sample: ReturnType<typeof samples>[number], cancel?: AbortSignal) {
  const { uids, selected, validity, text, headers } = sample;
  const bodyBase64 = btoa(headers + 'Content-Type: text/plain\r\n\r\n' + text);
  const start = performance.now();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000), ...(cancel ? [cancel] : [])]);
  let passed = 0;
  let issue = 'private view startup';
  // Use the same host renderer as the private dialog. The detached output
  // receives only synthetic data and never grants a real mailbox session.
  const output = document.createElement('section');
  const controls = privateControls(plan);
  let tree: Parameters<typeof renderPrivate>[1] | undefined;
  let rendered: ReturnType<typeof renderPrivate> | undefined;
  const actionable = (id: string) => tree?.actions.get(id)?.has('press') && rendered?.get(id)?.localName === 'button';
  let calls = 0;
  let invalid = false;
  let presses = 0;
  let listed = false;
  const chunks = new Set<number>();
  const sequence = ['search', 'flags', 'peek', 'flags'];
  // Only the public sample may report fixed protocol milestones. Never send
  // Worker errors, displayed labels, message contents or variable inputs.
  const result = (ok: boolean) => ({
    digest, passed, issue, total: plan.steps.length, ok, ms: Math.ceil(performance.now() - start),
    progress: { completed:sequence.slice(0,calls), outOfOrder:invalid, readFromStart:chunks.has(0) },
  });
  try {
    const app = await openPrivate(pkg, digest, {
      async request(input) {
        if (invalid || input.op !== sequence[calls] || (calls === 0 ? presses !== 1 : !listed || presses < 2)) {
          invalid = true;
          throw new Error('顺序不匹配');
        }
        calls++;
        if (input.op === 'search') return { uidValidity: validity, uids };
        return { uidValidity: validity, uid: selected, flags: headers ? ['\\Seen'] : [], ...(input.op === 'peek' && { bodyBase64 }) };
      },
      async revoke() {},
    }, selected, signal, controls, value => {
      rendered = renderPrivate(output, value, signal, () => {}, controls);
      tree = value;
    }, offset => {
      if (calls >= 3) chunks.add(offset);
    });
    for (const step of plan.steps) {
      const until = performance.now() + 3000;
      for (;;) {
        signal.throwIfAborted();
        const node = tree?.nodes.find(n => n.id === 'seed:' + plan.id + ':' + step.node);
        const element = rendered?.get(step.node);
        const expected = step.label === 'Read only' ? text :
          step.label?.replace(listPattern, (_, separator: string) => uids.join(separator));
        issue = !node ? 'missing node' : step.action ? 'action' : 'label mismatch';
        if (node && element && (step.action ? step.action === 'press' && actionable(step.node)
          : expected === node.label && expected === element.textContent)) {
          if (step.action) {
            // Hold the list open before the second press so background reads cannot
            // pass merely by completing while the next action is being dispatched.
            if (presses === 1) {
              await new Promise(resolve => setTimeout(resolve, 700));
              signal.throwIfAborted();
              if (!actionable(step.node)) return result(false);
            }
            presses++;
            app.press(step.node);
          } else if (step.label && listPattern.test(step.label)) {
            listed = calls === 1 && presses === 1;
          }
          break;
        }
        if (performance.now() >= until) return result(false);
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      passed++;
    }
    let covered = 0;
    for (const offset of [...chunks].sort((a,b) => a-b)) {
      if (offset > covered) break;
      covered = offset + 49152;
    }
    const read = covered >= bodyBase64.length;
    issue = !read ? 'body not read' : 'request sequence';
    return result(!invalid && listed && read && calls === sequence.length && plan.steps.some(step => step.label === 'Read only'));
  } catch { return result(false); }
  finally { controller.abort(); }
}
