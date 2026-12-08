// SPDX-License-Identifier: Apache-2.0
export { createWorkbenchContributionRegistry, useWorkbenchContributions } from './registry';
export type { WorkbenchContributionRegistry } from './registry';
export type {
  FactoryContributionContext,
  FactoryContributionDefinition,
  FileHandlerContribution,
  NavigationItem,
  PaneContentContext,
  TabViewContribution,
  WorkbenchContributionGroup,
  WorkbenchContributions,
} from './types';
export { factoryContributions, registerFactoryContributions } from './factory';
export { registerWorkbenchExtensionContributions } from './extension-adapter';
