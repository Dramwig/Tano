// SPDX-License-Identifier: Apache-2.0
import type { Transport } from '../providers';
import type { PlanContext } from './consumer';

type Command = 'update' | 'create' | 'close' | 'reopen' | 'clearDue';
type Entry = readonly [method: string, path: string, fields: string, guard: string];
type Table = Partial<Record<Command, Entry>>;
// Closed authorization envelope, also used by legacy accounts without a selected adapter.
// A replacement can remove an operation or restrict fields. Never silently omit a changed field.
const limits = {
  'google': {
    update: ['PATCH', 'calendars/{collection}/events/{item}?sendUpdates=none', 'summary description status start end', 'match'],
    create: ['POST', 'calendars/{collection}/events?sendUpdates=none', 'summary description status start end id', 'id'],
  },
  'google-tasks': {
    update: ['PATCH', 'lists/{collection}/tasks/{item}', 'title notes status completed due', 'compare'],
    create: ['POST', 'lists/{collection}/tasks', 'title notes status due', 'once'],
  },
  'microsoft': {
    update: ['PATCH', 'lists/{collection}/tasks/{item}', 'title body dueDateTime status', 'compare'],
    create: ['POST', 'lists/{collection}/tasks', 'title body dueDateTime status', 'once'],
  },
  'outlook': {
    update: ['PATCH', 'calendars/{collection}/events/{item}', 'subject body isAllDay start end', 'match'],
    create: ['POST', 'calendars/{collection}/events', 'subject body isAllDay start end transactionId', 'transaction'],
  },
  'caldav': {
    update: ['PUT', '{resource}', 'calendar', 'match'],
    create: ['PUT', '{resource}', 'calendar', 'absent'],
  },
  'ics': {

  },
  'todoist': {
    update: ['POST', 'tasks/{item}', 'content description due_date', 'compare'],
    create: ['POST', 'tasks', 'project_id content description due_date', 'request'],
    clearDue: ['POST', 'sync', 'commands', 'compare'],
    close: ['POST', 'tasks/{item}/close', '', 'compare'],
    reopen: ['POST', 'tasks/{item}/reopen', '', 'compare'],
  },
  'ticktick': {
    update: ['POST', 'task/{item}', 'id projectId title content dueDate status', 'compare'],
    create: ['POST', 'task', 'projectId title content dueDate', 'once'],
    close: ['POST', 'project/{collection}/task/{item}/complete', '', 'compare'],
  },
} as const satisfies Record<string, Table>;
export type Protocol = keyof typeof limits;
interface Bindings {
  collection?: string;
  item?: string;
  resource?: string;
  body?: Record<string, unknown> | string;
  headers?: Record<string, string>;
}
export type Mutate = (operation: Command, bindings: Bindings) => ReturnType<Transport>;

function validate(entry: unknown, bound?: Entry): Entry {
  if (!bound || !Array.isArray(entry) || entry.length !== 4 ||
      entry[0] !== bound[0] || entry[1] !== bound[1] || entry[3] !== bound[3] ||
      typeof entry[2] !== 'string' || entry[2].length > 128 ||
      entry[2].split(' ').some(field => !bound[2].split(' ').includes(field))) {
    throw new Error('此同步服务商未允许该写入，已保留本地修改');
  }
  return [entry[0], entry[1], entry[2], entry[3]];
}

type Provider = { mutations(): Promise<{contract: number; protocol: string; commands: Table}> };

export function bindMutations(transport: Transport, protocol: Protocol, ctx?: PlanContext): Mutate {
  const name = 'plans.provider.' + protocol;
  const bound: Table = limits[protocol];
  const selected = ctx?.optionalCapability<Provider>(name);
  return async (operation, {collection, item, resource, body, headers = {}}) => {
    ctx?.signal.throwIfAborted();
    const provider = ctx?.optionalCapability<Provider>(name);
    if (selected !== provider) throw new Error('同步服务商已变更，请重试');
    let commands = bound;
    if (provider) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const plan = await Promise.race([
          provider.mutations(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(), 1000); }),
        ]);
        if (plan.contract !== 1 || plan.protocol !== protocol || ctx?.optionalCapability(name) !== selected) throw new Error();
        commands = plan.commands;
      } catch {
        throw new Error('同步服务商写入规则不可用，本次未发出请求');
      } finally {
        clearTimeout(timer);
      }
    }
    const [method, template, fields, guard] = validate(commands?.[operation], bound[operation]);
    const path = template.replace(/\{(collection|item|resource)\}/g, (_, slot: string) => {
      const value = slot === 'collection' ? collection : slot === 'item' ? item : resource;
      if (!value || value === '.' || value === '..') throw new Error('同步目标无效');
      return slot === 'resource' ? value : encodeURIComponent(value);
    });
    const allowed = fields.split(' ');
    if (typeof body === 'string' ? fields !== 'calendar' : Object.keys(body ?? {}).some(key => !allowed.includes(key))) {
      throw new Error('同步规则拒绝了部分修改，已停止整次写入');
    }
    if ((guard === 'match' && !headers['If-Match']) ||
        (guard === 'absent' && headers['If-None-Match'] !== '*') ||
        (guard === 'request' && !headers['X-Request-Id']) ||
        (guard === 'id' && (typeof body !== 'object' || !body?.id)) ||
        (guard === 'transaction' && (typeof body !== 'object' || !body?.transactionId))) {
      throw new Error('远端缺少版本或幂等凭证，本次未写入');
    }
    ctx?.signal.throwIfAborted();
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    return transport(path, method, payload, { 'Content-Type': 'application/json', ...headers });
  };
}
