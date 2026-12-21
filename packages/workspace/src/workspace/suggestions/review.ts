// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import { shallowRef } from 'vue';
import type { AssistantPreview, DocumentSuggestion } from '@tano.page/protocol';
import type { CommentChange } from '../workspace-comments';
import type { SuggestionState } from '../workspace-suggestions';
import { projectSuggestions } from './projection';

export interface Session {
  scope: { id: string; path: string; epoch: number };
  fileId: string;
  state?: SuggestionState;
  records: DocumentSuggestion[];
  mode: boolean;
  loading: boolean;
  saving: boolean;
  reviewing: boolean;
  error: string;
  previews: Record<string, AssistantPreview>;
  viewVersion: number;
}

export interface SuggestionReview {
  get(id: string): Session | undefined;
  projection(id: string): ReturnType<typeof projectSuggestions>;
  unsaved(id: string): boolean;
  load(id: string, refresh?: boolean): Promise<unknown>;
  edit(id: string, value: string, author: { id: string; name: string }): void;
  changeReply(id: string, item: string, change: Extract<CommentChange, { type: 'reply' | 'delete' | 'edit' }>): Promise<unknown>;
  accept(id: string, item: string): Promise<unknown>;
  reject(id: string, item: string): Promise<unknown>;
  persist(session: Session): Promise<unknown>;
  preserveLocalCopy(id: string): Promise<unknown>;
}

function slot() { return shallowRef<SuggestionReview>(); }
const slots = new WeakMap<Pinia, ReturnType<typeof slot>>();
function scoped(pinia: Pinia) {
  if (!slots.has(pinia)) slots.set(pinia, slot());
  return slots.get(pinia)!;
}
export function provideSuggestionReview(pinia: Pinia, provider: SuggestionReview) {
  const current = scoped(pinia);
  if (current.value) throw new Error('已有修订建议提供方');
  current.value = provider;
  return () => { if (current.value === provider) current.value = undefined; };
}
export function useSuggestionReview(edit: (id: string, content: string) => void) {
  const current = scoped(getActivePinia()!);
  const active = () => {
    if (!current.value) throw new Error('修订建议模块已停用');
    return current.value;
  };
  return {
    current,
    get: id => current.value?.get(id),
    projection: id => current.value?.projection(id) ?? projectSuggestions('', []),
    unsaved: id => current.value?.unsaved(id) ?? false,
    load: async (id, refresh = false) => current.value?.load(id, refresh),
    edit(id, content, author) {
      if (current.value) current.value.edit(id, content, author);
      else edit(id, content);
    },
    changeReply: (...args) => active().changeReply(...args),
    accept: (...args) => active().accept(...args),
    reject: (...args) => active().reject(...args),
    persist: session => active().persist(session),
    preserveLocalCopy: id => active().preserveLocalCopy(id),
  } satisfies SuggestionReview & { current: ReturnType<typeof slot> };
}
