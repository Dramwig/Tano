// SPDX-License-Identifier: Apache-2.0
import { createPinia, setActivePinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import { bindCalendar, useCalendarPort } from './calendar';

it('allows provider changes only within the same mail activation', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const draft = { type: 'event', name: 'invite', description: '', archived: false, properties: {} };
  const create = vi.fn();
  const bind = () => {
    const lifetime = new AbortController();
    const ctx = {
      signal: lifetime.signal, onDispose: vi.fn(),
      optionalCapability: vi.fn().mockReturnValue({ create }),
    };
    bindCalendar(pinia, ctx as unknown as FactoryCapabilityContext);
    return { lifetime, ctx };
  };
  const before = useCalendarPort();
  const first = bind();
  const old = useCalendarPort();
  expect(old.available).toBe(true);
  first.ctx.optionalCapability.mockReturnValue(undefined);
  expect(old.available).toBe(false);
  first.ctx.optionalCapability.mockReturnValue({ create });
  expect(old.available).toBe(true);
  first.lifetime.abort();
  expect.soft(old.available).toBe(false);
  bind();
  first.ctx.onDispose.mock.calls[0]![0]();
  for (const stale of [before, old]) {
    expect.soft(stale.available).toBe(false);
    expect.soft((await Promise.allSettled([stale.create(draft, 'personal')]))[0]?.status).toBe('rejected');
  }
  expect(create).not.toHaveBeenCalled();
  await useCalendarPort().create(draft, 'personal');
  expect(create).toHaveBeenCalledOnce();
});
