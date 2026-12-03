// SPDX-License-Identifier: Apache-2.0
import { CalendarDays } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import type { FactoryContributionDefinition, PaneContentContext } from '../../shell/contributions/types';
import { PlanArchiveDialog, PlanConnectionsDialog, PlanDetailPanel, SelectionTodoDialog } from '../../shell/workbench-async-components';
import { CALENDAR_TAB_ID } from '../calendar';
import CalendarPane from './CalendarPane.vue';
import CalendarToolbar from './CalendarToolbar.vue';
import PlanNavigation from './PlanNavigation.vue';
import PlanSidebar from './PlanSidebar.vue';

const calendarTab = ({ tabId }: PaneContentContext) => tabId === CALENDAR_TAB_ID;

export const plansContribution: FactoryContributionDefinition = {
  id: 'plans',
  create: ({ store }) => ({
    tabViews: [{
      id: CALENDAR_TAB_ID, component: CalendarPane, auxiliaryTopbar: true, home: true,
      topbar: { hideBreadcrumb: true },
    }],
    topbarItems: [
      { id: 'calendar-leading', section: 'leading', component: CalendarToolbar, matches: calendarTab },
      { id: 'calendar-trailing', section: 'trailing', component: CalendarToolbar, matches: calendarTab },
      { id: 'calendar-period', get label() { return t('日历日期'); }, matches: calendarTab },
      { id: 'calendar-mode', get label() { return t('日历视图'); }, matches: calendarTab },
      { id: 'calendar-events', get label() { return t('已归档事项'); }, matches: calendarTab },
    ],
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
    regions: [
      { id: 'plan-archive', component: PlanArchiveDialog },
      { id: 'plan-connections', component: PlanConnectionsDialog },
      { id: 'plan-detail', component: PlanDetailPanel },
      { id: 'selection-todo', component: SelectionTodoDialog },
    ],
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
