// SPDX-License-Identifier: Apache-2.0
import { isRef } from 'vue';
import type { UiActionDescriptor, UiStatePrimitive, UiTreeNode } from '@tano.page/protocol/ui-tree';
import type { UiTreeActionResult } from '../registry';
import {
  AUTP_NODE_ATTR,
  countAriaFallbackControls,
  createPortalDismissAction,
  inferDefaultElementActions,
  isElementVisible,
  readAutpRiskAttribute,
  runCompiledActions,
  scanActivePortals,
  scanAriaFallbackControls,
} from '../dom';
import type {
  UiAriaFallbackOptions,
  UiCommandResolver,
  UiLiveRegistryLike,
  UiLiveRegistryMergeOptions,
  UiNodeActionDef,
  UiNodeSpec,
} from './types';

interface LiveEntry {
  token: number;
  spec: UiNodeSpec;
  fallbackParentId?: () => string | undefined;
}

function evalValue<T>(val: T | (() => T)): T {
  return typeof val === 'function' ? (val as () => T)() : val;
}

function resolveSpecElement(spec: UiNodeSpec): HTMLElement | null {
  if (!spec.element) return null;
  const el = isRef(spec.element) ? spec.element.value : spec.element();
  return el instanceof HTMLElement ? el : null;
}

function resolveAriaOptions(
  raw: boolean | UiAriaFallbackOptions | undefined,
): UiAriaFallbackOptions | null {
  if (!raw) return null;
  if (raw === true) return {};
  return raw;
}

function toDescriptors(defs: readonly UiNodeActionDef[]): UiActionDescriptor[] {
  return defs.map(def => ({
    name: def.name,
    description: def.description ?? def.name,
    risk: def.risk ?? 'reversible',
    ...(def.paramsSchema ? { paramsSchema: def.paramsSchema } : {}),
  }));
}

function compareEntryOrder(
  a: { entry: LiveEntry; el: HTMLElement | null },
  b: { entry: LiveEntry; el: HTMLElement | null },
): number {
  if (a.el && b.el && a.el !== b.el && a.el.ownerDocument === b.el.ownerDocument) {
    const pos = a.el.compareDocumentPosition(b.el);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  }
  return a.entry.token - b.entry.token;
}

/**
 * Component-native live UI node registry for AUTP (Tier 0 + Tier 1 bridge).
 *
 * 1. Maintains live element references so DevTools highlighting and `ui.capture`
 *    resolve real DOM elements without CSS selector guesswork.
 * 2. Merges Tier 1 component declarations (`v-ui-node` / `useUiNode` / `commandId`)
 *    into the host shell tree.
 * 3. Runs Tier 0 DOM/ARIA compilation for landmark containers (with lazy disclosure)
 *    and automatically discovers open unannotated Portals (dialogs, menus, listboxes)
 *    under the `modals` layer.
 */
export class UiNodeLiveRegistry implements UiLiveRegistryLike {
  private nextToken = 1;
  private readonly entries = new Map<number, LiveEntry>();
  private readonly listeners = new Set<() => void>();
  private commandResolver?: UiCommandResolver;

  private readonly latestActionDefs = new Map<string, UiNodeActionDef[]>();
  private readonly latestAriaElements = new Map<string, HTMLElement>();

