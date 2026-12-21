// SPDX-License-Identifier: Apache-2.0
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';
import type { WorkbenchTemplatesService } from '@tano.page/workbench/shell/contributions/types';
import { attachCalendarVariables } from './template-provider';

it('registers the calendar for either activation order and releases both ends', () => {
  const pinia = createPinia();
  const registry = useWorkbenchContributions(pinia);
  const remove = vi.fn();
  const add = vi.fn((_provider: Parameters<WorkbenchTemplatesService['registerVariableProvider']>[0]) => remove);
  const service = { id: 'templates', registerVariableProvider: add } as unknown as WorkbenchTemplatesService;
  const stop = attachCalendarVariables(pinia);
  const unregister = registry.register({ id: 'templates', contributions: { services: [service] } });
  expect(add).toHaveBeenCalledOnce();
  const provider = add.mock.calls[0][0];
  const date = new Date(2026, 0, 1);
  const ctx = { date, now: date, variables: {}, weekStart: 'monday' as const };
  expect(provider.resolve('weekStart', undefined, ctx)).toBe('2025-12-29');
  expect(provider.resolve('weekEnd', undefined, { ...ctx, weekStart:'sunday' })).toBe('2026-01-03');
  expect(provider.resolve('private', undefined, ctx)).toBeUndefined();
  stop();
  expect(remove).toHaveBeenCalledOnce();
  const stopAgain = attachCalendarVariables(pinia);
  expect(add).toHaveBeenCalledTimes(2);
  unregister();
  expect(remove).toHaveBeenCalledTimes(2);
  stopAgain();
});
