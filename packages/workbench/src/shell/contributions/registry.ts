// SPDX-License-Identifier: MIT
import { getActivePinia, type Pinia } from 'pinia';
import { shallowRef } from 'vue';
import type { FileHandlerContribution, PaneContentContext, WorkbenchContributionGroup, WorkbenchContributions } from './types';

type ContributionPoint = keyof WorkbenchContributions;
type FlushFileHandlers = (handlers: readonly FileHandlerContribution[]) => Promise<unknown>;

export function createWorkbenchContributionRegistry() {
  const groups = shallowRef<readonly WorkbenchContributionGroup[]>([]);
  let flushFileHandlers: FlushFileHandlers | undefined;

  function entries<K extends ContributionPoint>(point: K): readonly WorkbenchContributions[K][] {
    return groups.value.flatMap(group => group.contributions[point] ?? []);
  }

  function get<K extends ContributionPoint>(point: K, id: string) {
    return entries(point).find(item => item.id === id);
  }

  function register(group: WorkbenchContributionGroup): () => Promise<void> {
    if (groups.value.some(existing => existing.id === group.id))
      throw new Error('工作台贡献组已注册：' + group.id);

    const contributions: WorkbenchContributionGroup['contributions'] = {};
    const points: Partial<Record<ContributionPoint, readonly { id: string }[]>> = contributions;
    for (const point of Object.keys(group.contributions) as ContributionPoint[]) {
      const additions = group.contributions[point];
      if (!additions?.length) continue;
      const ids = new Set(entries(point).map(item => item.id));
      for (const item of additions) {
        if (!item.id || ids.has(item.id))
          throw new Error('无效或重复的工作台贡献：' + point + '/' + item.id);
        ids.add(item.id);
      }
      points[point] = [...additions];
    }

    const registered = { id: group.id, contributions };
    groups.value = [...groups.value, registered];
    let withdrawing: Promise<void> | undefined;
    return function withdraw() {
      if (!groups.value.includes(registered)) return Promise.resolve();
      if (!withdrawing) {
        const handlers = contributions.fileHandlers;
        const remove = () => {
          groups.value = groups.value.filter(existing => existing !== registered);
        };
        if (!handlers?.length || !flushFileHandlers) {
          remove();
          return Promise.resolve();
        }
        const flush = flushFileHandlers;
        withdrawing = Promise.resolve().then(async () => {
          if (await flush(handlers) === false) throw new Error('请先处理未保存的修改');
          remove();
        }).finally(() => { withdrawing = undefined; });
      }
      return withdrawing;
    };
  }

  function setFileHandlerFlush(flush: FlushFileHandlers) {
    flushFileHandlers = flush;
    return () => {
      if (flushFileHandlers === flush) flushFileHandlers = undefined;
    };
  }

  function resolveTabView(context: PaneContentContext) {
    const views = entries('tabViews');
    return views.find(view => view.id === context.tabId)
      ?? views.find(view => view.matches?.(context));
  }

  function resolveFileHandler(context: PaneContentContext) {
    let best: FileHandlerContribution | undefined;
    for (const handler of entries('fileHandlers')) {
      if ((!best || (handler.priority ?? 0) > (best.priority ?? 0)) && handler.matches(context)) {
        best = handler;
      }
    }
    return best;
  }

  return { entries, get, register, resolveTabView, resolveFileHandler, setFileHandlerFlush };
}

export type WorkbenchContributionRegistry = ReturnType<typeof createWorkbenchContributionRegistry>;

const registries = new WeakMap<Pinia, WorkbenchContributionRegistry>();
export function useWorkbenchContributions(pinia = getActivePinia()): WorkbenchContributionRegistry {
  if (!pinia) throw new Error('工作台贡献注册表需要 Pinia 实例');
  let registry = registries.get(pinia);
  if (!registry) {
    registry = createWorkbenchContributionRegistry();
    registries.set(pinia, registry);
  }
  return registry;
}
