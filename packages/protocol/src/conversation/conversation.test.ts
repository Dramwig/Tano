// SPDX-License-Identifier: Apache-2.0
import Ajv from 'ajv';
import { expect, it } from 'vitest';
import { conversationSnapshotSchema, conversationPatchSchema, isConversationPatch, isConversationSnapshot, isViewState } from './index';

it('accepts and rejects the same wire fixtures with the guards and published schemas', () => {
  const ajv = new Ajv();
  const snapshot = { protocol: 1, revision: 1, session: { id: 's', title: '' }, locale: 'zh-CN',
    messages: [{ id: 'm', role: 'assistant', parts: [{ kind: 'notice', level: 'info', text: 'ready' }] }],
    draft: { text: '', mentions: [] }, run: { state: 'idle', queued: 0, canStop: false },
    hasEarlier: false, readOnly: false, viewState: null, starters: [] };
  const patch = { protocol: 1, revision: 2, sessionId: 's', operations: [{ op: 'remove', id: 'm' }] };
  for (const [guard, validate, good, bad] of [
    [isConversationSnapshot, ajv.compile(conversationSnapshotSchema), snapshot, { ...snapshot, run: { state: 'unknown' } }],
    [isConversationPatch, ajv.compile(conversationPatchSchema), patch, { ...patch, operations: [{ op: 'deleteAll' }] }],
  ] as const) {
    expect([guard(good), validate(good), guard(bad), validate(bad)]).toEqual([true, true, false, false]);
  }
  expect(isViewState({ anchor: 'm' })).toBe(true);
  expect(isViewState('汉'.repeat(1400))).toBe(false);
  expect(isViewState({ date: new Date() })).toBe(false);
  expect(isViewState(new Map())).toBe(false);
  expect(isViewState('a'.repeat(4094))).toBe(true);
  expect(isViewState('a'.repeat(4095))).toBe(false);
});
