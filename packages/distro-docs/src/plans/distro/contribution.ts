// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller } from '@tano.page/kernel';
import type { CalendarPort } from '@tano.page/protocol';
import { attachCalendarVariables } from './template-provider';
import { parseInvitation } from './calendar-port';
import { claimNativeActivation, isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import { defineAsyncComponent, defineComponent, h, type Component } from 'vue';
import { withPlanCompleted } from '@tano.page/protocol';
import { CalendarDays } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import { usePlanSyncStore } from '../sync/store';
import { planRequirements } from '../sync/adapters/consumer';
import type { FactoryContributionDefinition, PaneContentContext } from '@tano.page/workbench/protocol-registry';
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

// The calendar toolbar renders two parts. Each wrapper fixes its part so the
// module does not depend on where the active shell places it.
const CalendarPeriodControls = defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs }) => () => h(CalendarToolbar as Component, { ...attrs, section: 'leading' }),
});
const CalendarViewControls = defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs }) => () => h(CalendarToolbar as Component, { ...attrs, section: 'trailing' }),
});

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
  provides: [PLANS_AGENDA_CAPABILITY, 'plans.calendar'],
  requires: [{ name: PERIODIC_RESOLVE_CAPABILITY, optional: true }, { name: 'objects.store', optional: true }, ...planRequirements],
  create: ({ pinia, store }, signal) => {
    function check() {
      if (signal?.aborted) throw new Error('计划服务已停用');
    }
    const plans = () => { check(); return usePlanStore(pinia); };
    const planSync = () => { check(); return usePlanSyncStore(pinia); };
    const planSettings = createPlanSettingsContributions();
    const planAvailable = () => store.workspaceSettings.showPlan;
    return {
      ...planSettings,
      views: [{
        id: CALENDAR_TAB_ID, component: CalendarPane, auxiliaryTopbar: true, home: true,
        topbar: { hideBreadcrumb: true },
        async refresh() {
          await Promise.all([
            planSync().refresh(),
            store.refreshWorkspaceIndex?.({ objects: true }),
          ]);
        },
      }],
      viewStatusItems: [
        { id: 'calendar-leading', component: CalendarPeriodControls, matches: calendarTab },
        { id: 'calendar-period', get label() { return t('日历日期'); }, matches: calendarTab },
        { id: 'calendar-mode', get label() { return t('日历视图'); }, matches: calendarTab },
        { id: 'calendar-events', get label() { return t('已归档事项'); }, matches: calendarTab },
      ],
      viewActionItems: [
        { id: 'calendar-trailing', component: CalendarViewControls, matches: calendarTab },
      ],
      navigation: [{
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
        get available() {
          return planAvailable();
        },
      }],
      regions: [
        { id: 'plan-archive', component: PlanArchiveDialog },
        {
          id: 'plan-connections',
          component: PlanConnectionsHost,
          isModalOpen: () => !signal?.aborted && Boolean(planSync().dialogKind),
        },
        { id: 'plan-detail', component: PlanDetailPanel },
        { id: 'selection-todo', component: SelectionTodoDialog },
        { id: 'settings-appearance-calendar', component: CalendarAppearanceSetting },
      ],
      services: [{
        id: 'plans',
        // Synchronous shell observers may read during withdrawal, before the
        // registry removes this service. Never look up a successor in that gap.
        get view() { return signal?.aborted ? 'workspace' : plans().view; },
        set view(next) { plans().view = next; },
        get personal() { return signal?.aborted ? [] : plans().personal; },
        get aggregatedExternalRecords() { return signal?.aborted ? [] : plans().aggregatedExternalRecords; },
        get personalWritable() { return !signal?.aborted && plans().personalWritable; },
        get workspaceWritable() { return !signal?.aborted && plans().workspaceWritable; },
        canEdit: (record) => !signal?.aborted && plans().canEdit(record),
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
        createSelectionTodoSession: (text, source, port, context) => {
          check();
          return selectionTodoSession(text, source, {
            create(draft) { check(); return port.create(draft); },
            insert(record, append) { check(); return port.insert(record, append); },
          }, context);
        },
        get syncDialogOpen() { return !signal?.aborted && Boolean(planSync().dialogKind); },
        closeSyncDialog: () => planSync().closeDialog(),
      }],
      commands: [{
        id: 'workbench.plan',
        resolve: ({ isAuxiliaryWindow, sidebar, selectModule }) => ({
          id: 'workbench.plan',
          category: t('工作区'),
          label: t('打开计划'),
          available: !isAuxiliaryWindow && planAvailable(),
          run: () => { check(); sidebar.value = true; selectModule('plan'); },
        }),
      }, {
        id: 'workbench.calendar',
        resolve: ({ openCalendar }) => ({
          id: 'workbench.calendar',
          category: t('工作区'),
          label: t('打开日历'),
          available: planAvailable(),
          run: () => { check(); return openCalendar(); },
        }),
      }],
    };
  },
  activate: ({ pinia, store, native, mobile }, moduleCtx) => {
    moduleCtx?.signal.throwIfAborted();
    // The loader cannot collect a returned disposer if activation throws.
    // Register each acquired resource before attempting the next one.
    const cleanup: Array<() => void | Promise<void>> = [];
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      const errors: unknown[] = [];
      for (const dispose of cleanup.reverse()) {
        try {
          const pending = dispose();
          if (pending) await pending;
        } catch (error) { errors.push(error); }
      }
      if (errors.length) throw new AggregateError(errors, '计划模块清理失败');
    };
    // Once activate returns, the loader must withdraw UI and services first.
    let handedOff = false;
    moduleCtx?.onDispose(() => handedOff ? undefined : release());
    const plans = usePlanStore(pinia);
    cleanup.push(() => { plans.$dispose(); delete pinia.state.value[plans.$id]; });
    const planSync = usePlanSyncStore(pinia);
    cleanup.push(() => { planSync.$dispose(); delete pinia.state.value[planSync.$id]; });
    moduleCtx?.provide('plans.calendar', {
      forCaller({ manifest }: CapabilityCaller): CalendarPort {
        if (manifest.origin !== 'factory' || manifest.domain !== 'trusted' || manifest.id !== 'tano.mail') {
          throw new Error('未授权的日程调用');
        }
        return {
          parse: text => parseInvitation(text, plans.recordsFor('all')),
          writable: () => plans.workspaceWritable,
          create(draft, scope, workspaceId) {
            if (draft.type !== 'event' || !['personal', 'workspace'].includes(scope)) throw new Error('无效的日程');
            return plans.create(draft, scope, workspaceId);
          },
        };
      },
    }, { reads: ['parse', 'writable'], writes: ['create'] });
    let reminderTimer: ReturnType<typeof setInterval> | undefined;
    let retired = false;
    const retire = () => {
      if (retired) return;
      retired = true;
      if (reminderTimer !== undefined) clearInterval(reminderTimer);
      planSync.dispose();
      plans.dispose();
    };
    moduleCtx?.signal.addEventListener('abort', retire, { once: true });
    cleanup.push(() => {
      moduleCtx?.signal.removeEventListener('abort', retire);
      retire();
    });
    const lease = native && !mobile && isNativeRuntime()
      ? claimNativeActivation('tano.plans', () => {
          if (retired) return;
          retire();
          moduleCtx?.reportFailure(new Error('计划原生授权已失效'));
          moduleCtx?.requestDeactivation?.();
        })
      : undefined;
    if (lease) {
      cleanup.unshift(lease.release);
      moduleCtx?.waitUntilReady?.(lease.ready);
    }
    plans.startBackground(lease?.invoke);
    planSync.startBackground(lease?.invoke, moduleCtx);
    cleanup.push(attachCalendarVariables(pinia));
    cleanup.push(attachPlansPeriodicBridge({ pinia, store }, plans, moduleCtx));
    const reminderScheduler = new LocalReminderScheduler({
      onRemind: (item) => {
        store.report(t('日程提醒：{0}', [item.record.object.name]));
      },
    });
    reminderTimer = setInterval(() => {
      if (retired) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = new Date();
      const windowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const windowEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
      const records = expandRecurringPlans(plans.recordsFor('all'), windowStart, windowEnd);
      reminderScheduler.check(records, now.getTime());
    }, 60_000);
    cleanup.push(store.attachTaskRepeatRuntime({ previewTaskRepeat, repeatRelations }));
    handedOff = true;
    return release;
  },
};
