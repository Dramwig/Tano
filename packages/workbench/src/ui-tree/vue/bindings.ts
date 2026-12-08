// SPDX-License-Identifier: Apache-2.0
import { getActivePinia } from 'pinia';
import {
  getCurrentInstance,
  inject,
  onScopeDispose,
  provide,
  type App,
  type InjectionKey,
  type ObjectDirective,
} from 'vue';
import { resolveWorkbenchUiTreeHost } from '../../runtime';
import { AUTP_NODE_ATTR } from './aria-fallback';
import type { UiLiveRegistryLike, UiNodeSpec } from './types';

const uiNodeRegistryKey: InjectionKey<UiLiveRegistryLike> = Symbol('tano-autp-registry');
const uiNodeParentKey: InjectionKey<() => string | undefined> = Symbol('tano-autp-parent');

/**
 * Provide a `UiNodeLiveRegistry` at the Vue application or shell root.
 * Components inside `<Teleport>` or without explicit provide fall back to the
 * active Pinia's `WorkbenchUiTreeHost.getLiveRegistry()`.
 */
export function provideUiNodeRegistry(registry: UiLiveRegistryLike): void {
  provide(uiNodeRegistryKey, registry);
}

export function resolveUiNodeRegistry(): UiLiveRegistryLike | undefined {
  if (getCurrentInstance()) {
    const injected = inject(uiNodeRegistryKey, undefined);
    if (injected) return injected;
  }
  const pinia = getActivePinia();
  return resolveWorkbenchUiTreeHost(pinia)?.getLiveRegistry?.();
}

/**
 * Component-native composable for declaring a semantic AUTP UI node directly
 * inside a Vue component's `<script setup>`.
 *
 * Automatically inherits the nearest ancestor `useUiNode` as its parent,
 * provides its own `id` to descendant components, and cleans up on unmount.
 */
export function useUiNode(spec: UiNodeSpec): { stop: () => void } {
  const inheritedParent = inject(uiNodeParentKey, undefined);
  const currentId = () => (typeof spec.id === 'function' ? spec.id() : spec.id);

  // Establish scope for descendant `useUiNode` calls.
  provide(uiNodeParentKey, currentId);

  const registry = resolveUiNodeRegistry();
  if (!registry) {
    return { stop: () => {} };
  }

  const unregister = registry.register(spec, inheritedParent);
  onScopeDispose(unregister);
  return { stop: unregister };
}

export type UiNodeDirectiveValue =
  | Omit<UiNodeSpec, 'element'>
  | false
  | null
  | undefined;

interface DirectiveBindingRecord {
  id: string;
  spec: UiNodeSpec;
  unregister: () => void;
}

const directiveRecords = new WeakMap<HTMLElement, DirectiveBindingRecord>();

function syncDirective(el: HTMLElement, value: UiNodeDirectiveValue): void {
  const prev = directiveRecords.get(el);
  if (!value) {
    if (prev) {
      prev.unregister();
      directiveRecords.delete(el);
    }
    el.removeAttribute(AUTP_NODE_ATTR);
    return;
  }

  const resolvedId = typeof value.id === 'function' ? value.id() : value.id;
  if (!resolvedId) {
    if (prev) {
      prev.unregister();
      directiveRecords.delete(el);
    }
    el.removeAttribute(AUTP_NODE_ATTR);
    return;
  }

  el.setAttribute(AUTP_NODE_ATTR, resolvedId);

  if (prev) {
    // Update the mutable spec reference in place so registration token stays stable.
    Object.assign(prev.spec, value, { element: () => el });
    prev.id = resolvedId;
    return;
  }

  const registry = resolveUiNodeRegistry();
  if (!registry) return;

  const liveSpec: UiNodeSpec = {
    ...value,
    element: () => el,
  };
  const unregister = registry.register(liveSpec);
  directiveRecords.set(el, { id: resolvedId, spec: liveSpec, unregister });
}

/**
 * Template directive `v-ui-node` for attaching an AUTP semantic node directly
 * to any real DOM element.
 *
 * Example:
 * ```html
 * <button v-ui-node="{ id: 'sidebar:btn:search', parent: 'sidebar:header', kind: 'item', label: t('查找文档') }" />
 * ```
 */
export const vUiNode: ObjectDirective<HTMLElement, UiNodeDirectiveValue> = {
  mounted(el, binding) {
    syncDirective(el, binding.value);
  },
  updated(el, binding) {
    syncDirective(el, binding.value);
  },
  beforeUnmount(el) {
    syncDirective(el, undefined);
  },
};

/** Register `v-ui-node` globally on a Vue app instance. */
export function installUiTreeDirectives(app: App): void {
  app.directive('ui-node', vUiNode);
}
