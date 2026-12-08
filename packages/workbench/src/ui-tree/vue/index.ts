// SPDX-License-Identifier: Apache-2.0
export { AUTP_NODE_ATTR, isElementVisible, scanAriaFallbackControls } from './aria-fallback';
export { UiNodeLiveRegistry } from './live-registry';
export {
  installUiTreeDirectives,
  provideUiNodeRegistry,
  resolveUiNodeRegistry,
  useUiNode,
  vUiNode,
  type UiNodeDirectiveValue,
} from './bindings';
export type {
  UiAriaFallbackOptions,
  UiCommandResolver,
  UiLiveRegistryLike,
  UiLiveRegistryMergeOptions,
  UiNodeActionDef,
  UiNodeSpec,
  UiResolvedCommand,
} from './types';
