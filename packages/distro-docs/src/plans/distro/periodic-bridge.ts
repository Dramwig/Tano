// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { FactoryCapabilityContext, FactoryContributionContext } from '@tano.page/workbench/shell/contributions/types';
import {
  calendarDayEntries,
  hasEventTime,
  isCheckableEvent,
  isEventCompleted,
  localDayKey,
  planningEvents,
  type CalendarDayEntry,
} from '../calendar';
import { expandRecurringPlans } from '../recurrence';
import type { usePlanStore } from '../state/store';

export const PERIODIC_RESOLVE_CAPABILITY = 'tano.service.periodic-notes.resolve';
export const PLANS_AGENDA_CAPABILITY = 'plans.agenda';

export interface PlansAgendaItem {
  title: string;
  time: string;
  kind: 'timed' | 'all-day' | 'due';
  checkable: boolean;
  completed: boolean;
}

export interface PlansAgendaResponse {
  date: string;
  items: PlansAgendaItem[];
}

export interface PlansPeriodicBridge {
  isAvailable(): boolean;
  openDailyNote(date: Date): Promise<{
    opened: boolean;
    fileId?: string;
    path?: string;
    conflict?: boolean;
    reason?: string;
  }>;
}

interface PeriodicResolvePayload {
  fileId?: string;
  path?: string;
  created?: boolean;
  existed?: boolean;
  conflict?: boolean;
  reason?: string;
}

const bridgesByOwner = new WeakMap<object, PlansPeriodicBridge>();

export function getPlansPeriodicBridge(
  owner?: Pinia | ReturnType<typeof usePlanStore> | null,
): PlansPeriodicBridge | undefined {
  return owner ? bridgesByOwner.get(owner) : undefined;
}

function formatClock(value: unknown, dayKey: string): string {
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return localDayKey(d) === dayKey ? `${hh}:${mm}` : `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function formatAgendaEntryTime(entry: CalendarDayEntry, dayKey: string): string {
  if (entry.kind === 'due') return '截止';
  const { record } = entry;
  if (record.object.properties.allDay === true || !hasEventTime(record)) return '全天';
  const start = formatClock(record.object.properties.start, dayKey);
  const end = formatClock(record.object.properties.end, dayKey);
  if (!start) return '';
  if (!end || Date.parse(String(record.object.properties.start)) === Date.parse(String(record.object.properties.end))) {
    return start;
  }
  return `${start}–${end}`;
}

export function queryPlansAgendaForDate(
  plans: ReturnType<typeof usePlanStore>,
  dateStr: string,
): PlansAgendaResponse {
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(trimmed);
  if (!match) {
    throw new Error(`日期格式无效，应为 YYYY-MM-DD：${trimmed}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const dayNum = Number(match[3]);
  const day = new Date(year, month - 1, dayNum);
  if (day.getFullYear() !== year || day.getMonth() !== month - 1 || day.getDate() !== dayNum) {
    throw new Error(`日期不存在：${trimmed}`);
  }
  const dayKey = localDayKey(day);
  const expanded = expandRecurringPlans(plans.recordsFor('all'), day, day);
  const entries = calendarDayEntries(planningEvents(expanded), day);
  return {
    date: dayKey,
    items: entries.map((entry) => ({
      title: entry.record.object.name,
      time: formatAgendaEntryTime(entry, dayKey),
      kind: entry.kind,
      checkable: isCheckableEvent(entry.record),
      completed: isEventCompleted(entry.record),
    })),
  };
}

/**
 * Registers the bidirectional optional bridge on `tano.plans`:
 * 1. Provides read-only `plans.agenda` capability to sandboxed modules (`sandbox.enabled: true`).
 * 2. Consumes optional `tano.service.periodic-notes.resolve` to open daily notes from Calendar views.
 */
export function attachPlansPeriodicBridge(
  context: Pick<FactoryContributionContext, 'pinia' | 'store'>,
  plans: ReturnType<typeof usePlanStore>,
  moduleCtx?: FactoryCapabilityContext,
): () => void {
  const { pinia, store } = context;

  moduleCtx?.provide(
    PLANS_AGENDA_CAPABILITY,
    {
      getAgendaForDate: (date: string) => queryPlansAgendaForDate(plans, date),
    },
    {
      sandbox: {
        enabled: true,
        approvalSummary: '只读读取指定日期的日程与待办列表（用于周期笔记模板）',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['date'],
          properties: {
            date: { type: 'string' },
          },
        },
        returns: {
          type: 'object',
          additionalProperties: false,
          required: ['date', 'items'],
          properties: {
            date: { type: 'string' },
            items: { type: 'array' },
          },
        },
        invoke: (payload) => {
          const date =
            payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.date === 'string'
              ? payload.date
              : '';
          return queryPlansAgendaForDate(plans, date) as unknown as import('@tano.page/protocol').PluginJson;
        },
      },
    },
  );

  const bridge: PlansPeriodicBridge = {
    isAvailable: () => Boolean(moduleCtx?.isSandboxServiceAvailable('periodic-notes', 'resolve')),
    async openDailyNote(date: Date) {
      if (!moduleCtx || !moduleCtx.isSandboxServiceAvailable('periodic-notes', 'resolve')) {
        return { opened: false, reason: '周期笔记模块未启用' };
      }
      const dateKey = localDayKey(date);
      try {
        const result = await moduleCtx.callSandboxService<PeriodicResolvePayload>(
          'periodic-notes',
          'resolve',
          { period: 'day', date: dateKey, create: true },
        );
        moduleCtx.signal.throwIfAborted();
        if (!result || typeof result !== 'object') {
          return { opened: false, reason: '周期笔记未返回有效结果' };
        }
        if (result.conflict || !result.fileId) {
          const reason = result.reason || '同名文件已存在且不是周期笔记，未覆盖原文件';
          store.report(reason);
          return { opened: false, path: result.path, conflict: Boolean(result.conflict), reason };
        }
        let file = store.workspace?.files.find((entry: { kind: string; id: string }) => entry.kind === 'file' && entry.id === result.fileId);
        if (!file && typeof store.refresh === 'function') {
          await store.refresh();
          moduleCtx.signal.throwIfAborted();
          file = store.workspace?.files.find((entry: { kind: string; id: string }) => entry.kind === 'file' && entry.id === result.fileId);
        }
        if (file) {
          await store.openFile(file);
          moduleCtx.signal.throwIfAborted();
          return { opened: true, fileId: result.fileId, path: result.path };
        }
        return { opened: false, fileId: result.fileId, path: result.path, reason: '未在当前工作区找到对应笔记' };
      } catch (error) {
        if (moduleCtx.signal.aborted) return { opened: false, reason: '计划模块已停用' };
        const message = error instanceof Error ? error.message : String(error);
        store.report(message);
        return { opened: false, reason: message };
      }
    },
  };

  bridgesByOwner.set(pinia, bridge);
  bridgesByOwner.set(plans, bridge);
  return () => {
    if (bridgesByOwner.get(pinia) === bridge) bridgesByOwner.delete(pinia);
    if (bridgesByOwner.get(plans) === bridge) bridgesByOwner.delete(plans);
  };
}
