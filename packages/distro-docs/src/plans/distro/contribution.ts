// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { withPlanCompleted } from '@tano.page/protocol';
import { CalendarDays } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { usePlanSyncStore } from '../../plan-sync/store';
import type { FactoryContributionDefinition, PaneContentContext } from '@tano.page/workbench/shell/contributions/types';
import { CALENDAR_TAB_ID, calendarPeriodTitle, shiftCalendarDate } from '../calendar';
import { LocalReminderScheduler } from '../local-reminders';
import { expandRecurringPlans } from '../recurrence';
import { planKey } from '../personal-plans';
import { planDocumentSource, selectionTodoSession } from '../selection-todo';
import { usePlanStore } from '../state/store';
import { previewTaskRepeat, repeatRelations } from '../task-repeat';
import CalendarPane from './CalendarPane.vue';
import CalendarToolbar from './CalendarToolbar.vue';
import PlanConnectionsHost from './PlanConnectionsHost.vue';
import PlanNavigation from './PlanNavigation.vue';
import PlanSidebar from './PlanSidebar.vue';
import { createPlanSettingsContributions } from './settings';
import {
  PERIODIC_RESOLVE_CAPABILITY,
  PLANS_AGENDA_CAPABILITY,
  attachPlansPeriodicBridge,
} from './periodic-bridge';

const CalendarAppearanceSetting = defineAsyncComponent(
  () => import('./CalendarAppearanceSetting.vue'),
);
const PlanArchiveDialog = defineAsyncComponent(
  () => import('../components/PlanArchiveDialog.vue'),
);
const PlanDetailPanel = defineAsyncComponent(
  () => import('../components/PlanDetailPanel.vue'),
);
const SelectionTodoDialog = defineAsyncComponent(
  () => import('../components/SelectionTodoDialog.vue'),
);

const calendarTab = ({ tabId }: PaneContentContext) => tabId === CALENDAR_TAB_ID;

export const plansContribution: FactoryContributionDefinition = {
  id: 'plans',
  provides: [PLANS_AGENDA_CAPABILITY],
  requires: [{ name: PERIODIC_RESOLVE_CAPABILITY, optional: true }],
  create: ({ pinia, store }) => {
    const plans = () => usePlanStore(pinia);
    const planSync = () => usePlanSyncStore(pinia);
    const planSettings = createPlanSettingsContributions();
    return {
      ...planSettings,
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
        {
          id: 'plan-connections',
          component: PlanConnectionsHost,
          isModalOpen: () => Boolean(planSync().dialogKind),
        },
        { id: 'plan-detail', component: PlanDetailPanel },
        { id: 'selection-todo', component: SelectionTodoDialog },
        { id: 'settings-appearance-calendar', component: CalendarAppearanceSetting },
      ],
      services: [{
        id: 'plans',
        get view() { return plans().view; },
        set view(next) { plans().view = next; },
        get personal() { return plans().personal; },
        get aggregatedExternalRecords() { return plans().aggregatedExternalRecords; },
        get personalWritable() { return plans().personalWritable; },
        get workspaceWritable() { return plans().workspaceWritable; },
        canEdit: (record) => plans().canEdit(record),
        createPersonal: (draft) => plans().createPersonal(draft),
        async setCompleted(record, completed) {
          const service = plans();
          if (!service.canEdit(record)) throw new Error('无法编辑此计划');
          await service.update(record, withPlanCompleted(record.object, completed));
        },
        recordsFor: (scope) => plans().recordsFor(scope),
        findEventByKey: (key) =>
          plans().personal.find((item) => planKey(item) === key)
          ?? plans().aggregatedExternalRecords.find((item) => planKey(item) === key || item.object.id === key),
        extractDocumentSource: (record) => planDocumentSource(record?.object.properties.documentSource),
        formatCalendarPeriodTitle: (date, mode) => calendarPeriodTitle(date, mode),
        shiftCalendarDate: (date, mode, offset) => shiftCalendarDate(date, mode, offset),
        createSelectionTodoSession: (text, source, port, context) =>
          selectionTodoSession(text, source, port as Parameters<typeof selectionTodoSession>[2], context),
        get syncDialogOpen() { return Boolean(planSync().dialogKind); },
        closeSyncDialog: () => planSync().closeDialog(),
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
    };
  },
  activate: ({ pinia, store }, moduleCtx) => {
    const plans = usePlanStore(pinia);
    const planSync = usePlanSyncStore(pinia);
    plans.startBackground();
    planSync.startBackground();
    const detachPeriodicBridge = attachPlansPeriodicBridge({ pinia, store }, plans, moduleCtx);
    const reminderScheduler = new LocalReminderScheduler({
      onRemind: (item) => {
        store.report(t('日程提醒：{0}', [item.record.object.name]));
      },
    });
    const reminderTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = new Date();
      const windowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
      const records = expandRecurringPlans(plans.recordsFor('all'), windowStart, windowEnd);
      reminderScheduler.check(records, now.getTime());
    }, 60_000);
    const detachRepeat = store.attachTaskRepeatRuntime({
      previewTaskRepeat,
      repeatRelations,
    });
    return () => {
      clearInterval(reminderTimer);
      detachPeriodicBridge();
      detachRepeat();
      planSync.dispose();
      plans.dispose();
    };
  },
};
