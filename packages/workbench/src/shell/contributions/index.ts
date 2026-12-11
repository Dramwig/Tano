// SPDX-License-Identifier: Apache-2.0
export { createWorkbenchContributionRegistry, useWorkbenchContributions } from './registry';
export type { WorkbenchContributionRegistry } from './registry';
export type {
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
  TabViewContribution,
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
  resolveDefaultDistroManifest,
  resolveDistroPlatform,
  tanoFactoryModuleLoaders,
  tanoMinimalDistroManifest,
  tanoWorkbenchDistroManifest,
} from '../../kernel-host/factory/distro-manifest';
export { registerWorkbenchExtensionContributions } from './extension-adapter';
