// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { project, projectPrivate } from './projection';

it('preserves private paragraph formatting without extending actions, state, or AUTP labels', () => {
  const label = 'first\r\nsecond\tvalue';
  const text = { id: 'body', kind: 'text', label };
  expect(projectPrivate('reader', [text]).nodes[0].label).toBe(label);
  expect(() => project('reader', [text])).toThrow();
  for (const change of [
    { actions: ['press'] }, { kind: 'button' }, { state: { summary: label } },
    { label: label + '\u202e' }, { label: label + '\0' }, { label: '\n'.repeat(257) },
  ]) expect(() => projectPrivate('reader', [{ ...text, ...change }])).toThrow();
});
