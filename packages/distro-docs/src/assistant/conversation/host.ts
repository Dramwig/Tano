// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import { getActivePinia } from 'pinia';
import { shallowRef, type Component } from 'vue';
import type { AssistantProposal } from '@tano.page/protocol';
import type { Json } from '@tano.page/protocol/assistant-conversation';

export type ConversationDecision = 'apply' | 'undo' | 'details';
export interface ConversationDialog {
  action: ConversationDecision;
  proposal: AssistantProposal;
  finish(accepted: boolean): void;
}
export function createConversationChrome(anchor: Component, enable: () => Promise<void>, restore: () => Promise<void>) {
  const version = shallowRef('');
  const selected = shallowRef(false);
  const dialog = shallowRef<ConversationDialog>();
  const states = new Map<string, Json>();
  function inspect(action: ConversationDecision, proposal: AssistantProposal, signal: AbortSignal) {
    if (dialog.value || signal.aborted || !selected.value) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      const cancel = () => finish(false);
      function finish(accepted: boolean) {
        if (dialog.value?.finish !== finish) return;
        dialog.value = undefined;
        signal.removeEventListener('abort', cancel);
        resolve(accepted);
      }
      dialog.value = { action, proposal, finish };
      signal.addEventListener('abort', cancel, { once: true });
    });
  }
  function select(value: boolean) {
    selected.value = value;
    if (!value) dialog.value?.finish(false);
  }
  return { anchor, version, selected, dialog, select, enable, restore, inspect, states };
}
export type ConversationChrome = ReturnType<typeof createConversationChrome>;
const instances = new WeakMap<Pinia, ConversationChrome>();
export function registerConversationChrome(pinia: Pinia, chrome: ConversationChrome) {
  instances.set(pinia, chrome);
  return () => { if (instances.get(pinia) === chrome) instances.delete(pinia); };
}
export function useConversationChrome() {
  const pinia = getActivePinia();
  return pinia && instances.get(pinia);
}
