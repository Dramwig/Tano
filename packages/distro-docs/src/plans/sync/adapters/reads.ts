// SPDX-License-Identifier: Apache-2.0
import type { Protocol } from './mutations';
import type { PlanContext } from './consumer';

type Read = 'collections' | 'list' | 'item';
type Commands = Partial<Record<Read, readonly [string, string]>>;
type Parameters = Partial<Record<'size' | 'from' | 'until' | 'item' | 'collection' | 'resource', string | number>>;
export type ReadPath = (operation: Read, fields?: Parameters, method?: 'GET' | 'PROPFIND' | 'REPORT') => string;

// Account-bound locations are intentionally not extensible by a downloaded adapter.
// A provider may disable operations. Opaque next-page URLs remain subject to native origin checks.
const limits: Record<Protocol, Commands> = {
  'google': {
    collections: ['GET', 'users/me/calendarList?maxResults={size}'],
    list: ['GET', 'calendars/{collection}/events?singleEvents=true&showDeleted=true&maxResults=2500&timeMin={from}&timeMax={until}'],
    item: ['GET', 'calendars/{collection}/events/{item}'],
  },
  'google-tasks': {
    collections: ['GET', 'users/@me/lists?maxResults={size}'],
    list: ['GET', 'lists/{collection}/tasks?showCompleted=true&showHidden=true&showDeleted=true&maxResults={size}'],
    item: ['GET', 'lists/{collection}/tasks/{item}'],
  },
  'microsoft': {
    collections: ['GET', 'lists'],
    list: ['GET', 'lists/{collection}/tasks'],
    item: ['GET', 'lists/{collection}/tasks/{item}'],
  },
  'outlook': {
    collections: ['GET', 'calendars?$top=100'],
    list: ['GET', 'calendars/{collection}/calendarView?startDateTime={from}&endDateTime={until}&$top={size}'],
  },
  'caldav': {
    collections: ['PROPFIND', '{resource}'],
    list: ['REPORT', '{resource}'],
    item: ['GET', '{resource}'],
  },
  'ics': {
    list: ['GET', ''],
  },
  'todoist': {
    collections: ['GET', 'projects'],
    list: ['GET', 'tasks?project_id={collection}&limit={size}'],
    item: ['GET', 'tasks/{item}'],
  },
  'ticktick': {
    collections: ['GET', 'project'],
    list: ['GET', 'project/{collection}/data'],
    item: ['GET', 'project/{collection}/task/{item}'],
  },
};
type Provider = { reads(): Promise<{ contract: number; protocol: string; commands: Commands }> };

export function readPaths(protocol: Protocol, commands = limits[protocol], live = () => true): ReadPath {
  return (operation, fields = {}, method = 'GET') => {
    if (!live()) throw new Error('同步服务商已变更，请重试');
    const entry = commands[operation];
    const expected = limits[protocol][operation];
    if (!expected || !Array.isArray(entry) || entry.length !== 2 || entry[0] !== method ||
        entry[0] !== expected[0] || entry[1] !== expected[1]) {
      throw new Error('同步服务商未允许该读取或目标已变更');
    }
    return entry[1].replace(/\{(\w+)\}/g, (_, slot: keyof Parameters) => {
      const value = fields[slot];
      if (value === undefined || value === '.' || value === '..' || value === '') throw new Error('同步目标无效');
      if (slot === 'size' && (!Number.isInteger(value) || Number(value) < 50 || Number(value) > 250)) {
        throw new Error('无效的分页大小');
      }
      return slot === 'resource' ? String(value) : encodeURIComponent(value);
    });
  };
}

export async function resolveReads(protocol: Protocol, ctx?: PlanContext): Promise<ReadPath> {
  const name = 'plans.provider.' + protocol;
  const provider = ctx?.optionalCapability<Provider>(name);
  const live = () => !ctx?.signal.aborted && ctx?.optionalCapability(name) === provider;
  if (!provider) return readPaths(protocol, undefined, live);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      provider.reads(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(), 1000); }),
    ]);
    if (result.contract !== 1 || result.protocol !== protocol || !result.commands || !live()) throw new Error();
    return readPaths(protocol, result.commands, live);
  } catch {
    throw new Error('同步服务商读取规则不可用，已停止本次同步');
  } finally {
    clearTimeout(timer);
  }
}
