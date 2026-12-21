// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import type { CalendarPort } from '@tano.page/protocol';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';

const contexts = new WeakMap<Pinia, FactoryCapabilityContext>();
export function bindCalendar(pinia: Pinia, ctx: FactoryCapabilityContext) {
  contexts.set(pinia, ctx);
  ctx.onDispose(() => { if (contexts.get(pinia) === ctx) contexts.delete(pinia); });
}
export function useCalendarPort() {
  const pinia = getActivePinia();
  const owner = pinia && contexts.get(pinia);
  const resolve = () => pinia && owner && !owner.signal.aborted && contexts.get(pinia) === owner
    ? owner.optionalCapability<CalendarPort>('plans.calendar')
    : undefined;
  return {
    get available() { return !!resolve(); },
    get workspaceWritable() { return resolve()?.writable() ?? false; },
    parse: (ics: string) => resolve()?.parse(ics),
    async create(...args: Parameters<CalendarPort['create']>) {
      const provider = resolve();
      if (!provider) throw new Error('请先启用日历与计划模块');
      return provider.create(...args);
    },
  };
}
