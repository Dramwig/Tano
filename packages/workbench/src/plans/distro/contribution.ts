// SPDX-License-Identifier: MIT
import { CalendarDays } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import type { FactoryContributionDefinition } from '../../shell/contributions/types';
import { CALENDAR_TAB_ID } from '../calendar';
import CalendarPane from './CalendarPane.vue';
import PlanNavigation from './PlanNavigation.vue';
import PlanSidebar from './PlanSidebar.vue';

export const plansContribution: FactoryContributionDefinition = {
  id: 'plans',
  create: ({ store }) => ({
    tabViews: [{ id: CALENDAR_TAB_ID, component: CalendarPane, auxiliaryTopbar: true, home: true }],
    sidebarItems: [{
      id: 'plan',
      get label() { return t('计划'); },
      component: PlanNavigation,
      sidebar: PlanSidebar,
      sidebarMatches: view => view === 'plan' || view === 'events',
      retainSidebar: true,
    }, {
      id: 'events',
      get label() { return t('计划'); },
      workspaceIcon: CalendarDays,
      get available() { return store.workspaceSettings.showPlan; },
    }],
    commands: [{
      id: 'workbench.plan',
      resolve: ({ isAuxiliaryWindow, sidebar, selectModule }) => ({
        id: 'workbench.plan',
        category: t('工作区'),
        label: t('打开计划'),
        available: !isAuxiliaryWindow && store.workspaceSettings.showPlan,
        run: () => { sidebar.value = true; selectModule('plan'); },
      }),
    }, {
      id: 'workbench.calendar',
      resolve: ({ openCalendar }) => ({
        id: 'workbench.calendar',
        category: t('工作区'),
        label: t('打开日历'),
        available: store.workspaceSettings.showPlan,
        run: () => openCalendar(),
      }),
    }],
  }),
};