  setCommandResolver(resolver?: UiCommandResolver): void {
    this.commandResolver = resolver;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyChange(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // ignore listener errors
      }
    }
  }

  register(spec: UiNodeSpec, fallbackParentId?: () => string | undefined): () => void {
    const token = this.nextToken++;
    this.entries.set(token, { token, spec, fallbackParentId });
    this.notifyChange();
    return () => {
      if (this.entries.delete(token)) {
        this.notifyChange();
      }
    };
  }

  private activeEntries(): Array<{
    id: string;
    parentId?: string;
    entry: LiveEntry;
    el: HTMLElement | null;
  }> {
    const result: Array<{
      id: string;
      parentId?: string;
      entry: LiveEntry;
      el: HTMLElement | null;
    }> = [];

    for (const entry of this.entries.values()) {
      const enabled = entry.spec.enabled !== undefined ? evalValue(entry.spec.enabled) : true;
      if (!enabled) continue;

      const id = evalValue(entry.spec.id)?.trim();
      if (!id) continue;

      const el = resolveSpecElement(entry.spec);
      if (entry.spec.element && el && !isElementVisible(el)) {
        continue;
      }

      let parentId = entry.spec.parent !== undefined ? evalValue(entry.spec.parent) : undefined;
      if (!parentId && el) {
        const ancestor = el.parentElement?.closest(`[${AUTP_NODE_ATTR}]`);
        const ancestorId = ancestor?.getAttribute(AUTP_NODE_ATTR)?.trim();
        if (ancestorId && ancestorId !== id) {
          parentId = ancestorId;
        }
      }
      if (!parentId && entry.fallbackParentId) {
        const inherited = entry.fallbackParentId();
        if (inherited && inherited !== id) parentId = inherited;
      }

      result.push({ id, parentId, entry, el });
    }

    return result;
  }

  resolveElement(nodeId: string): HTMLElement | null {
    for (const item of this.activeEntries()) {
      if (item.id === nodeId && item.el && isElementVisible(item.el)) {
        return item.el;
      }
    }
    const ariaEl = this.latestAriaElements.get(nodeId);
    if (ariaEl && isElementVisible(ariaEl)) {
      return ariaEl;
    }
    return null;
  }

  private resolveEntryLabel(entry: LiveEntry): string | undefined {
    const explicit = entry.spec.label !== undefined ? evalValue(entry.spec.label) : undefined;
    if (explicit) return explicit;
    const cmdId = entry.spec.commandId !== undefined ? evalValue(entry.spec.commandId) : undefined;
    if (cmdId && this.commandResolver) {
      return this.commandResolver(cmdId)?.label;
    }
    return undefined;
  }

  private resolveEntryActions(entry: LiveEntry, el: HTMLElement | null, label?: string): UiNodeActionDef[] {
    if (entry.spec.actions !== undefined) {
      return [...evalValue(entry.spec.actions)];
    }

    // Action-First: reuse workbench command registry when `commandId` is declared.
    const cmdId = entry.spec.commandId !== undefined ? evalValue(entry.spec.commandId) : undefined;
    if (cmdId && this.commandResolver) {
      const cmd = this.commandResolver(cmdId);
      if (!cmd || cmd.available === false) return [];
      const attrRisk = el ? readAutpRiskAttribute(el) : undefined;
      return [
        {
          name: 'activate',
          description: `执行命令「${label || cmd.label}」`,
          risk: attrRisk ?? cmd.risk ?? 'reversible',
          run: async () => {
            await cmd.run();
            return { message: `已执行命令「${label || cmd.label}」` };
          },
        },
      ];
    }

    if (entry.spec.defaultAction !== false && el) {
      return inferDefaultElementActions(el, label);
    }
    return [];
  }

  mergeIntoTree(root: UiTreeNode, options: UiLiveRegistryMergeOptions = {}): UiTreeNode {
    this.latestActionDefs.clear();
    this.latestAriaElements.clear();

    const active = this.activeEntries();
    const byId = new Map<string, (typeof active)[number]>();
    const byParent = new Map<string, Array<(typeof active)[number]>>();
    const registeredElements = new Set<HTMLElement>();
    const eagerAriaContainers = new Set<HTMLElement>();
    const globalUsedIds = new Set<string>();

    const seedTreeIds = (node: UiTreeNode) => {
      globalUsedIds.add(node.id);
      for (const child of node.children ?? []) seedTreeIds(child);
    };
    seedTreeIds(root);

    for (const item of active) {
      byId.set(item.id, item);
      globalUsedIds.add(item.id);
      if (item.el) {
        registeredElements.add(item.el);
        const ariaOpts = resolveAriaOptions(item.entry.spec.ariaFallback);
        const willScanAria =
          ariaOpts &&
          (!ariaOpts.lazy ||
            !!options.expandLazyAria ||
            options.expandTargetId === item.id ||
            (!!options.expandTargetId && options.expandTargetId.startsWith(`aria:${item.id}:`)));
        if (willScanAria) {
          eagerAriaContainers.add(item.el);
        }
      }
      if (item.parentId) {
        const list = byParent.get(item.parentId) ?? [];
        list.push(item);
        byParent.set(item.parentId, list);
      }
    }

    const portalDoc =
      options.portalDocument !== undefined
        ? options.portalDocument
        : typeof document !== 'undefined'
          ? document
          : null;

    const visitedIds = new Set<string>();

    const buildLiveNode = (item: (typeof active)[number]): UiTreeNode => {
      const label = this.resolveEntryLabel(item.entry);
      const rawState = item.entry.spec.state !== undefined ? evalValue(item.entry.spec.state) : undefined;
      const cmdId = item.entry.spec.commandId !== undefined ? evalValue(item.entry.spec.commandId) : undefined;
      const state: Record<string, UiStatePrimitive> | undefined =
        rawState || cmdId
          ? { ...(cmdId ? { commandId: cmdId } : {}), ...(rawState ?? {}) }
          : undefined;

      const actionDefs = this.resolveEntryActions(item.entry, item.el, label);
      if (actionDefs.length) {
        this.latestActionDefs.set(item.id, actionDefs);
      }
      const visualFallback =
        item.entry.spec.visualFallback !== undefined
          ? item.entry.spec.visualFallback && !!options.supportsVisualFallback
          : !!options.supportsVisualFallback && !!item.el && isElementVisible(item.el);

      const base: UiTreeNode = {
        id: item.id,
        kind: item.entry.spec.kind,
        ...(label ? { label } : {}),
        ...(state && Object.keys(state).length ? { state } : {}),
        ...(visualFallback ? { visualFallback: true } : {}),
        ...(item.entry.spec.untrustedSource ? { untrustedSource: item.entry.spec.untrustedSource } : {}),
        ...(actionDefs.length ? { actions: toDescriptors(actionDefs) } : {}),
      };
      return enrichAndAttachChildren(base, item);
    };

    const enrichAndAttachChildren = (
      node: UiTreeNode,
      matched?: (typeof active)[number],
    ): UiTreeNode => {
      visitedIds.add(node.id);
      const live = matched ?? byId.get(node.id);

      let mergedLabel = node.label;
      let mergedState: Record<string, UiStatePrimitive> | undefined = node.state ? { ...node.state } : undefined;
      let mergedActions: UiActionDescriptor[] | undefined = node.actions ? [...node.actions] : undefined;
      let mergedVisualFallback = node.visualFallback;
      let mergedHasMore = node.hasMore;
      let mergedUntrusted = node.untrustedSource;

      if (live && !matched) {
        const liveLabel = this.resolveEntryLabel(live.entry);
        if (liveLabel) mergedLabel = liveLabel;

        const liveState = live.entry.spec.state !== undefined ? evalValue(live.entry.spec.state) : undefined;
        const cmdId = live.entry.spec.commandId !== undefined ? evalValue(live.entry.spec.commandId) : undefined;
        if ((liveState && Object.keys(liveState).length) || cmdId) {
          mergedState = {
            ...(mergedState ?? {}),
            ...(cmdId ? { commandId: cmdId } : {}),
            ...(liveState ?? {}),
          };
        }

        const liveActionDefs = this.resolveEntryActions(live.entry, live.el, mergedLabel);
        if (liveActionDefs.length) {
          this.latestActionDefs.set(node.id, liveActionDefs);
          const liveDescriptors = toDescriptors(liveActionDefs);
          const liveNames = new Set(liveDescriptors.map(a => a.name));
          mergedActions = [
            ...liveDescriptors,
            ...(mergedActions ?? []).filter(a => !liveNames.has(a.name)),
          ];
        }

        if (live.entry.spec.visualFallback !== undefined) {
          mergedVisualFallback = live.entry.spec.visualFallback && !!options.supportsVisualFallback;
        } else if (options.supportsVisualFallback && live.el && isElementVisible(live.el)) {
          mergedVisualFallback = true;
        }

        if (live.entry.spec.untrustedSource && !mergedUntrusted) {
          mergedUntrusted = live.entry.spec.untrustedSource;
        }
      }

      // First recurse into existing host children.
      const children: UiTreeNode[] = (node.children ?? []).map(child => enrichAndAttachChildren(child));
      const existingChildIds = new Set(children.map(c => c.id));

      // Attach live Vue child nodes whose parentId points to this node.
      const liveChildren = (byParent.get(node.id) ?? [])
        .filter(child => !existingChildIds.has(child.id) && !visitedIds.has(child.id))
        .sort(compareEntryOrder);

      for (const child of liveChildren) {
        existingChildIds.add(child.id);
        children.push(buildLiveNode(child));
      }

      // Tier 0 Portal auto-discovery: attach or enrich unannotated active dialogs/menus/listboxes under `modals`.
      if (node.id === 'modals' && portalDoc) {
        const portals = scanActivePortals(
          portalDoc,
          registeredElements,
          eagerAriaContainers,
          globalUsedIds,
          { ignoreSelectors: ['aside.sidebar'] },
        );
        const unmappedModalIndices = children
          .map((child, idx) => ({ child, idx }))
          .filter(
            ({ child }) =>
              child.kind === 'modal' && !byId.has(child.id) && !this.latestAriaElements.has(child.id),
          );

        for (const portal of portals) {
          // Try enriching an existing skeleton modal node (e.g. `modal:import`) rather than duplicating it.
          let targetIdx = -1;
          if (portal.kind === 'modal' && unmappedModalIndices.length) {
            const byLabel = unmappedModalIndices.find(
              item => item.child.label && item.child.label.trim() === portal.label.trim(),
            );
            const fallbackSingle =
              !byLabel && unmappedModalIndices.length === 1 ? unmappedModalIndices[0] : undefined;
            const chosen = byLabel ?? fallbackSingle;
            if (chosen) {
              targetIdx = chosen.idx;
              const removeAt = unmappedModalIndices.indexOf(chosen);
              if (removeAt >= 0) unmappedModalIndices.splice(removeAt, 1);
            }
          }

          if (targetIdx >= 0) {
            const existing = children[targetIdx]!;
            this.latestAriaElements.set(existing.id, portal.element);
            const scanned = scanAriaFallbackControls(
              portal.element,
              existing.id,
              { maxControls: 32, usedIds: globalUsedIds },
              options.supportsVisualFallback,
            );
            const childIds = new Set((existing.children ?? []).map(c => c.id));
            const mergedChildren = [...(existing.children ?? [])];
            for (const ariaNode of scanned.nodes) {
              if (!childIds.has(ariaNode.id)) {
                childIds.add(ariaNode.id);
                mergedChildren.push(ariaNode);
              }
            }
            for (const [k, v] of scanned.elements) this.latestAriaElements.set(k, v);
            for (const [k, v] of scanned.actions) this.latestActionDefs.set(k, v);

            children[targetIdx] = {
              ...existing,
              ...(options.supportsVisualFallback ? { visualFallback: true } : {}),
              ...(mergedChildren.length ? { children: mergedChildren } : {}),
              ...(existing.hasMore || scanned.hasMore ? { hasMore: true } : {}),
            };
          } else if (!existingChildIds.has(portal.id)) {
            existingChildIds.add(portal.id);
            this.latestAriaElements.set(portal.id, portal.element);
            const dismissAction = createPortalDismissAction(portal.element, portal.label);
            this.latestActionDefs.set(portal.id, [dismissAction]);
            const scanned = scanAriaFallbackControls(
              portal.element,
              portal.id,
              { maxControls: 32, usedIds: globalUsedIds },
              options.supportsVisualFallback,
            );
            for (const [k, v] of scanned.elements) this.latestAriaElements.set(k, v);
            for (const [k, v] of scanned.actions) this.latestActionDefs.set(k, v);

            children.push({
              id: portal.id,
              kind: portal.kind,
              label: portal.label,
              state: { source: 'aria', portal: true },
              ...(options.supportsVisualFallback ? { visualFallback: true } : {}),
              actions: toDescriptors([dismissAction]),
              ...(scanned.nodes.length ? { children: scanned.nodes } : {}),
              ...(scanned.hasMore ? { hasMore: true } : {}),
            });
          }
        }

        mergedState = { ...(mergedState ?? {}), count: children.length };
      }

      // Optional Tier 0 ARIA auto-discovery inside this container's DOM.
      const ariaOpts = live ? resolveAriaOptions(live.entry.spec.ariaFallback) : null;
      if (ariaOpts && live?.el && isElementVisible(live.el)) {
        const shouldScan =
          !ariaOpts.lazy ||
          !!options.expandLazyAria ||
          options.expandTargetId === node.id ||
          (!!options.expandTargetId && options.expandTargetId.startsWith(`aria:${node.id}:`));
        if (shouldScan) {
          const scanned = scanAriaFallbackControls(
            live.el,
            node.id,
            { ...ariaOpts, usedIds: globalUsedIds },
            options.supportsVisualFallback,
          );
          for (const ariaNode of scanned.nodes) {
            if (!existingChildIds.has(ariaNode.id)) {
              existingChildIds.add(ariaNode.id);
              children.push(ariaNode);
            }
          }
          for (const [k, v] of scanned.elements) this.latestAriaElements.set(k, v);
          for (const [k, v] of scanned.actions) this.latestActionDefs.set(k, v);
          if (scanned.hasMore) mergedHasMore = true;
        } else {
          // Landmark-first progressive disclosure: emit lightweight count + `*hasMore` instead of flooding context.
          const controlCount = countAriaFallbackControls(live.el);
          if (controlCount > 0) {
            mergedState = { ...(mergedState ?? {}), controls: controlCount };
            mergedHasMore = true;
          }
        }
      }

      return {
        ...node,
        ...(mergedLabel ? { label: mergedLabel } : {}),
        ...(mergedState && Object.keys(mergedState).length ? { state: mergedState } : {}),
        ...(mergedVisualFallback ? { visualFallback: true } : {}),
        ...(mergedUntrusted ? { untrustedSource: mergedUntrusted } : {}),
        ...(mergedActions?.length ? { actions: mergedActions } : {}),
        ...(children.length ? { children } : {}),
        ...(mergedHasMore ? { hasMore: true } : {}),
      };
    };

    return enrichAndAttachChildren(root);
  }

  findActionDescriptor(nodeId: string, action: string): UiActionDescriptor | undefined {
    const defs = this.latestActionDefs.get(nodeId);
    const match = defs?.find(item => item.name === action);
    if (!match) return undefined;
    return {
      name: match.name,
      description: match.description ?? match.name,
      risk: match.risk ?? 'reversible',
      ...(match.paramsSchema ? { paramsSchema: match.paramsSchema } : {}),
    };
  }

  async executeAction(
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<{ handled: boolean; result?: UiTreeActionResult | void }> {
    const defs = this.latestActionDefs.get(nodeId);
    if (defs?.some(item => item.name === action)) {
      const result = await runCompiledActions(nodeId, action, args, defs);
      return { handled: true, result };
    }
    return { handled: false };
  }
}
