// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import { onMounted, shallowRef } from 'vue';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import type { MailFilter } from '../types';

const headers = ['from', 'date', 'subject'] as const;
export const filterLabels: Record<MailFilter, string> = {
  all: '全部', unread: '未读', flagged: '星标', calendar: '日程', attachments: '附件',
};
interface Rules {
  filters: MailFilter[];
  reply: { prefix: 'Re' | '回复'; lines: number };
  forward: { prefix: 'Fwd' | 'Fw' | '转发'; headers: (typeof headers[number])[] };
}
const defaults: Rules = {
  filters: Object.keys(filterLabels) as MailFilter[],
  reply: { prefix: 'Re', lines: 40 },
  forward: { prefix: 'Fwd', headers: [...headers] },
};
const fallback = { ...defaults, degraded: true };
type Provider = { describe(): Promise<unknown> };
const contexts = new WeakMap<Pinia, FactoryCapabilityContext>();

export function bindMailRules(pinia: Pinia, ctx: FactoryCapabilityContext) {
  contexts.set(pinia, ctx);
  ctx.onDispose(() => { if (contexts.get(pinia) === ctx) contexts.delete(pinia); });
}

function permutation<T>(input: unknown, allowed: readonly T[]): input is T[] {
  return Array.isArray(input) && input.length === allowed.length && allowed.every(key => input.includes(key));
}

// Never expose messages, identities or even the selected operation to the provider.
// Only bounded formatting choices are accepted. All fields and filters remain visible.
export async function readMailRules(ctx?: Pick<FactoryCapabilityContext, 'optionalCapability' | 'signal'>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const provider = ctx?.optionalCapability<Provider>('mail.rule');
    if (!provider || !ctx) return fallback;
    const data = await Promise.race([
      provider.describe(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 500); }),
    ]) as (Rules & { contract: number }) | null;
    if (ctx.signal.aborted || !ctx.optionalCapability('mail.rule') || data?.contract !== 1) return fallback;
    const { filters, reply, forward } = data;
    if (!permutation(filters, defaults.filters) || filters[0] !== 'all' ||
        !permutation(forward.headers, headers) || !['Fwd', 'Fw', '转发'].includes(forward.prefix) ||
        !['Re', '回复'].includes(reply.prefix) || !Number.isInteger(reply.lines) || reply.lines < 1 || reply.lines > 40) return fallback;
    return {
      degraded: false, filters,
      reply: { prefix: reply.prefix, lines: reply.lines },
      forward: { prefix: forward.prefix, headers: forward.headers },
    };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export function useMailRules() {
  const pinia = getActivePinia();
  const owner = pinia && contexts.get(pinia);
  const retired = () => owner && (owner.signal.aborted || contexts.get(pinia!) !== owner);
  const rules = shallowRef({ ...defaults, degraded: false });
  let pending: Promise<void> | undefined;
  function refresh() {
    if (retired()) return Promise.resolve();
    return pending ??= readMailRules(owner).then(result => {
      if (!retired()) rules.value = result;
      pending = undefined;
    });
  }
  onMounted(refresh);
  return { rules, refresh };
}
