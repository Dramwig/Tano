// SPDX-License-Identifier: Apache-2.0
import { it, expect } from 'vitest';
import { persistenceChallenge } from './challenge';

it('substitutes an input and all its witnesses without changing action IDs or the approved case', () => {
  const plan = { id: 'demo', steps: [{ node: 'add', action: 'press', value: '苹果' },
    { node: 'fruit', label: '数量一 苹果' }, { node: 'host', action: 'restart' }, { node: 'fruit', label: '苹果' }] };
  const a = persistenceChallenge(plan)!;
  const b = persistenceChallenge(plan)!;
  expect(a.witness).not.toEqual(b.witness);
  expect(a.plan.steps[0].value).toBe(a.witness);
  expect(a.plan.steps[1].label).toBe('数量一 ' + a.witness);
  expect(a.plan.steps[3]).toEqual({ node: 'fruit', label: a.witness });
  expect(plan.steps[0].value).toBe('苹果');
  expect(persistenceChallenge({ id: plan.id, steps: plan.steps.slice(0,2) })).toBeUndefined();
});

it('keeps field headings intact while varying an unambiguous persisted value', () => {
  const plan = { id: 'demo', steps: [
    { node: 'category', action: 'press', value: '数量' },
    { node: 'add', action: 'press', value: '苹果' },
    { node: 'item', label: '数量 苹果' }, { node: 'host', action: 'restart' },
    { node: 'item', label: '数量 苹果' }, { node: 'summary', label: '数量：苹果' },
  ] };
  const challenge = persistenceChallenge(plan)!;
  expect(challenge.plan.steps[0].value).toBe('数量');
  expect(challenge.plan.steps[5].label).toBe('数量：' + challenge.witness);
});
