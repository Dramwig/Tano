// SPDX-License-Identifier: Apache-2.0
// ADR 0003 D7. The base API is experimental. Domain services follow the Core release.
export const WORKBENCH_API_VERSION = '0.1.0' as const;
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
  NavigationItem,
  PaneContentContext,
  PersonalPlanDraft,
  WorkbenchAssistantHandle,
  WorkbenchAssistantService,
  WorkbenchPlansService,
  TabViewContribution,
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
} from '../../kernel-host/factory/distro-manifest-schema';
export { registerWorkbenchExtensionContributions } from './extension-adapter';
