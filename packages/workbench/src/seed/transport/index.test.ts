// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { createReadOnlyTransport, type ReadOnlyBinding } from './index';

const { hasNativeCommand, nativeInvoke } = vi.hoisted(() => ({ hasNativeCommand: vi.fn(), nativeInvoke: vi.fn() }));
vi.mock('../../platform/native-bridge', () => ({ hasNativeCommand, nativeInvoke }));
function target(): ReadOnlyBinding {
  return { moduleId: 'user.reader', digest: 'b'.repeat(64), scope: 'test', uid: 7,
    config: { host: 'imap.qq.com', port: 993, tls: true, profile: 'imap.inbox.v1' } };
}
it('does not invoke host commands when the transport is unlinked', async () => {
  hasNativeCommand.mockResolvedValue(false);
  await expect(createReadOnlyTransport().authorize(target())).rejects.toThrow('capability-absent');
  expect(nativeInvoke).not.toHaveBeenCalled();
});
it('keeps the receipt private, snapshots identity, and drops late results after revocation', async () => {
  hasNativeCommand.mockResolvedValue(true);
  const receipt = { handle: 'fixture-only', generation: 1 };
  let complete!: (response: unknown) => void;
  nativeInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'readonly_configured') return true;
    if (cmd === 'readonly_authorize') return receipt;
    if (cmd === 'readonly_request') return new Promise(resolve => { complete = resolve; });
    if (cmd === 'readonly_revoke') return;
    throw new Error('unexpected command');
  });
  const binding = target();
  const pending = createReadOnlyTransport().authorize(binding);
  binding.uid = 123;
  const session = await pending;
  expect(Object.keys(session)).toEqual(['request', 'revoke']);
  const request = session.request({ op: 'search' });
  expect(nativeInvoke).toHaveBeenCalledWith('readonly_request', { binding: target(), receipt, input: { op: 'search' } });
  const first = session.revoke();
  expect(session.revoke()).toBe(first);
  await first;
  complete({ uidValidity: 2, uids: [7] });
  await expect(request).rejects.toThrow('revoked');
  await expect(session.request({ op: 'search' })).rejects.toThrow('revoked');
  expect(nativeInvoke.mock.calls.map(([cmd]) => cmd)).toEqual(['readonly_configured', 'readonly_authorize', 'readonly_request', 'readonly_revoke']);
});

it.each(['unchanged', 'changed', 'wrong mailbox', 'revoked'])('independently checks Seen before releasing a body: %s', async mode => {
  const { checkedSession } = await import('./checked');
  const stop = new AbortController();
  const report = vi.fn();
  const revoke = vi.fn(async () => {});
  const ops: string[] = [];
  const checked = checkedSession({ revoke, async request(input) {
    ops.push(input.op);
    if (input.op === 'peek' && mode === 'revoked') stop.abort();
    return { uid: 7, uidValidity: mode === 'wrong mailbox' && ops.length === 3 ? 2 : 1,
      flags: mode === 'changed' && ops.length === 3 ? ['\\Seen'] : [], bodyBase64: 'YQ==' };
  } }, 7, stop.signal, report);
  const read = () => checked.request({ op: 'peek', uid: 7, uidValidity: 1 });
  if (mode === 'unchanged') {
    await expect(read()).resolves.toMatchObject({ bodyBase64: 'YQ==' });
    expect(report).toHaveBeenLastCalledWith('verified');
  } else {
    await expect(read()).rejects.toThrow();
    await expect(read()).rejects.toThrow();
    expect(report).toHaveBeenLastCalledWith(mode === 'revoked' ? 'checking' : 'failed');
    expect(revoke).toHaveBeenCalledTimes(1);
  }
  expect(ops).toEqual(mode === 'revoked' ? ['flags', 'peek'] : ['flags', 'peek', 'flags']);
});

it.each(['search', 'flags', 'peek'] as const)('drops %s results if the checked session closes mid-request', async op => {
  const { checkedSession } = await import('./checked');
  const report = vi.fn();
  const revoke = vi.fn(async () => {});
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const checked = checkedSession({ revoke, async request(input) {
    if (input.op === op) await pending;
    return { uidValidity: 1, uid: 7, flags: [], bodyBase64: 'YQ==' };
  } }, 7, new AbortController().signal, report);
  const result = checked.request(op === 'search' ? { op } : { op, uid: 7, uidValidity: 1 });
  await Promise.resolve();
  await checked.revoke();
  finish();
  await expect(result).rejects.toThrow('失效');
  await expect(checked.request({ op: 'search' })).rejects.toThrow('失效');
  expect(report).not.toHaveBeenCalledWith('verified');
  expect(report).not.toHaveBeenCalledWith('failed');
  expect(revoke).toHaveBeenCalledTimes(1);
});

it.each(['configured','authorize','active'])('honors lifetime cancellation during %s', async phase => {
  const stop = new AbortController();
  const calls: string[] = [];
  hasNativeCommand.mockResolvedValue(true);
  nativeInvoke.mockImplementation(async (cmd: string) => {
    calls.push(cmd);
    if (cmd === 'readonly_' + phase) stop.abort();
    if (cmd === 'readonly_configured') return true;
    if (cmd === 'readonly_authorize') return { handle: 'fixture-only', generation: 1 };
    if (cmd === 'readonly_revoke') return;
    throw new Error('unexpected native command');
  });
  const pending = createReadOnlyTransport().authorize(target(), stop.signal);
  if (phase === 'active') {
    const session = await pending;
    stop.abort();
    await expect(session.request({ op: 'search' })).rejects.toThrow('revoked');
    await session.revoke();
  } else {
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  }
  expect(calls).toEqual(phase === 'configured' ? ['readonly_configured'] :
    ['readonly_configured','readonly_authorize','readonly_revoke']);
});

it('requires a distinct host press for listing and each body read', async () => {
  const { privateReadGate } = await import('./private');
  const request = vi.fn(async () => ({ uids: [5,7], uidValidity: 9 }));
  const gate = privateReadGate({list:'list',open:'open'}, { request, revoke:vi.fn() }, 7);
  const peek = () => gate.request({op:'peek',uidValidity:9,uid:7});
  const list = () => gate.request({op:'search'});
  await expect(list()).rejects.toThrow();
  expect(gate.press('open')).toBe(false);
  expect(gate.press('list')).toBe(true);
  const pending = list();
  expect(gate.press('open')).toBe(false);
  await pending;
  await expect(list()).rejects.toThrow();
  gate.press('unrelated');
  await expect(peek()).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  expect(gate.press('open')).toBe(true);
  await peek();
  await expect(peek()).rejects.toThrow();
  expect(gate.press('open')).toBe(true);
  await peek();
  expect(request).toHaveBeenCalledTimes(3);
});

it('blocks stale selections after a failed or missing search result', async () => {
  const { privateReadGate } = await import('./private');
  const request = vi.fn().mockResolvedValueOnce({uids:[7],uidValidity:9})
    .mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({uids:[8],uidValidity:9});
  const gate = privateReadGate({list:'list',open:'open'}, {request,revoke:vi.fn()}, 7);
  const list = () => { gate.press('list'); return gate.request({op:'search'}); };
  await list();
  expect(gate.press('open')).toBe(true);
  await expect(list()).rejects.toThrow('network');
  expect(gate.press('open')).toBe(false);
  await list();
  expect(gate.press('open')).toBe(false);
});
