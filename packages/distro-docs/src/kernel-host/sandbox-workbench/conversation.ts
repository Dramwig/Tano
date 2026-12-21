// SPDX-License-Identifier: Apache-2.0
import type { ModuleContext } from '@tano.page/kernel';
import type { Pinia } from 'pinia';
import { createConversationSession, createConversationChrome, registerConversationChrome } from '../../assistant/conversation';
import { registerDefaultConversationFactory } from '@tano.page/workbench/kernel-host/kernel/client-kernel';
import { createOverlayLayout, createViewOverlay } from '@tano.page/workbench/kernel-host/sandbox-workbench/overlay';
import { createConversationBinding } from '@tano.page/workbench/seed/chat/binding';

const id = 'agent.chat';
export type ClientConversation = ReturnType<typeof createClientConversation>;
export function createClientConversation(doc: Document, enable: () => Promise<void>, restore: () => Promise<void>) {
  const layout = createOverlayLayout(doc);
  const chrome = createConversationChrome(layout.anchor(id), enable, restore);
  const binding = createConversationBinding(() => {
    const overlay = createViewOverlay(doc, id, id, () => '');
    return { element: overlay.element, ...layout.track(id, overlay) };
  }, chrome);
  function provide(ctx: ModuleContext, pinia: Pinia) {
    ctx.onDispose(registerConversationChrome(pinia, chrome));
    const session = createConversationSession(pinia, chrome);
    ctx.onDispose(session.destroy);
    binding.provide(ctx, session);
  }
  return { wrapExecutor: binding.wrapExecutor, provide };
}

registerDefaultConversationFactory(createClientConversation);
