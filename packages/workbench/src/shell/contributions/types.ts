// SPDX-License-Identifier: MIT
import type { FileEntry } from '@tano/protocol';
import type { Component } from 'vue';
import type { SettingsPage, WorkbenchViewTab } from '../../runtime';
import type { DocumentTab, OpenDocument } from '../../stores/workspace-types';
import type { UiTreeSubtreeProvider } from '../../ui-tree/registry';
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
  matches(context: PaneContentContext): boolean;
}

export interface NavigationItem {
  id: string;
  label: string;
  component?: Component;
}

export interface WorkbenchContributions {
  tabViews: TabViewContribution;
  fileHandlers: FileHandlerContribution;
  sidebarItems: NavigationItem;
  headerItems: NavigationItem;
  topbarItems: NavigationItem;
  documentToolItems: NavigationItem;
  commands: WorkbenchCommand;
  settingsPages: SettingsPage;
  regions: { id: string; component: Component };
  uiTreeProviders: { id: string; create(): UiTreeSubtreeProvider };
}

export interface WorkbenchContributionGroup {
  id: string;
  contributions: { [K in keyof WorkbenchContributions]?: readonly WorkbenchContributions[K][] };
}
