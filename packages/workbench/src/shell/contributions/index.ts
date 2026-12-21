// SPDX-License-Identifier: Apache-2.0
// ADR 0003 D6/D7. The base API is experimental. Domain services follow the Core release.
export {
  WORKBENCH_API_VERSION,
  isCompatibleWorkbenchApi,
  type DistroDefaultLayout,
  type DistroActivationHints,
  type DistroSuite,
  type DistroFeatureDeclaration,
  type DistroManifestMetadata,
  type DistroNativeRequirements,
  type DistroProductIdentity,
} from '@tano.page/protocol/distro';
export type { ObjectRecord } from '../contracts/workbench-session';
export { createWorkbenchContributionRegistry, useWorkbenchContributions } from './registry';
export type { WorkbenchContributionRegistry } from './registry';
export {
  describeWorkbenchBufferConflict,
  flushWorkbenchBuffers,
  hasDirtyWorkbenchBuffer,
  listWorkbenchBuffers,
} from '../contracts/buffers';
export type {
  BufferConflictDescription,
  BufferDescriptor,
  BufferFlushResult,
  BufferOrchestrationConflict,
  BufferOrchestrationFailure,
  BufferOrchestrationOutcome,
  BufferProviderContribution,
} from '../contracts/buffers';
export {
  formatResourceUri,
  isValidResourceUri,
  parseResourceUri,
  resolveResourceUri,
} from '../contracts/resources';
export type {
  ParsedResourceUri,
  ResolvedResourceUri,
  ResourceSchemeContribution,
} from '../contracts/resources';
export type {
  AgentToolContribution,
  FactoryCapabilityContext,
  FactoryCapabilityEffects,
  FactoryCapabilitySandboxExposure,
  FactoryContributionContext,
  FactoryContributionDefinition,
  FactoryConversationProvider,
  FileHandlerContribution,
  KnownWorkbenchServiceContribution,
  NavigationContribution,
  PaneContentContext,
  PersonalPlanDraft,
  StatusContribution,
  WorkbenchAssistantHandle,
  WorkbenchAssistantService,
  WorkbenchPlansService,
  ViewContribution,
  ViewSlotContribution,
  WorkbenchContributionGroup,
  WorkbenchContributions,
  WorkbenchCustomService,
} from './types';
export { registerFactoryContributions } from './factory';
export { shellContribution } from './shell-contribution';
export {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '../../kernel-host/factory/modules';
export {
  FACTORY_CAPABILITY_NAMES,
  getDefaultDistroManifest,
  getDefaultFactoryModuleLoaders,
  registerDefaultDistro,
  resolveDefaultDistroManifest,
  resolveDistroPlatform,
  tanoBaseDistroManifest,
  validateDistroManifest,
  type DistroManifest,
  type DistroModuleEntry,
} from '../../kernel-host/factory/distro-manifest-schema';
export {
  composeDistro,
  DISTRO_OVERLAY_VERSION,
  type ComposedDistro,
  type DistroOverlay,
  type DistroSuiteOperation,
} from '../../kernel-host/factory/distro-overlay';
export * from '../../kernel-host/factory/composition';
export {
  describeWorkbenchDistro,
  type DescribedWorkbenchDistro,
} from '../../kernel-host/factory/distro-describe';
export { registerWorkbenchExtensionContributions } from './extension-adapter';
