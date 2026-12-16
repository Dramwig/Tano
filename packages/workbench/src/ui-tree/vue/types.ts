// SPDX-License-Identifier: Apache-2.0
import type { Ref } from 'vue';
import type {
  UiActionDescriptor,
  UiActionRisk,
  UiStatePrimitive,
  UiTreeNode,
} from '@tano.page/protocol/ui-tree';
import type { UiTreeActionResult } from '../registry';

export interface UiNodeActionDef {
  name: string;
  description?: string;
  risk?: UiActionRisk;
  paramsSchema?: UiActionDescriptor['paramsSchema'];
  run: (args: Record<string, unknown>) => Promise<UiTreeActionResult | void> | UiTreeActionResult | void;
}

export interface UiAriaFallbackOptions {
  /** Maximum interactive controls synthesized from ARIA inside this container (default 32). */
  maxControls?: number;
  /** When true, only scan ARIA controls when explicitly drilled or queried; top-level shows count + `*hasMore`. */
  lazy?: boolean;
}

export interface UiResolvedCommand {
  id: string;
  label: string;
  available?: boolean;
  risk?: UiActionRisk;
  run: () => Promise<void> | void;
}

export type UiCommandResolver = (commandId: string) => UiResolvedCommand | undefined;

export interface UiNodeSpec {
  id: string | (() => string);
  /**
   * Explicit semantic parent node ID (e.g. `'modals'`, `'sidebar:header'`).
   * When omitted, automatically inherits from the nearest Vue `useUiNode` ancestor
   * or enclosing DOM `[data-autp-node]` element.
   */
  parent?: string | (() => string | undefined);
  kind: string;
  label?: string | (() => string | undefined);
  /**
   * Action-First command binding: bind this node directly to an existing workbench command ID
   * so label, availability, risk, and execution stay single-source without duplicating handlers.
   */
  commandId?: string | (() => string | undefined);
  state?: Record<string, UiStatePrimitive> | (() => Record<string, UiStatePrimitive> | undefined);
  actions?: readonly UiNodeActionDef[] | (() => readonly UiNodeActionDef[]);
  element?: (() => HTMLElement | null | undefined) | Ref<HTMLElement | null | undefined>;
  /** Set to false (or a getter returning false) to temporarily omit this node from the tree. */
  enabled?: boolean | (() => boolean);
  /**
   * Automatically discover standard HTML/ARIA interactive controls inside this container's DOM
   * that are not already covered by explicit `v-ui-node` / `useUiNode` declarations.
   */
  ariaFallback?: boolean | UiAriaFallbackOptions;
  /** Override visualFallback flag; defaults to true when element is visible and host supports capture. */
  visualFallback?: boolean;
  untrustedSource?: string;
  /**
   * For `v-ui-node`: infer standard `activate` / `toggle` / `set_value` actions from native
   * interactive HTML elements when `actions` is not explicitly provided. Defaults to true.
   */
  defaultAction?: boolean;
}

export interface UiLiveRegistryMergeOptions {
  supportsVisualFallback?: boolean;
  expandTargetId?: string;
  /** When true (e.g. during `ui.query`), expands lazy ARIA landmarks so controls are searchable. */
  expandLazyAria?: boolean;
  /** Document to scan for active unannotated portals (dialogs/menus/listboxes). Defaults to global `document`. */
  portalDocument?: Document | null;
}

export interface UiLiveRegistryLike {
  register(spec: UiNodeSpec, fallbackParentId?: () => string | undefined): () => void;
  setCommandResolver(resolver?: UiCommandResolver): void;
  resolveElement(nodeId: string): HTMLElement | null;
  mergeIntoTree(root: UiTreeNode, options?: UiLiveRegistryMergeOptions): UiTreeNode;
  executeAction(
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<{ handled: boolean; result?: UiTreeActionResult | void }>;
  findActionDescriptor(nodeId: string, action: string): UiActionDescriptor | undefined;
  onChange(listener: () => void): () => void;
}
