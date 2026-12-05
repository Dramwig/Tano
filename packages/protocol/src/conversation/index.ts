// SPDX-License-Identifier: Apache-2.0
import { enumeration, flag, integer, list, object, string, union, viewState, type Json, type Value } from './schema';
export { isViewState, type Json } from './schema';

export const CONVERSATION_VIEW_PROTOCOL = 1;
export const CONVERSATION_WINDOW = 50;
const id = string(512, /.+/);
const label = string(1024);
const content = string(8192);
const protocol = enumeration(CONVERSATION_VIEW_PROTOCOL);
const mention = object({ id, title: label, path: label, type: enumeration('file', 'plugin') });
const draftFields = { text: content, mentions: list(mention, 32) };
const draft = union(object(draftFields), object({ ...draftFields, continuation: id }));
const run = object({ state: enumeration('idle', 'running', 'stopping'), canStop: flag, queued: integer });
const question = object({ id, title: label, options: list(label, 8), multiple: flag });
const change = object({ path: label, before: content, after: content, truncated: flag });
const part = union(
  object({ kind: enumeration('text'), text: content, html: string(16384), truncated: flag }),
  object({ kind: enumeration('tool'), id, label, status: enumeration('running', 'succeeded', 'failed', 'interrupted'), summary: label }),
  object({ kind: enumeration('proposal'), id, category: label, title: label, summary: label, custom: flag,
    status: enumeration('pending', 'applied', 'rejected', 'undone'), changes: list(change, 16), canApply: flag, canUndo: flag }),
  object({ kind: enumeration('question'), id, questions: list(question, 8), status: enumeration('pending', 'answered', 'cancelled') }),
  object({ kind: enumeration('image'), alt: label, url: string(8192, /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/) }),
  object({ kind: enumeration('notice'), level: enumeration('info', 'warning', 'error'), text: label }),
);
const message = object({ id, role: enumeration('user', 'assistant'), parts: list(part, 128) });
const starters = list(object({ id, title: label, prompt: content }), 16);
const session = object({ id: string(512), title: label });
const snapshot = object({ protocol, revision: integer, session, run, messages: list(message, CONVERSATION_WINDOW),
  draft, starters, viewState, locale: string(64), readOnly: flag, hasEarlier: flag });
const operation = union(
  object({ op: enumeration('upsert'), message }), object({ op: enumeration('remove'), id }),
  object({ op: enumeration('run'), run }), object({ op: enumeration('draft'), draft }),
);
const patch = object({ protocol, revision: integer, sessionId: string(512), operations: list(operation, 104) });

export type ConversationMention = Value<typeof mention>;
export type ConversationDraft = Value<typeof draft>;
export type ConversationPart = Value<typeof part>;
export type ConversationMessage = Value<typeof message>;
export type ConversationSnapshot = Value<typeof snapshot>;
export type ConversationPatch = Value<typeof patch>;
export const conversationSnapshotSchema = snapshot.schema;
export const conversationPatchSchema = patch.schema;
export const isConversationSnapshot = snapshot.accepts;
export const isConversationPatch = patch.accepts;

export interface ConversationIntents {
  readDraft(continuation: string, offset: number): { text: string; next: number | null };
  writeDraftChunk(transfer: string, offset: number, text: string): unknown;
  finishDraft(transfer: string, method: 'setDraft' | 'send', mentions: string[]): unknown;
  send(text: string, mentions: string[]): unknown;
  stop(): unknown;
  setDraft(text: string, mentions: string[]): unknown;
  searchMentions(query: string): ConversationMention[];
  openReference(id: string): unknown;
  applyProposal(id: string): unknown;
  rejectProposal(id: string): unknown;
  undoProposal(id: string): unknown;
  openProposal(id: string): unknown;
  answerQuestion(id: string, answers: { questionId: string; answer: string | string[] | null }[]): unknown;
  loadEarlier(beforeId: string): ConversationMessage[];
  readPart(messageId: string, partIndex: number, offset: number): { text: string; next: number | null };
  setViewState(json: Json): unknown;
  newSession(): unknown;
}
