// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { bindMutations } from './mutations';
import type { Transport } from '../providers';

const response = { status: 200, body: '{}', etag: 'tag', url: 'https://example.invalid' };
const update = ['PATCH', 'calendars/{collection}/events/{item}?sendUpdates=none', 'summary', 'match'];
const binding = { item: 'i', collection: 'c/a', body: { summary: 'private' }, headers: { 'If-Match': 'etag' } };

describe('plans.provider write boundaries', () => {
  it('denies redirection, missing fields, invalid guards, revoked providers, and unknown writes before dispatch', async () => {
    const controller = new AbortController();
    const transport = vi.fn<Transport>().mockResolvedValue(response);
    const mutations = vi.fn(async () => ({ contract: 1, protocol: 'google', commands: { update } }));
    const selected = { mutations };
    let current: typeof selected | undefined = selected;
    const send = bindMutations(transport, 'google', {
      signal: controller.signal, optionalCapability: <T>() => current as T,
    });
    await send('update', binding);
    expect(transport.mock.calls[0]).toEqual([
      'calendars/c%2Fa/events/i?sendUpdates=none', 'PATCH', '{"summary":"private"}',
      { 'Content-Type': 'application/json', 'If-Match': 'etag' },
    ]);
    await expect(send('update', { ...binding, headers: {} })).rejects.toThrow('版本');
    await expect(send('update', { ...binding, item: '..' })).rejects.toThrow('目标');
    await expect(send('update', { ...binding, body: { description: 'extra', summary: 'private' } })).rejects.toThrow('整次');
    await expect(send('create', binding)).rejects.toThrow('未允许');
    for (const [index, replacement] of ['DELETE', 'https://other.invalid', 'summary attendees', 'once'].entries()) {
      const changed = [...update];
      changed[index] = replacement;
      mutations.mockResolvedValueOnce({ contract: 1, protocol: 'google', commands: { update: changed } });
      await expect(send('update', binding)).rejects.toThrow('未允许');
    }
    current = undefined;
    await expect(send('update', binding)).rejects.toThrow('变更');
    current = { mutations };
    await expect(send('update', binding)).rejects.toThrow('变更');
    current = selected;
    controller.abort();
    await expect(send('update', binding)).rejects.toThrow();
    expect(mutations.mock.calls.every(args => !args.length)).toBe(true);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('fails closed when a previously selected provider hangs or disappears during a call', async () => {
    vi.useFakeTimers();
    try {
      const transport = vi.fn<Transport>();
      const ctx = { signal: new AbortController().signal, optionalCapability: <T>() => current as T };
      const current = { mutations: vi.fn(() => new Promise<never>(() => {})) };
      const send = bindMutations(transport, 'google', ctx);
      const rejected = expect(send('update',binding)).rejects.toThrow('未发出');
      await vi.advanceTimersByTimeAsync(1000);
      await rejected;
      expect(transport).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it('enforces read-only ICS and CalDAV create preconditions', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue(response);
    await expect(bindMutations(transport,'ics')('update',binding)).rejects.toThrow('未允许');
    const dav = bindMutations(transport,'caldav');
    const record = {resource:'https://example.invalid/new.ics',body:'BEGIN:VCALENDAR'};
    await expect(dav('create',record)).rejects.toThrow('幂等');
    await dav('create',{...record,headers:{'If-None-Match':'*','Content-Type':'text/calendar'}});
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
