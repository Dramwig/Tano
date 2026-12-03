// SPDX-License-Identifier: MIT
import type { FileEntry } from '@tano/protocol';
import type { Component } from 'vue';
import type { SettingsPage, WorkbenchViewTab } from '../../runtime';
import type { DocumentTab, OpenDocument } from '../../stores/workspace-types';
import type { useWorkspaceStore } from '../../stores/workspace';
import type { UiTreeSubtreeProvider } from '../../ui-tree/registry';
import type { WorkbenchUiTreeBindingDeps } from '../../ui-tree/workbench-binding';
import type { WorkbenchCommandsDeps } from '../navigation/use-workbench-commands';
import type { WorkbenchCommand } from '../navigation/command-palette';

export interface PaneContentContext {
  tabId: string;
  tab?: DocumentTab;
  document?: OpenDocument;
  file?: FileEntry;
}

export interface TabViewContribution {
  id: string;
  component: Component;
  tab?: Omit<WorkbenchViewTab, 'id'>;
  matches?(context: PaneContentContext): boolean;
  lifetime?: 'cached' | 'open';
  auxiliaryTopbar?: boolean;
}

export interface FileHandlerContribution {
  id: string;
  component: Component;
  priority?: number;
  renderWhileLoading?: boolean;
  matches(context: PaneContentContext): boolean;
}

export interface NavigationItem {
  id: string;
  label: string;
  component?: Component;
  available?: boolean;
}

export type CommandContribution = (WorkbenchCommand | {
  id: string;
  resolve(context: WorkbenchCommandsDeps): WorkbenchCommand;
}) & { placement?: 'file' };

export interface WorkbenchContributions {
  tabViews: TabViewContribution;
  fileHandlers: FileHandlerContribution;
  sidebarItems: NavigationItem;
  headerItems: NavigationItem;
  topbarItems: NavigationItem;
  documentToolItems: NavigationItem;
  commands: CommandContribution;
  settingsPages: SettingsPage;
  regions: { id: string; component: Component };
  uiTreeProviders: { id: string; create(deps: WorkbenchUiTreeBindingDeps): UiTreeSubtreeProvider };
}

export interface WorkbenchContributionGroup {
  id: string;
  contributions: { [K in keyof WorkbenchContributions]?: readonly WorkbenchContributions[K][] };
}

export interface FactoryContributionContext {
  store: ReturnType<typeof useWorkspaceStore>;
  native: boolean;
  mobile: boolean;
}

export interface FactoryContributionDefinition {
  id: string;
  create(context: FactoryContributionContext): WorkbenchContributionGroup['contributions'] | undefined;
}
