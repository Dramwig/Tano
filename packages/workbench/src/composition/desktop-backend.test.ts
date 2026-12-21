// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { INSTALL_LOCK } from './install-lock';
import { afterEach, expect, it, vi } from 'vitest';
import * as native from '../platform/native-bridge';
import { createDesktopProfileBackend } from './desktop-backend';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('serializes the profile transaction with seed installations and passes a base hash to native publication', async () => {
  const request = vi.fn((_id: string, task: () => Promise<unknown>) => task());
  vi.stubGlobal('navigator', { locks: { request } });
  const invoke = vi.spyOn(native, 'nativeInvoke').mockResolvedValue(true);
  const backend = createDesktopProfileBackend('tano.document-workbench');
  const hash = 'a'.repeat(64);
  await backend.exclusive(async () => {
    await backend.stage(hash, '{}');
    await expect(backend.publish(null, hash, () => { throw new Error('stale source'); })).rejects.toThrow(/stale source/);
    expect(await backend.publish(null, hash)).toBe(true);
  });
  expect(request).toHaveBeenCalledWith(INSTALL_LOCK, expect.any(Function));
  expect(invoke.mock.calls).toEqual([
    ['host_profile_store', { distroId: 'tano.document-workbench', operation: { op: 'stage', hash, text: '{}' } }],
    ['host_profile_store', { distroId: 'tano.document-workbench', operation: { op: 'publish', baseHash: null, hash } }],
  ]);
  expect(() => createDesktopProfileBackend('../unsafe')).toThrow();
});

it('does not write unlocked and unsubscribes without racing installation', async () => {
  vi.stubGlobal('navigator', {});
  const backend = createDesktopProfileBackend('other');
  const task = vi.fn();
  await expect(backend.exclusive(task)).rejects.toThrow();
  expect(task).not.toHaveBeenCalled();
  const unlisten = vi.fn();
  vi.spyOn(native, 'nativeListen').mockResolvedValue(unlisten);
  const stop = backend.subscribe(task);
  stop();
  stop();
  await Promise.resolve();
  expect(unlisten).toHaveBeenCalledOnce();
  expect(task).not.toHaveBeenCalled();
});
