// SPDX-License-Identifier: Apache-2.0
import { SANDBOX_LIMITS } from '@tano.page/kernel';
import { expect, it } from 'vitest';
import { createPackagePackets } from './package-packets.mjs';

const byteCount = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

it('sends large module sources in bounded packets without altering their contents', () => {
  const sender = createPackagePackets(SANDBOX_LIMITS, true);
  const receiver = createPackagePackets(SANDBOX_LIMITS, true);
  const source = { worker: '// 同页💡\n'.repeat(14_000) };
  expect(byteCount(source)).toBeGreaterThan(SANDBOX_LIMITS.messageBytes);
  expect(byteCount(source)).toBeLessThan(SANDBOX_LIMITS.sourceBytes);
  const packets = sender.encode(source, true);
  expect(packets.length).toBeGreaterThan(1);
  expect(packets.every(part => byteCount(part) <= SANDBOX_LIMITS.messageBytes)).toBe(true);
  const received = packets.map(part => receiver.decode(part)).filter(Boolean);
  expect(received).toEqual([{ value: source, transferred: true }]);
  expect(receiver.decode({ type: 'pong' })).toEqual({ value: { type: 'pong' }, transferred: false });
});

it('keeps large transfers restricted, ordered and bounded', () => {
  const privileged = createPackagePackets(SANDBOX_LIMITS, true);
  const ordinary = createPackagePackets(SANDBOX_LIMITS, false);
  const source = { worker: 'x'.repeat(SANDBOX_LIMITS.messageBytes + 1) };
  expect(() => privileged.encode(source)).toThrow('size limit');
  expect(() => ordinary.encode(source, true)).toThrow('size limit');
  expect(() => privileged.encode({ worker: 'x'.repeat(privileged.maxBytes + 1) }, true)).toThrow('size limit');
  const packets = privileged.encode(source, true);
  expect(() => ordinary.decode(packets[0])).toThrow('Invalid module package transfer');
  expect(() => privileged.decode(packets[1])).toThrow('Invalid module package transfer');
  expect(privileged.decode(packets[0])).toBeUndefined();
  expect(() => privileged.decode({ type: 'pong' })).toThrow('Interrupted module package transfer');
});
