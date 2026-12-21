// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import { computed, readonly, shallowRef } from 'vue';
import {
  describeWorkbenchBufferConflict,
  flushWorkbenchBuffers,
  hasDirtyWorkbenchBuffer,
  listWorkbenchBuffers,
} from '../contracts/buffers';
import { parseResourceUri, resolveResourceUri } from '../contracts/resources';
import { suggestResource } from '../../composition/discovery';
import { resolveCompositionSession } from '../../composition/session';
import type {
  BufferProviderContribution,
  FileHandlerContribution,
  KnownWorkbenchServiceContribution,
  PaneContentContext,
  WorkbenchContributionGroup,
  WorkbenchContributions,
  WorkbenchCustomService,
} from './types';

type ContributionPoint = keyof WorkbenchContributions;
type PaneMatcher = Pick<FileHandlerContribution, 'matches'>;
interface UnavailableGroup {
  id: string;
  tabs: readonly ((context: PaneContentContext) => boolean)[];
  files: readonly PaneMatcher[];
}
type FlushFileHandlers = (handlers: readonly FileHandlerContribution[]) => Promise<unknown>;
type RegisteredGroup = WorkbenchContributionGroup & { previous?: RegisteredGroup };

function contributionItemId(item: unknown): string | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const record = item as { id?: unknown; key?: unknown };
  if (typeof record.id === 'string' && record.id) return record.id;
  if (typeof record.key === 'string' && record.key) return record.key;
  return undefined;
}

