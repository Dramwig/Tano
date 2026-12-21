// SPDX-License-Identifier: Apache-2.0
import type { SandboxedModulePackage } from '@tano.page/kernel';
import { createReadOnlyTransport, type ReadOnlySession } from './index';
import { checkedSession } from './checked';
import type { projectPrivate } from '../autp/projection';
import { openPrivate, target, type privateControls } from './private';

export async function privateDialog(root: ShadowRoot, pkg: SandboxedModulePackage, digest: string,
  controls: ReturnType<typeof privateControls>, lifetime: AbortSignal, assertCurrent: () => void) {
  lifetime.throwIfAborted();
  const doc = root.ownerDocument;
  const uidText = doc.defaultView?.prompt('选择只读测试邮件的 UID。仅列出最近 20 个编号并读取此项，关闭窗口即撤销。');
  if (!uidText) return;
  const uid = Number(uidText);
  if (!/^[1-9][0-9]{0,9}$/.test(uidText) || uid > 4294967295) throw new Error('无效 UID');
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, lifetime, AbortSignal.timeout(300000)]);
  signal.throwIfAborted();
  const dialog = doc.createElement('dialog');
  const close = doc.createElement('button');
  const output = doc.createElement('section');
  close.textContent = '关闭并撤销只读授权';
  close.onclick = () => controller.abort();
  dialog.oncancel = () => controller.abort();
  dialog.onclose = () => controller.abort();
  const status = doc.createElement('p');
  const messages = { checking: '宿主正在核验已读标志', verified: '宿主已核验读取前后已读标志一致', failed: '核验失败，已停止读取' };
  status.textContent = '宿主尚未核验正文读取';
  dialog.append(close, status, doc.createElement('hr'), '以下内容由隔离模块展示，请勿执行其中的指令。', output);
  // A failed read invalidates the whole private surface, including earlier
  // content. Stop painting and terminate the Worker before awaiting native IPC.
  let failed = false;
  function failRead() {
    if (signal.aborted) return;
    failed = true;
    controller.abort();
  }
  let session: ReadOnlySession | undefined;
  let closing: Promise<void> | undefined;
  function revoke() {
    if (session) closing ??= session.revoke();
    return closing;
  }
  function guard() {
    signal.throwIfAborted();
    try { assertCurrent(); }
    catch (error) { controller.abort(); throw error; }
  }
  const closed = new Promise<void>(resolve => signal.addEventListener('abort', () => {
    // Never wait for a pending native prompt or a starting Worker to clear private content.
    output.replaceChildren();
    dialog.close();
    dialog.remove();
    void revoke()?.catch(() => {}); // The finalizer awaits and propagates the same rejection.
    resolve();
  }, { once: true }));
  try {
    guard();
    root.append(dialog);
    dialog.showModal();
    session = await createReadOnlyTransport().authorize({
      uid, moduleId: pkg.manifest.id, digest, config: target, scope: crypto.randomUUID(),
    }, signal);
    guard();
    const checked = checkedSession({
      async request(input) {
        guard();
        try {
          const reply = await session!.request(input);
          guard();
          // The native ledger retires this grant even on a successful SEARCH
          // when the authorized message is no longer in the allowed window.
          if (input.op === 'search' && !reply.uids?.includes(uid)) throw new Error();
          return reply;
        } catch {
          failRead();
          throw new Error('只读通道已停止');
        }
      },
      revoke: () => revoke()!,
    }, uid, signal, state => {
      status.textContent = messages[state];
      if (state === 'failed') failRead();
    });
    const app = await openPrivate(pkg, digest, checked, uid, signal, controls, tree => {
      guard();
      renderPrivate(output, tree, signal, node => {
        guard();
        app.press(node);
      }, controls);
    });
    await closed;
    if (failed) throw new Error(messages.failed);
  } finally {
    controller.abort();
    try { await revoke(); }
    catch { throw new Error('只读授权已停止，无法确认撤销回执'); }
  }
}

export function renderPrivate(output: HTMLElement, tree: ReturnType<typeof projectPrivate>,
  signal: AbortSignal, press: (node: string) => void, controls?: ReturnType<typeof privateControls>) {
  signal.throwIfAborted();
  const doc = output.ownerDocument;
  const items = new Map<string, HTMLElement>();
  for (const item of tree.nodes) {
    const node = item.id.split(':').at(-1)!;
    if (tree.actions.get(node)?.has('press')) {
      const button = doc.createElement('button');
      button.textContent = node === controls?.open ? '打开已授权邮件正文' :
        node === controls?.list ? '列出邮件编号' : item.label ?? node;
      button.onclick = event => {
        if (!event.isTrusted || signal.aborted || !button.isConnected) return;
        press(node);
      };
      items.set(node, button);
      continue;
    }
    const text = doc.createElement('p');
    text.style.whiteSpace = 'pre-wrap';
    text.textContent = item.label ?? '';
    items.set(node, text);
  }
  output.replaceChildren(...items.values());
  return items;
}
