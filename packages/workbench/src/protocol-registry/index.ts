// SPDX-License-Identifier: Apache-2.0
/**
 * Neutral Protocol & Registry Layer (`@tano.page/workbench/protocol-registry`, ADR 0007 S1).
 *
 * Layout-agnostic contracts and registries shared across shells and modules:
 * intent-based contributions, settings registry, AUTP module roots, and feature gating.
 */
export {
  features,
  featureChannel,
  isFeatureEnabled,
  createFeatureGate,
  defineFeatures,
  resolveFeatureChannel,
  type FeatureChannel,
  type FeatureDefinition,
} from '../features';
export {
  createWorkbenchContributionRegistry,
  useOptionalRegion,
  useWorkbenchContributions,
  type WorkbenchContributionRegistry,
} from '../shell/contributions/registry';
export * from '../shell/contributions/types';
export * from '../shell/contributions/assistant-tools';
export * from '../shell/contracts/attachments';
export * from '../shell/contracts/buffers';
export * from '../shell/contracts/updates';
export * from '../shell/contracts/workbench-session';
export * from '../shell/contracts/workbench-store';
export * from '../shell/contracts/workspace-settings';
export {
  MODULE_AUTP_ROOT_PREFIX,
  createModuleAutpSubtreeProvider,
  createShellIndependentRootProvider,
  moduleAutpRootId,
  type ModuleAutpProviderSpec,
} from '../ui-tree/module-roots';
export {
  WorkbenchUiTreeHost,
  type UiActOptions,
  type UiTreeActionResult,
  type UiTreeCaptureHandler,
  type UiTreeCaptureOutput,
  type UiTreeHostLike,
  type UiTreeRootProvider,
  type UiTreeSubtreeProvider,
  type UiTreeVisualStateProvider,
  type UiVisualStateRequest,
  type UiVisualStateResponse,
} from '../ui-tree/registry';
