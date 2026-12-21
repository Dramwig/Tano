// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { CapabilityCaller } from '@tano.page/kernel';
import { isConversationSnapshot } from '@tano.page/protocol/assistant-conversation';
import { factoryAgentChat } from './factory';
import { createSeedSession } from './session';

function caller(options: { candidate?: boolean; user?: boolean } = {}) {
  const controller = new AbortController();
  const caller: CapabilityCaller = {
    phase: options.candidate ? 'candidate' : 'active',
    manifest: { ...factoryAgentChat.manifest, origin: options.user ? 'user' : 'factory' },
    signal: controller.signal,
  };
  return { caller, controller };
}

describe('seed session projection', () => {
  it('exposes only the candidate sample until activation and rejects stale callers', async () => {
    const send = vi.fn(async () => '<img src=x>');
    const session = createSeedSession({ send, stop() {} }, () => false);
    const active = caller();
    const api = session.forCaller(active.caller);
    api.send('my private goal', []);
    await Promise.resolve();
    api.setDraft('private draft', []);
    const before = api.snapshot();
    expect(isConversationSnapshot(before)).toBe(true);
    expect(before.messages[1].parts[0]).toMatchObject({ html: '<pre>&lt;img src=x&gt;</pre>' });
    const candidate = session.forCaller(caller({ candidate: true }).caller);
    expect(JSON.stringify(candidate.snapshot())).not.toContain('private');
    expect(() => candidate.readPart('1', 0, 0)).toThrow();
    expect(() => candidate.send('unsafe', [])).toThrow();
    active.controller.abort();
    expect(() => api.send('unsafe', [])).toThrow();
    const replaced = session.forCaller(caller({ user: true }).caller);
    expect(replaced.snapshot()).toEqual(before);
    expect(replaced.send('changed goal', [])).toMatchObject({ ok: false });
    expect(replaced.applyProposal('unknown')).toMatchObject({ ok: false });
    expect(send).toHaveBeenCalledTimes(1);
    session.destroy();
    expect(() => replaced.snapshot()).toThrow();
  });

  it('keeps the queue outside the view and cancels outstanding work on stop', async () => {
    const send = vi.fn(async (_text: string) => 'reply');
    const stop = vi.fn();
    const session = createSeedSession({ send, stop }, () => true);
    const first = caller();
    const api = session.forCaller(first.caller);
    api.send('one', []);
    api.send('two', []);
    first.controller.abort();
    const active = caller({ user: true }).caller;
    const replacement = session.forCaller(active);
    expect(replacement.snapshot().run).toEqual({ queued: 1, state: 'running', canStop: true });
    const emit = vi.fn();
    const unsubscribe = session.subscribe(active, emit);
    await vi.waitFor(() => expect(emit).toHaveBeenCalled());
    expect(emit).toHaveBeenCalledWith('conversation.snapshot', expect.objectContaining({ run: { queued: 0, state: 'idle', canStop: false } }));
    expect(send.mock.calls).toEqual([['one'], ['two']]);
    replacement.send('three', []);
    replacement.send('four', []);
    replacement.stop();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(3);
    expect(stop).toHaveBeenCalledOnce();
    unsubscribe();
    session.destroy();
  });

  it('bounds draft chunks and view state and rejects draft changes during transfer', () => {
    const session = createSeedSession({ send: async () => '', stop() {} }, () => false);
    const api = session.forCaller(caller().caller);
    expect(api.writeDraftChunk('1', 0, 'x'.repeat(2049))).toMatchObject({ ok: false });
    api.writeDraftChunk('1', 0, 'x'.repeat(2048));
    api.writeDraftChunk('1', 2048, '结尾');
    api.finishDraft('1', 'setDraft', []);
    const draft = api.snapshot().draft;
    if (!('continuation' in draft)) throw new Error('Expected continuation');
    expect(api.readDraft(draft.continuation, 2048)).toEqual({ text: '结尾', next: null });
    api.writeDraftChunk('2', 0, 'lost');
    api.setDraft('changed', []);
    expect(api.finishDraft('2', 'setDraft', [])).toMatchObject({ ok: false });
    expect(api.snapshot().draft.text).toBe('changed');
    expect(api.setViewState('过'.repeat(2048))).toMatchObject({ ok: false });
    expect(api.setViewState({ folded: [] })).toMatchObject({ ok: true });
    expect(api.snapshot().viewState).toEqual({ folded: [] });
    session.destroy();
  });

  it('discards pending goals when the host changes authorization', async () => {
    const send = vi.fn(async () => 'reply');
    const session = createSeedSession({ send, stop() {} }, () => true);
    const api = session.forCaller(caller().caller);
    api.send('first', []);
    api.send('sensitive', []);
    session.clearQueue();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    expect(api.snapshot().run).toMatchObject({ queued: 0, state: 'idle' });
    session.destroy();
  });

  it('requires agent.chat binding, with structured optional cross-domain declarations', () => {
    expect(factoryAgentChat.manifest.requires).toEqual([
      { name: 'assistant.session', optional: true },
      { name: 'assistant.conversation', config: {}, optional: true },
    ]);
    const session = createSeedSession({ send: async () => '', stop() {} }, () => true);
    const active = caller().caller;
    expect(() => session.forCaller({ ...active, manifest: { ...active.manifest, id: 'unrelated' } })).toThrow();
    expect(() => session.forCaller({ ...active, manifest: { ...active.manifest, requires: [] } })).toThrow();
    session.destroy();
  });
});
