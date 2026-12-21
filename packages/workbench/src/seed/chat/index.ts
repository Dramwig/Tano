// SPDX-License-Identifier: Apache-2.0
import type { ModuleContext } from '@tano.page/kernel';
import { createConversationBinding } from './binding';
import { createSeedSession, type SeedChatIntents } from './session';

export { factoryAgentChat } from './factory';
export type { SeedChatIntents } from './session';

/** The trusted host owns the conversation. A sandbox owns only its replaceable projection. */
export function createSeedChat(doc: Document, container: HTMLElement, intents: SeedChatIntents) {
  const surfaces = new Set<HTMLElement>();
  const session = createSeedSession(intents, text => !!doc.defaultView?.confirm('允许此对话界面向模型发送以下内容吗？\n\n' + text));
  const selected = { value: false };
  let disposed = false;
  const binding = createConversationBinding(() => {
    if (disposed) throw new Error('会话已关闭');
    const element = doc.createElement('div');
    element.dataset.sandboxTabOverlay = 'agent.chat';
    element.setAttribute('aria-label', '生成工具对话');
    element.style.cssText = 'position:absolute;inset:0;overflow:hidden;visibility:hidden;pointer-events:none;';
    element.inert = true;
    surfaces.add(element);
    container.append(element);
    return {
      element,
      setActive(active) {
        element.inert = !active;
        element.style.visibility = active ? 'visible' : 'hidden';
        element.style.pointerEvents = active ? 'auto' : 'none';
      },
      dispose() { surfaces.delete(element); element.remove(); },
    };
  }, { version: { value: '' }, selected, select(active) { selected.value = active; } });
  function dispose() {
    if (disposed) return;
    disposed = true;
    surfaces.forEach(element => element.remove());
    surfaces.clear();
    session.destroy();
  }
  return {
    wrapExecutor: binding.wrapExecutor,
    clearQueue: session.clearQueue,
    provide(ctx: ModuleContext) {
      if (disposed) throw new Error('会话已关闭');
      ctx.onDispose(dispose);
      binding.provide(ctx, session);
    },
    dispose,
  };
}
