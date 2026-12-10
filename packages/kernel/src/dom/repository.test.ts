// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { createKernelRepository } from './repository';

it('loads an ABI 1 repository and interrupted boot written before the DOM adapter', () => {
  const pkg = { manifest: { id: 'legacy', version: '1', origin: 'user', domain: 'sandboxed', abi: 1 }, worker: '' };
  const version = { pkg, approvedAt: 123, bytes: 128, hash: 'f'.repeat(64) };
  const values = new Map([
    ['tano.kernel.modules.v1', JSON.stringify({ legacy: [version], $factoryDefaults: ['agent.suite'] })],
    ['tano.kernel.boot.v1', '["legacy"]'],
  ]);
  const { moduleStore, bootGuard } = createKernelRepository({ getItem: k => values.get(k) ?? null, setItem: (k, v) => { values.set(k, v); } });
  expect(moduleStore.history('legacy')).toEqual([version]);
  expect(moduleStore.selectsFactory?.('agent.suite')).toBe(true);
  expect(bootGuard.read()).toEqual(['legacy']);
  bootGuard.setPending('legacy', false);
  expect(values.get('tano.kernel.boot.v1')).toBe('[]');
});

it('supports host-supplied neutral storage keys without breaking ABI 1 defaults', () => {
  const pkg = { manifest: { id: 'note.app', version: '1', origin: 'user' as const, domain: 'sandboxed' as const, abi: 1 as const }, worker: '' };
  const version = { pkg, approvedAt: 456, bytes: 128, hash: 'a'.repeat(64) };
  const values = new Map<string, string>();
  const { moduleStore, bootGuard } = createKernelRepository(
    { getItem: k => values.get(k) ?? null, setItem: (k, v) => { values.set(k, v); } },
    { modulesKey: 'custom.modules.v1', bootKey: 'custom.boot.v1' },
  );
  moduleStore.save('note.app', [version], 'history');
  bootGuard.setPending('note.app', true);
  expect(values.has('tano.kernel.modules.v1')).toBe(false);
  expect(values.has('tano.kernel.boot.v1')).toBe(false);
  expect(moduleStore.history('note.app')).toEqual([version]);
  expect(bootGuard.read()).toEqual(['note.app']);
});
