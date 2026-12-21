// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';
import { authorizeNativeModel } from './desktop';
import { createSeedModelClient } from './index';

vi.mock('../../platform/native-bridge', () => ({ createNativeChannel: () => ({}), nativeInvoke: vi.fn() }));
afterEach(() => { vi.useRealTimers(); });

const config = { protocol:'openai' as const, baseUrl:'https://example.invalid/v1', model:'fixture' };
function fixture(token = 'fixture') {
  const calls: string[] = [];
  const invoke = async <T>(name: string, args?: unknown): Promise<T> => {
    calls.push(name);
    if (name === 'models_authorize') return token as T;
    if (name === 'models_complete') {
      (args as {channel:{onmessage:(data:number[])=>void}}).channel.onmessage([]);
      return 200 as T;
    }
    return undefined as T;
  };
  return {calls, authorize: () => authorizeNativeModel(config, undefined, invoke)};
}

it('keeps a budget-bound reviewer across turns but respects explicit revocation', async () => {
  vi.useFakeTimers();
  const {calls,authorize} = fixture('review-budget:fixture');
  const transport = await authorize();
  const send = () => transport.send(config,'{}',new AbortController().signal);
  for (let n=0;n<12;n++) await send();
  vi.setSystemTime(Date.now()+1900000);
  expect(transport.remainingRequests).toBeUndefined();
  expect((await send()).status).toBe(200);
  transport.revoke();
  await expect(send()).rejects.toThrow();
  expect(calls.filter(c=>c==='models_authorize')).toHaveLength(1);
  expect(calls.filter(c=>c==='models_complete')).toHaveLength(13);
  expect(calls.at(-1)).toBe('models_cancel');
});

it('expires without another IPC request and cannot revive on clock rollback', async () => {
  vi.useFakeTimers();
  const {calls,authorize} = fixture();
  const transport = await authorize();
  const client = createSeedModelClient();
  client.authorizeDesktop(config, transport);
  expect(client.enabled).toBe(true);
  vi.setSystemTime(Date.now()+1800000);
  expect(client.enabled).toBe(false);
  vi.setSystemTime(Date.now()-1800000);
  expect(client.remainingRequests).toBe(0);
  await expect(transport.send(config,'{}',new AbortController().signal)).rejects.toThrow();
  expect(calls).toEqual(['models_authorize']);
});

it('shares the twelve dispatches until explicit reauthorization', async () => {
  const {calls,authorize} = fixture();
  const transport = await authorize();
  const send = () => transport.send(config,'{}',new AbortController().signal);
  for (let left = 12; left > 0; left--) {
    expect(transport.remainingRequests).toBe(left);
    expect((await send()).status).toBe(200);
  }
  await expect(send()).rejects.toThrow();
  expect(calls.filter(c=>c==='models_complete')).toHaveLength(12);
  expect((await authorize()).remainingRequests).toBe(12);
  expect(transport.remainingRequests).toBe(0);
});
