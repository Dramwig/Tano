// SPDX-License-Identifier: Apache-2.0
import type { ModuleContext } from '@tano.page/kernel';
import type { ProviderId } from '../types';

export const protocols = {
  google: 'google', google_tasks: 'google-tasks', microsoft: 'microsoft', outlook: 'outlook',
  caldav: 'caldav', feishu: 'caldav', icloud: 'caldav', ics: 'ics', todoist: 'todoist',
  dida365: 'ticktick', ticktick: 'ticktick',
} as const satisfies Record<ProviderId, string>;

export const planRequirements = [...new Set(Object.values(protocols))].map(key =>
  ({ name: 'plans.provider.' + key, optional: true as const }));

export interface ReadPolicy {
  pageSize?: number;
  preferOverride?: boolean;
  requireExplicitWrite?: boolean;
  rejectPartial?: boolean;
}
export type PlanContext = Pick<ModuleContext, 'signal' | 'optionalCapability'>;

// Pure, zero-argument policy lookup. No network proxy, URL, body, account id or token
// crosses the boundary. Bind a validated read policy for one operation only.
export async function readPolicy(ctx: PlanContext | undefined, id: ProviderId): Promise<ReadPolicy> {
  const key = protocols[id];
  const name = 'plans.provider.' + key;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const provider = ctx?.optionalCapability<{ describe(): Promise<unknown> }>(name);
    if (!ctx || !provider) return {};
    const data = await Promise.race([
      provider.describe(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 500); }),
    ]) as (ReadPolicy & { contract: number; protocol: string }) | null;
    if (ctx.signal.aborted || !ctx.optionalCapability(name) || data?.contract !== 1 || data.protocol !== key) return {};
    if (key === 'caldav') return { requireExplicitWrite: data.requireExplicitWrite === true };
    if (key === 'ticktick' || key === 'ics') return { rejectPartial: data.rejectPartial === true };
    const max = key === 'google' || key === 'outlook' ? 250 : key === 'todoist' ? 200 : 100;
    if (typeof data.pageSize !== 'number' || !Number.isInteger(data.pageSize) ||
        data.pageSize < 50 || data.pageSize > max) return {};
    return { pageSize: data.pageSize, ...(key === 'google' && { preferOverride: data.preferOverride !== false }) };
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}
