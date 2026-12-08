// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { FileEntry } from '@tano/protocol';
import type { Component, Ref } from 'vue';
import type { SettingsPage, WorkbenchView, WorkbenchViewTab } from '../../runtime';
import type { DocumentTab, OpenDocument } from '../../stores/workspace-types';
import type { useWorkspaceStore } from '../../stores/workspace';
import type { UiTreeSubtreeProvider } from '../../ui-tree/registry';
import type { WorkbenchUiTreeBindingDeps } from '../../ui-tree/workbench-binding';
import type { WorkbenchContributionRegistry } from './registry';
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
  auxiliaryTopbarMatches?(context: PaneContentContext): boolean;
  home?: boolean;
  topbar?: {
    hideBreadcrumb?: boolean;
    className?: string;
    label?: string;
    navigationLabel?: string;
    surfaceRole?: 'card';
    breadcrumbPages?(): { id: string; label: string; icon?: Component; current?: boolean; disabled?: boolean }[];
  };
  extension?: WorkbenchView;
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
  sidebar?: Component;
  sidebarMatches?(view: string): boolean;
  retainSidebar?: boolean;
  workspaceIcon?: Component;
  open?(): void;
}

export type CommandContribution = (WorkbenchCommand | {
  id: string;
  resolve(context: WorkbenchCommandsDeps): WorkbenchCommand;
}) & { placement?: 'file' | 'editor' | 'extension' };

export interface CommandSource {
  id: string;
  setup(deps: WorkbenchCommandsDeps, pinia: Pinia, registry: WorkbenchContributionRegistry): Ref<WorkbenchCommand[]>;
}

export interface TopbarItem {
  id: string;
  label?: string;
  component?: Component;
  section?: 'leading' | 'trailing';
  matches?(context: PaneContentContext): boolean;
}

export interface WorkbenchContributions {
  tabViews: TabViewContribution;
  fileHandlers: FileHandlerContribution;
  sidebarItems: NavigationItem;
  headerItems: NavigationItem;
  topbarItems: TopbarItem;
  documentToolItems: NavigationItem;
  commands: CommandContribution;
  commandSources: CommandSource;
  settingsPages: SettingsPage;
  regions: { id: string; component: Component };
  uiTreeProviders: { id: string; create(deps: WorkbenchUiTreeBindingDeps): UiTreeSubtreeProvider };
}

export interface WorkbenchContributionGroup {
  id: string;
  keepUnavailable?: boolean;
  contributions: { [K in keyof WorkbenchContributions]?: readonly WorkbenchContributions[K][] };
}

export interface FactoryContributionContext {
  pinia: Pinia;
  store: ReturnType<typeof useWorkspaceStore>;
  native: boolean;
  mobile: boolean;
}

export interface FactoryContributionDefinition {
  id: string;
  create(context: FactoryContributionContext): WorkbenchContributionGroup['contributions'] | undefined;
}
