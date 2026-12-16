// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createKernel, STORAGE_CAPABILITY } from '@tano.page/kernel';

test('headless module lifecycle with a conditional write', async () => {
  let value = 'seed', hash = 'v1';
  const kernel = createKernel({ storage: {
    async read() { return { content: value, hash }; },
    async writeIfMatch(id, content, baseHash) {
      if (baseHash !== hash) return { ok: false, reason: 'conflict', currentHash: hash };
      value = content; hash = 'v2'; return { ok: true, hash };
    },
  } });
  const base = { version: '1', abi: 1, origin: 'factory', domain: 'trusted' };
  await kernel.load({ manifest: { ...base, id: 'source', provides: ['hello.seed'] },
    activate(ctx) { ctx.provide('hello.seed', { next: () => 'next' }); } });
  await kernel.load({ manifest: { ...base, id: 'sink', requires: [{ name: 'hello.seed' }, { name: STORAGE_CAPABILITY }] },
    async activate(ctx) {
      const storage = ctx.capability(STORAGE_CAPABILITY);
      const { hash } = await storage.read('item');
      assert.equal((await storage.writeIfMatch('item', ctx.capability('hello.seed').next(), hash)).ok, true);
      assert.equal((await storage.writeIfMatch('item', 'stale', hash)).reason, 'conflict');
    } });
  assert.equal(value, 'next');
  await kernel.unload('sink'); await kernel.unload('source');
  assert.equal(kernel.inspect().capabilities['hello.seed'], undefined);
});
