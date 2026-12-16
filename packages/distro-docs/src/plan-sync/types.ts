import { isPlanCompleted } from '@tano.page/protocol';
import type { ObjectRecord } from '../objects/workspace-objects';
export type SyncKind = 'calendar' | 'todo';
export type ProviderId =
  | 'google'
  | 'outlook'
  | 'icloud'
  | 'feishu'
  | 'caldav'
  | 'ics'
  | 'google_tasks'
  | 'dida365'
  | 'ticktick'
  | 'todoist'
  | 'microsoft';
export type ConnectionColor = 'blue' | 'emerald' | 'amber' | 'rose' | 'violet' | 'slate';
export const CONNECTION_COLORS: readonly { id: ConnectionColor; label: string; css: string }[] = [
  { id: 'blue', label: '蓝', css: '#3b82f6' },
  { id: 'emerald', label: '绿', css: '#10b981' },
  { id: 'amber', label: '琥珀', css: '#d97706' },
  { id: 'rose', label: '玫红', css: '#e11d48' },
  { id: 'violet', label: '紫', css: '#7c3aed' },
  { id: 'slate', label: '灰蓝', css: '#64748b' },
];
export function connectionColorCss(color?: string): string {
  return CONNECTION_COLORS.find((item) => item.id === color)?.css ?? CONNECTION_COLORS[0]!.css;
}
export function defaultConnectionColor(index: number): ConnectionColor {
  return CONNECTION_COLORS[Math.abs(index) % CONNECTION_COLORS.length]!.id;
}
export function sourceIdOfRecord(record: ObjectRecord): string {
  const syncConnection =
    typeof record.object.properties.syncConnection === 'string' && record.object.properties.syncConnection.trim()
      ? record.object.properties.syncConnection.trim()
      : typeof record.object.properties.syncTargetConnection === 'string' &&
          record.object.properties.syncTargetConnection.trim()
        ? record.object.properties.syncTargetConnection.trim()
        : '';
  if (syncConnection) return `conn:${syncConnection}`;
  if (record.source?.scope === 'personal') return 'local:personal';
  return `local:workspace:${record.source?.id ?? ''}`;
}
export interface Account { id: string; provider: ProviderId; label: string; server: string }
export interface Collection { id: string; name: string; writable: boolean }
export interface ItemValue {
  name: string;
  description: string;
  start?: string;
  end?: string;
  date?: string;
  allDay?: boolean;
  completed?: boolean;
  archived: boolean;
}
export interface RemoteItem { id: string; version: string; value: ItemValue; raw?: string; readOnly?: boolean }
export interface RemoteAdapter {
  collections(): Promise<Collection[]>;
  list(collection: string): Promise<RemoteItem[]>;
  write(collection: string, item: RemoteItem, value: ItemValue): Promise<RemoteItem>;
  create(collection: string, value: ItemValue, operationId: string): Promise<RemoteItem>;
}
export interface Binding { localId: string; remote: RemoteItem; base: ItemValue; localDescription?: string }
export interface SyncConflict { remoteId: string; localId: string; local: ItemValue; remote: ItemValue; reason: string }
export interface Connection {
  id: string; accountId: string; kind: SyncKind; collection: Collection;
  scope: 'personal' | 'workspace'; workspaceId?: string; workspaceName?: string;
  direction: 'both' | 'pull'; enabled: boolean; uploadNew: boolean;
  color?: ConnectionColor;
  visible?: boolean;
  bindings: Binding[]; conflicts: SyncConflict[];
  pending?: { localId: string; operationId: string; value?: ItemValue; localDescription?: string; uncertain?: boolean };
  lastSync?: string; lastAttempt?: string; error?: string;
}
export interface SyncState { version: 1; connections: Connection[] }
export interface LocalSyncPort {
  list(): Promise<ObjectRecord[]>;
  create(value: ItemValue, remoteId: string, readOnly: boolean): Promise<ObjectRecord>;
  update(record: ObjectRecord, value: ItemValue): Promise<ObjectRecord>;
  link?(record: ObjectRecord, remoteId: string): Promise<void>;
}
export const providers: { id: ProviderId; name: string; kinds: SyncKind[]; server: string; hint: string }[] = [
  { id: 'google', name: 'Google 日历', kinds: ['calendar'], server: 'https://www.googleapis.com/calendar/v3/', hint: '在系统浏览器中授权访问日历。' },
  { id: 'outlook', name: 'Outlook 日历', kinds: ['calendar'], server: 'https://graph.microsoft.com/v1.0/me/', hint: '在系统浏览器中独立授权访问 Outlook 日历（Calendars.ReadWrite）。' },
  { id: 'icloud', name: 'iCloud 日历', kinds: ['calendar'], server: 'https://caldav.icloud.com/', hint: '使用 Apple 账号与 App 专用密码。' },
  { id: 'feishu', name: '飞书日历', kinds: ['calendar'], server: 'https://caldav.feishu.cn/', hint: '从飞书的日历设置 → 第三方日历同步（CalDAV）中获取用户名和密码。' },
  { id: 'google_tasks', name: 'Google Tasks', kinds: ['todo'], server: 'https://tasks.googleapis.com/tasks/v1/', hint: '在系统浏览器中独立授权访问 Google Tasks。' },
  { id: 'microsoft', name: 'Microsoft To Do', kinds: ['todo'], server: 'https://graph.microsoft.com/v1.0/me/todo/', hint: '在系统浏览器中授权访问任务清单。' },
  { id: 'dida365', name: '滴答清单', kinds: ['todo'], server: 'https://api.dida365.com/open/v1/', hint: '使用滴答清单开放平台应用授权同步任务清单（中国版 dida365.com）。' },
  { id: 'ticktick', name: 'TickTick', kinds: ['todo'], server: 'https://api.ticktick.com/open/v1/', hint: '使用 TickTick 开放平台应用授权同步任务清单（国际版 ticktick.com）。' },
  { id: 'todoist', name: 'Todoist', kinds: ['todo'], server: 'https://api.todoist.com/api/v1/', hint: '在 Todoist 设置 → 集成 → 开发者中获取 API Token。' },
  { id: 'caldav', name: 'CalDAV', kinds: ['calendar', 'todo'], server: '', hint: '日历使用 VEVENT；Todo 需要服务器支持 VTODO。' },
  { id: 'ics', name: 'ICS / WebCal 订阅', kinds: ['calendar'], server: '', hint: '填写 https:// 或 webcal:// 公开/私有日历订阅链接，定时只读拉取更新。' },
];
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function localValue(record: ObjectRecord, kind: SyncKind): ItemValue {
  const p = record.object.properties;
  if (kind === 'todo') return { name: record.object.name, description: record.object.description, archived: record.object.archived,
    completed: isPlanCompleted(record.object), ...(typeof p.due === 'string' && p.due ? { date: p.due } : {}) };
  if (typeof p.date === 'string' && p.date && !p.start) {
    const start = new Date(`${p.date}T00:00:00`);
    const endBase = typeof p.endDate === 'string' && p.endDate >= p.date ? new Date(`${p.endDate}T00:00:00`) : new Date(start);
    endBase.setDate(endBase.getDate() + 1);
    return { name: record.object.name, description: record.object.description, archived: record.object.archived, start: start.toISOString(), end: endBase.toISOString(), allDay: true };
  }
  return {
    name: record.object.name, description: record.object.description, archived: record.object.archived,
    ...(typeof p.start === 'string' && p.start ? { start: new Date(p.start).toISOString() } : {}),
    ...(typeof p.end === 'string' && p.end ? { end: new Date(p.end).toISOString() } : {}),
    ...(typeof p.date === 'string' && p.date ? { date: p.date } : {}),
    ...(p.allDay === true ? { allDay: true } : {}),
  };
}
export function itemProperties(value: ItemValue, kind: SyncKind) {
  if (kind === 'todo') return { due: value.date, checkable: true, completed: !!value.completed };
  return { start: value.start, end: value.end, date: value.date, allDay: value.allDay, checkable: false, completed: false };
}
