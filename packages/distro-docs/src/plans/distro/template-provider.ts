// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import { watch } from 'vue';
import { localDayKey } from '@tano.page/protocol/assistant-tasks';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';

// Template renders may be requested by a sandbox. Only derive dates from
// the caller's calendar context. Never project events or account details.
export function attachCalendarVariables(pinia: Pinia) {
  const registry = useWorkbenchContributions(pinia);
  return watch(() => registry.service('templates'), (service, _, cleanup) => {
    if (!service) return;
    cleanup(service.registerVariableProvider({
      id: 'tano.plans.calendar',
      names: ['weekStart', 'weekEnd'],
      resolve(name, arg, { date, weekStart }) {
        if (arg !== undefined || !['weekStart', 'weekEnd'].includes(name)) return;
        const value = new Date(date);
        const offset = (value.getDay() + (weekStart === 'monday' ? 6 : 0)) % 7;
        value.setDate(value.getDate() - offset + (name === 'weekEnd' ? 6 : 0));
        return localDayKey(value);
      },
    }));
  }, { immediate: true, flush: 'sync' });
}