export function createWorkbenchContributionRegistry(pinia?: Pinia) {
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
    const allViews = [...(contributions.views ?? []), ...(contributions.tabViews ?? [])];
    const tabs = allViews.map(({ id: tabId, matches }) =>
      (context: PaneContentContext) => context.tabId === tabId || !!matches?.(context),
    );
    const files = (contributions.fileHandlers ?? []).map(({ matches }) => ({ matches }));
    const existing = unavailableGroups.value.find(item => item.id === id);
    const merged: UnavailableGroup = {
      id,
      tabs: [...(existing?.tabs ?? []), ...tabs],
      files: [...(existing?.files ?? []), ...files],
    };
    unavailableGroups.value = [...unavailableGroups.value.filter(item => item.id !== id), merged];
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

  function rawEntries<K extends ContributionPoint>(point: K): readonly WorkbenchContributions[K][] {
    return groups.value.flatMap(group => group.contributions[point] ?? []);
  }

  // Deprecated positional points (ADR 0007 S2.3) are folded into their
  // intent-based points so every shell reads one list. Legacy header items
  // become secondary navigation; no layout position is recorded.
  const mergedViews = () => [...rawEntries('views'), ...rawEntries('tabViews')];
  const mergedStatus = () => [...rawEntries('status'), ...rawEntries('topbarItems')];
  const mergedNavigation = () => [
    ...rawEntries('navigation'),
    ...rawEntries('sidebarItems'),
    ...rawEntries('headerItems').map(item => (item.hints?.priority ? item : { ...item, hints: { ...item.hints, priority: 'secondary' as const } })),
  ];
  const merged: { [K in ContributionPoint]?: () => readonly WorkbenchContributions[K][] } = {
    views: mergedViews, tabViews: mergedViews,
    status: mergedStatus, topbarItems: mergedStatus,
    navigation: mergedNavigation,
    /** @deprecated Compatibility view for 0.x consumers; shells should read `navigation`. */
    sidebarItems: () => mergedNavigation().filter(item => item.hints?.priority !== 'secondary'),
    /** @deprecated Compatibility view for 0.x consumers; shells should read `navigation`. */
    headerItems: () => mergedNavigation().filter(item => item.hints?.priority === 'secondary'),
  };

  function entries<K extends ContributionPoint>(point: K): readonly WorkbenchContributions[K][] {
    return merged[point]?.() ?? rawEntries(point);
  }

  /** Active registrations only. Never expose the component, handler or service object. */
  function activePoints(groupId: string): readonly string[] {
    const items = groups.value.find(group => group.id === groupId)?.contributions;
    return items ? Object.entries(items).filter(([, values]) => values?.length).map(([point]) => point).sort() : [];
  }

  function get<K extends ContributionPoint>(point: K, id: string) {
    return entries(point).find(item => contributionItemId(item) === id);
  }

  function service<Id extends KnownWorkbenchServiceContribution['id']>(
    id: Id,
  ): Extract<KnownWorkbenchServiceContribution, { id: Id }> | undefined;
  function service<T extends WorkbenchCustomService = WorkbenchCustomService>(id: string): T | undefined;
  function service(id: string) {
    return get('services', id);
  }

  function register(group: WorkbenchContributionGroup, replace = false) {
    return registerGroup(group, replace, false);
  }

  // A discovery placeholder owns no buffers. Remove it synchronously in the
  // activation turn so the live handler can claim its ID without a flush.
  function registerPreview(group: WorkbenchContributionGroup) {
    return registerGroup(group, false, true);
  }

  function registerGroup(group: WorkbenchContributionGroup, replace: boolean, preview: boolean): () => Promise<void> {
    const previous = groups.value.find(existing => existing.id === group.id);
    if (previous && !replace)
      throw new Error('工作台贡献组已注册：' + group.id);
    if (previous && (previous.contributions.fileHandlers?.length || group.contributions.fileHandlers?.length)) {
      throw new Error('热替换工作台贡献时必须先撤回文件处理器');
    }

    const contributions: WorkbenchContributionGroup['contributions'] = {};
    const points: Partial<Record<ContributionPoint, readonly unknown[]>> = contributions;
    for (const point of Object.keys(group.contributions) as ContributionPoint[]) {
      const additions = group.contributions[point];
      if (!additions?.length) continue;
      const ids = new Set(
        groups.value
          .filter(existing => existing !== previous)
          .flatMap<unknown>(existing => existing.contributions[point] ?? [])
          .map(item => contributionItemId(item))
          .filter((id): id is string => !!id),
      );
      for (const item of additions) {
        const id = contributionItemId(item);
        if (!id || ids.has(id))
          throw new Error('无效或重复的工作台贡献：' + point + '/' + String(id));
        ids.add(id);
      }
      points[point] = [...additions];
    }

    const registered: RegisteredGroup = { id: group.id, contributions, previous };
    groups.value = previous
      ? groups.value.map(existing => existing === previous ? registered : existing)
      : [...groups.value, registered].sort((left, right) => order(left.id) - order(right.id));
    unavailableGroups.value = unavailableGroups.value.filter(item => item.id !== group.id);
    let withdrawing: Promise<void> | undefined;
    let disposed = false;
    const disposeGroup = () => {
      if (disposed || !group.onDispose) return Promise.resolve();
      disposed = true;
      return Promise.resolve().then(() => group.onDispose?.());
    };
    return function withdraw() {
      const head = groups.value.find(existing => existing.id === registered.id);
      if (head !== registered) {
        // A committed successor survives predecessor disposal. If a candidate
        // rolls back, its predecessor is still present and can be restored.
        let current = head;
        while (current?.previous && current.previous !== registered) current = current.previous;
        if (current?.previous === registered) current.previous = registered.previous;
        return disposeGroup();
      }
      if (!withdrawing) {
        const handlers = contributions.fileHandlers;
        const remove = () => {
          if (group.keepUnavailable && !registered.previous) rememberUnavailable(registered);
          groups.value = groups.value.flatMap(existing =>
            existing !== registered ? [existing] : registered.previous ? [registered.previous] : [],
          );
          return disposeGroup();
        };
        if (preview || !handlers?.length || !flushFileHandlers) {
          return remove();
        }
        const flush = flushFileHandlers;
        withdrawing = Promise.resolve().then(async () => {
          if (await flush(handlers) === false) throw new Error('请先处理未保存的修改');
          await remove();
        }).finally(() => { withdrawing = undefined; });
      }
      return withdrawing;
    };
  }

  function registerPoint<K extends ContributionPoint>(
    groupId: string,
    point: K,
    items: readonly WorkbenchContributions[K][],
    options?: { keepUnavailable?: boolean; managedPreflight?: boolean },
  ): () => Promise<void> {
    if (!items.length) return async () => {};
    const existing = groups.value.find(entry => entry.id === groupId);
    if (existing?.contributions[point]?.length) {
      throw new Error(`工作台贡献点已注册：${groupId}/${point}`);
    }
    const existingIds = new Set(
      groups.value
        .flatMap<unknown>(entry => entry.contributions[point] ?? [])
        .map(item => contributionItemId(item))
        .filter((id): id is string => !!id),
    );
    for (const item of items) {
      const id = contributionItemId(item);
      if (!id || existingIds.has(id)) {
        throw new Error(`无效或重复的工作台贡献：${point}/${String(id)}`);
      }
      existingIds.add(id);
    }

    const addition = [...items];
    const nextGroup: RegisteredGroup = existing
      ? {
          ...existing,
          contributions: { ...existing.contributions, [point]: addition },
        }
      : {
          id: groupId,
          contributions: { [point]: addition },
        };
    groups.value = existing
      ? groups.value.map(entry => (entry === existing ? nextGroup : entry))
      : [...groups.value, nextGroup].sort((left, right) => order(left.id) - order(right.id));
    unavailableGroups.value = unavailableGroups.value.filter(item => item.id !== groupId);

    let withdrawn = false;
    let withdrawing: Promise<void> | undefined;
    return function withdrawPoint() {
      if (withdrawn) return Promise.resolve();
      if (!withdrawing) {
        const remove = () => {
          withdrawn = true;
          if (options?.keepUnavailable && (point === 'views' || point === 'tabViews' || point === 'fileHandlers')) {
            rememberUnavailable({ id: groupId, contributions: { [point]: addition } });
          }
          groups.value = groups.value.flatMap(entry => {
            if (entry.id !== groupId) return [entry];
            if (entry.contributions[point] !== addition) return [entry];
            const remaining: WorkbenchContributionGroup['contributions'] = { ...entry.contributions };
            delete remaining[point];
            return Object.keys(remaining).length > 0 ? [{ ...entry, contributions: remaining }] : [];
          });
        };
        if (options?.managedPreflight) {
          remove();
          return Promise.resolve();
        }
        if (point === 'fileHandlers' && flushFileHandlers) {
          const flush = flushFileHandlers;
          withdrawing = Promise.resolve()
            .then(async () => {
              if ((await flush(addition as readonly FileHandlerContribution[])) === false) {
                throw new Error('请先处理未保存的修改');
              }
              remove();
            })
            .finally(() => {
              withdrawing = undefined;
            });
        } else if (point === 'buffers') {
          withdrawing = Promise.resolve()
            .then(async () => {
              const outcome = await flushWorkbenchBuffers(addition as readonly BufferProviderContribution[]);
              if (!outcome.allow) {
                throw new Error('请先处理未保存的修改或冲突');
              }
              remove();
            })
            .finally(() => {
              withdrawing = undefined;
            });
        } else {
          remove();
          return Promise.resolve();
        }
      }
      return withdrawing;
    };
  }

  async function preflightFileHandlers(handlers: readonly FileHandlerContribution[]) {
    if (handlers.length && await flushFileHandlers?.(handlers) === false) {
      throw new Error('请先处理未保存的修改');
    }
  }

  function setFileHandlerFlush(flush: FlushFileHandlers) {
    flushFileHandlers = flush;
    return () => {
      if (flushFileHandlers === flush) flushFileHandlers = undefined;
    };
  }

  function resolveTabView(context: PaneContentContext) {
    const views = entries('views');
    return views.find(view => view.id === context.tabId)
      ?? views.find(view => view.matches?.(context));
  }

  function resolveView(context: PaneContentContext) {
    return resolveTabView(context);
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

  function resolveResource(uri: string) {
    const schemes = entries('resources');
    const resolved = resolveResourceUri(schemes, uri);
    const parsed = !resolved && pinia && parseResourceUri(uri);
    if (parsed && !schemes.some(s => s.scheme === parsed.scheme)) {
      suggestResource(resolveCompositionSession(pinia), uri);
    }
    return resolved;
  }

  function listBuffers(uri?: string) {
    return listWorkbenchBuffers(entries('buffers'), uri);
  }

  function isBufferDirty(uri?: string) {
    return hasDirtyWorkbenchBuffer(entries('buffers'), uri);
  }

  function flushBuffers(uri?: string) {
    return flushWorkbenchBuffers(entries('buffers'), uri);
  }

  function describeBufferConflict(uri: string) {
    return describeWorkbenchBufferConflict(entries('buffers'), uri);
  }

  /** Label-only view actions (named controls rendered by another contribution) plus 0.x toolbar entries. */
  function viewToolbarItems() {
    const labelOnlyActions = entries('viewActionItems')
      .filter(item => !item.component && item.label)
      .map(item => ({ id: item.id, label: item.label! }));
    return [...labelOnlyActions, ...entries('viewToolbarItems'), ...entries('documentToolItems')];
  }

  function views() {
    return entries('views');
  }

  function navigation() {
    return entries('navigation');
  }

  function statusItems() {
    return entries('status');
  }

  function groupIds() {
    return groups.value.map(group => group.id);
  }

  return {
    entries, activePoints, get, service, register, registerPreview, registerPoint, groupIds,
    resolveTabView, resolveView, resolveFileHandler, setFileHandlerFlush, setGroupOrder,
    preflightFileHandlers, resolveResource, listBuffers, isBufferDirty, flushBuffers, describeBufferConflict,
    viewToolbarItems, views, navigation, statusItems,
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
    registry = createWorkbenchContributionRegistry(pinia);
    registries.set(pinia, registry);
  }
  return registry;
}

/** Re-resolve on registration and disposal, never retain a removed component. */
export function useOptionalRegion(id: string) {
  const pinia = getActivePinia();
  const registry = pinia && useWorkbenchContributions(pinia);
  return computed(() => registry?.get('regions', id)?.component);
}
