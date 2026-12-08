// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import { readonly, shallowRef } from 'vue';
import type { FileHandlerContribution, PaneContentContext, WorkbenchContributionGroup, WorkbenchContributions } from './types';

type ContributionPoint = keyof WorkbenchContributions;
type PaneMatcher = Pick<FileHandlerContribution, 'matches'>;
interface UnavailableGroup {
  id: string;
  tabs: readonly ((context: PaneContentContext) => boolean)[];
  files: readonly PaneMatcher[];
}
type FlushFileHandlers = (handlers: readonly FileHandlerContribution[]) => Promise<unknown>;
type RegisteredGroup = WorkbenchContributionGroup & { previous?: RegisteredGroup };

export function createWorkbenchContributionRegistry() {
  const groups = shallowRef<readonly RegisteredGroup[]>([]);
  const unavailableGroups = shallowRef<readonly UnavailableGroup[]>([]);
  const enableGroup = shallowRef<(id: string) => Promise<void>>();
  let orderedGroupIds: readonly string[] = [];
  let flushFileHandlers: FlushFileHandlers | undefined;

  function setGroupOrder(ids: readonly string[]) {
    orderedGroupIds = [...ids];
  }

  function order(id: string) {
    const position = orderedGroupIds.indexOf(id);
    return position < 0 ? orderedGroupIds.length : position;
  }

  function setEnableGroup(enable: (id: string) => Promise<void>) {
    enableGroup.value = enable;
    return () => {
      if (enableGroup.value === enable) enableGroup.value = undefined;
    };
  }

  function rememberUnavailable(group: WorkbenchContributionGroup) {
    const { id, contributions } = group;
    const tabs = (contributions.tabViews ?? []).map(({ id: tabId, matches }) =>
      (context: PaneContentContext) => context.tabId === tabId || !!matches?.(context),
    );
    const files = (contributions.fileHandlers ?? []).map(({ matches }) => ({ matches }));
    unavailableGroups.value = [...unavailableGroups.value.filter(item => item.id !== id), { id, tabs, files }];
  }

  function isGroupUnavailable(id: string) {
    return unavailableGroups.value.some(group => group.id === id);
  }

  function unavailableTabOwner(context: PaneContentContext) {
    return unavailableGroups.value.find(group => group.tabs.some(matches => matches(context)))?.id;
  }

  function unavailableFileOwner(context: PaneContentContext) {
    return unavailableGroups.value.find(group => group.files.some(handler => handler.matches(context)))?.id;
  }

  function entries<K extends ContributionPoint>(point: K): readonly WorkbenchContributions[K][] {
    return groups.value.flatMap(group => group.contributions[point] ?? []);
  }

  function get<K extends ContributionPoint>(point: K, id: string) {
    return entries(point).find(item => item.id === id);
  }

  function register(group: WorkbenchContributionGroup, replace = false): () => Promise<void> {
    const previous = groups.value.find(existing => existing.id === group.id);
    if (previous && !replace)
      throw new Error('工作台贡献组已注册：' + group.id);
    if (previous && (previous.contributions.fileHandlers?.length || group.contributions.fileHandlers?.length)) {
      throw new Error('热替换工作台贡献时必须先撤回文件处理器');
    }

    const contributions: WorkbenchContributionGroup['contributions'] = {};
    const points: Partial<Record<ContributionPoint, readonly { id: string }[]>> = contributions;
    for (const point of Object.keys(group.contributions) as ContributionPoint[]) {
      const additions = group.contributions[point];
      if (!additions?.length) continue;
      const ids = new Set(groups.value.filter(existing => existing !== previous)
        .flatMap<{ id: string }>(existing => existing.contributions[point] ?? []).map(item => item.id));
      for (const item of additions) {
        if (!item.id || ids.has(item.id))
          throw new Error('无效或重复的工作台贡献：' + point + '/' + item.id);
        ids.add(item.id);
      }
      points[point] = [...additions];
    }

    const registered: RegisteredGroup = { id: group.id, contributions, previous };
    groups.value = previous
      ? groups.value.map(existing => existing === previous ? registered : existing)
      : [...groups.value, registered].sort((left, right) => order(left.id) - order(right.id));
    unavailableGroups.value = unavailableGroups.value.filter(item => item.id !== group.id);
    let withdrawing: Promise<void> | undefined;
    return function withdraw() {
      const head = groups.value.find(existing => existing.id === registered.id);
      if (head !== registered) {
        // A committed successor survives predecessor disposal. If a candidate
        // rolls back, its predecessor is still present and can be restored.
        let current = head;
        while (current?.previous && current.previous !== registered) current = current.previous;
        if (current?.previous === registered) current.previous = registered.previous;
        return Promise.resolve();
      }
      if (!withdrawing) {
        const handlers = contributions.fileHandlers;
        const remove = () => {
          if (group.keepUnavailable && !registered.previous) rememberUnavailable(registered);
          groups.value = groups.value.flatMap(existing =>
            existing !== registered ? [existing] : registered.previous ? [registered.previous] : [],
          );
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

  return {
    entries, get, register, resolveTabView, resolveFileHandler, setFileHandlerFlush, setGroupOrder,
    unavailableTabOwner, unavailableFileOwner, rememberUnavailable, isGroupUnavailable,
    enableGroup: readonly(enableGroup), setEnableGroup,
  };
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
