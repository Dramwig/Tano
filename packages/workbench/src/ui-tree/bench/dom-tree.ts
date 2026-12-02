// SPDX-License-Identifier: MIT
import type { UiTreeNode } from '@tano/protocol/ui-tree';
import {
  accessibleNameOf, countAriaFallbackControls, createPortalDismissAction,
  isElementVisible, normalizeAutpId, runCompiledActions, scanAriaFallbackControls,
  type DomCompiledAction,
} from '../dom';

const LANDMARKS = 'main, aside, nav, header, footer, [role="region"], [role="main"], [role="navigation"], dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';
const PORTALS = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/** Bench-only L0 projection. Reads native DOM, never component specs or stores. */
export class BenchDomTree {
  private elements = new Map<string, HTMLElement>();
  private actions = new Map<string, DomCompiledAction[]>();

  resolveElement(id: string): HTMLElement | null { return this.elements.get(id) ?? null; }

  compose(expandTargetId?: string, expandAll = false, capture = false): { root: UiTreeNode; focusedNodeId?: string } {
    this.elements.clear();
    this.actions.clear();
    const root: UiTreeNode = { id: 'workbench', kind: 'app', children: [{ id: 'window:main', kind: 'window', children: [] }] };
    if (typeof document === 'undefined' || !document.body) return { root };
    const containers = [document.body, ...document.querySelectorAll<HTMLElement>(LANDMARKS)].filter(isElementVisible);
    const scope = new Set(containers);
    const owner = (element: HTMLElement): HTMLElement | undefined => {
      let current = element.parentElement;
      while (current) {
        if (scope.has(current)) return current;
        current = current.parentElement;
      }
      return undefined;
    };
    const used = new Set(['workbench', 'window:main']);
    const nodes = new Map<HTMLElement, UiTreeNode>();
    let focusedNodeId: string | undefined;
    for (let i = 0; i < containers.length; i++) {
      const container = containers[i]!;
      const base = normalizeAutpId(`dom:${container.id || container.getAttribute('role') || container.tagName.toLowerCase()}`);
      let id = base;
      for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
      used.add(id);
      const portal = container.matches(PORTALS);
      const label = container.getAttribute('aria-label') ||
        (container.hasAttribute('aria-labelledby') ? accessibleNameOf(container) : container.getAttribute('role') || container.tagName.toLowerCase());
      const options = {
        ignoreExplicitNodes: true,
        includeElement: (el: HTMLElement) => owner(el) === container,
        usedIds: used,
        maxControls: 256,
      };
      const expanded = expandAll || portal || expandTargetId === id || !!expandTargetId?.startsWith(`aria:${id}:`);
      const count = countAriaFallbackControls(container, options);
      const node: UiTreeNode = {
        id, kind: portal ? (container.getAttribute('role') || 'modal') : 'pane',
        ...(label ? { label } : {}), state: { source: 'aria', controls: count },
        ...(capture ? { visualFallback: true } : {}),
      };
      this.elements.set(id, container);
      if (portal) {
        const dismiss = createPortalDismissAction(container, label);
        this.actions.set(id, [dismiss]);
        node.actions = [{ name: dismiss.name, description: dismiss.description!, risk: dismiss.risk! }];
      }
      if (expanded) {
        const scanned = scanAriaFallbackControls(container, id, options, capture);
        node.children = scanned.nodes;
        if (scanned.hasMore) node.hasMore = true;
        for (const [key, el] of scanned.elements) {
          this.elements.set(key, el);
          if (el === document.activeElement) focusedNodeId = key;
        }
        for (const [key, defs] of scanned.actions) this.actions.set(key, defs);
      } else if (count) node.hasMore = true;
      nodes.set(container, node);
      const parent = nodes.get(owner(container)!);
      if (parent) (parent.children ??= []).push(node);
      else root.children![0]!.children!.push(node);
    }
    return { root, ...(focusedNodeId ? { focusedNodeId } : {}) };
  }

  async executeAction(id: string, action: string, args: Record<string, unknown>) {
    return runCompiledActions(id, action, args, this.actions.get(id) ?? []);
  }
}
