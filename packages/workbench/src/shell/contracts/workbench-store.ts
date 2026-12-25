// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { WorkspaceCapabilities } from '@tano.page/protocol/editor-runtime';
import type { FileEntry, ReferenceTarget, Workspace, WorkspaceLayout, WorkspacePane } from '@tano.page/protocol';
import type { WorkbenchOverlaySnapshot } from '../../runtime';
import type {
  InstalledObjectPlugin,
  MarketplaceSection,
  PluginSettingsPage,
  PluginUiDialogRequest,
  PluginWorkbenchCommand,
  PluginWorkbenchStatusBarItem,
  PluginWorkbenchView,
} from '../../stores/ports/workspace-plugins-port';
import type { WorkbenchUiTreeBindingDeps } from '../../ui-tree/workbench-binding';
import type { DockSide, PaneDrop } from '../../shells/workbench/layout/pane-layout';
import type {
  Activity,
  DocumentTab,
  ObjectRecord,
  OpenDocument,
  WorkspaceLoadingState,
} from './workbench-session';
import type { WorkspaceSettings, WorkspaceSettingsPatch } from './workspace-settings';

export interface DesktopTabLayoutStorePort {
  readonly tabs: DocumentTab[];
}

export interface DesktopTabMenuStorePort {
  activeId: string;
  close(id: string): Promise<void>;
  createBlankTab(paneId?: string): string | undefined;
  dockTab(tabId: string, drop: { paneId: string; side: DockSide }): void;
  flush?(): Promise<boolean>;
  report(error: unknown): void;
}

export interface WorkbenchCalendarStorePort {
  readonly workspace: Workspace | null;
  openCalendarTab(): void;
}

export interface AuxiliaryWindowLayoutEntry {
  layout: WorkspaceLayout;
  activePaneId: string;
}

export interface AuxiliaryWindowsStorePort {
  readonly windowLayouts: Record<string, AuxiliaryWindowLayoutEntry>;
  closeAuxiliaryWindow(windowId: string): Promise<boolean>;
  moveTabToWindow(id: string, targetId: string, drop: PaneDrop): void;
  report(error: unknown): void;
}

export interface WindowEventBridgeStorePort {
  readonly windowLayouts: Record<string, AuxiliaryWindowLayoutEntry>;
  focusPane(paneId: string): void;
}

export interface SurfaceDismissalStorePort {
  readonly workspace: Workspace | null;
  readonly busy: boolean;
  readonly pending: boolean;
  flush(): Promise<boolean>;
  refresh(): Promise<void>;
  report(error: unknown): void;
}

export interface WorkbenchKeybindingsStorePort {
  readonly workspace: Workspace | null;
  readonly active: OpenDocument | undefined;
  readonly openingWorkspace: boolean;
  readonly activePaneId: string;
  readonly isWeb: boolean;
  readonly pluginCommands: readonly PluginWorkbenchCommand[];
  flush(): Promise<boolean>;
  interactWithPlugin(interaction: {
    workspaceId: string;
    pluginId: string;
    instanceId: string;
    kind: 'command' | 'action' | 'message' | 'diagnostic';
    name: string;
    payload?: unknown;
  }): Promise<void>;
  report(error: unknown): void;
}

export interface WorkbenchHelpStorePort {
  readonly workspace: Workspace | null;
  readonly active: OpenDocument | undefined;
  readonly activeId: string;
  readonly fatal: string;
  readonly busy: boolean;
  readonly pending: boolean;
  readonly canConvertFolderDocuments: boolean;
  readonly workspaceSettings: WorkspaceSettings;
  readonly capabilities: WorkspaceCapabilities;
}

export interface WorkbenchViewsStorePort extends WorkbenchCalendarStorePort {
  readonly activeId: string;
  activePluginSidebar: string;
  readonly installedPluginWorkspace: string;
  readonly workspaceLoading: { readonly plugins: boolean };
  readonly pluginViews: readonly { readonly key: string; readonly location?: string; readonly label: string }[];
  readonly pluginSettingsRequest?: { readonly key: string; readonly sequence: number };
  registerViews(views: readonly { id: string }[], options?: { preserveOpen?: boolean }): void;
  openViewTab(id: string): void;
  openResourceTab?(uri: string): void;
}

export interface WorkbenchHistoryStorePort {
  readonly workspace: Workspace | null;
  readonly activeId: string;
  readonly busy: boolean;
  readonly isDemo: boolean;
  readonly isWeb: boolean;
  readonly tabs: readonly DocumentTab[];
  readonly pluginViews: readonly PluginWorkbenchView[];
  canNavigateHistory(direction: 1 | -1, tabId?: string): boolean;
  navigateHistory(direction: 1 | -1, tabId?: string): Promise<void>;
  openWorkspace(id: string): Promise<void>;
  openDataTable(id?: string, options?: { newTab?: boolean; historyIndex?: number }): Promise<void>;
  openPluginView(pluginId: string, viewId: string): void;
  openPluginDetail(pluginId: string): Promise<void>;
  openFile(file: FileEntry): Promise<void>;
  report(error: unknown): void;
}

export interface DesktopTabDragStorePort {
  readonly workspace: Workspace | null;
  readonly busy: boolean;
  readonly tabs: DocumentTab[];
  readonly panes: readonly WorkspacePane[];
  readonly layout: WorkspaceLayout;
  readonly windowLayouts?: Record<string, AuxiliaryWindowLayoutEntry>;
  readonly referenceTargets?: readonly ReferenceTarget[];
  paneDrop: PaneDrop | undefined;
  paneDropTabId: string;
  dirty(doc: OpenDocument): boolean;
  openFilesInNewTabsAt(ids: readonly string[], index: number, workspaceId: string): Promise<void>;
  moveTabToWindow(id: string, targetId: string, drop: PaneDrop): void;
  dockTab(tabId: string, drop: { paneId: string; side: DockSide }): void;
  moveDocument(id: string, targetId: string, side: 'before' | 'after'): void;
  report(error: unknown): void;
}

export type UiTreeHostStorePort = WorkbenchUiTreeBindingDeps['store'] & {
  readonly windowLayouts: Record<string, AuxiliaryWindowLayoutEntry>;
  readonly workspaceSettings: WorkspaceSettings;
  readonly overlaySnapshot?: WorkbenchOverlaySnapshot | null;
  readonly pluginStatusBarItems?: readonly PluginWorkbenchStatusBarItem[];
  readonly activePluginDialog?: PluginUiDialogRequest | null;
  openGraphTab(): Promise<void> | void;
  setSafeMode(enabled: boolean): void;
  resolvePluginDialog(id: string, result: unknown): void;
};

export interface EntryNavigationStorePort {
  readonly workspace: Workspace | null;
  readonly activeId: string;
  readonly active: OpenDocument | undefined;
  readonly isWeb: boolean;
  readonly objects: readonly ObjectRecord[];
  readonly referenceTargets: readonly ReferenceTarget[];
  openPluginsTab(options?: { newTab?: boolean; historyIndex?: number; section?: MarketplaceSection }): Promise<void>;
  openFile(file: FileEntry): Promise<void>;
  openFileInNewTab(file: FileEntry, options?: { rawSource?: boolean }): Promise<void>;
  openDirectory(path: string, options?: { newTab?: boolean; historyIndex?: number }): Promise<void>;
  openAttachment(file: FileEntry, options?: { newTab?: boolean; historyIndex?: number }): Promise<void>;
  openAttachmentInNewTab(file: FileEntry): Promise<void>;
  refreshWorkspaces(): Promise<boolean>;
  report(error: unknown): void;
}

export interface WorkbenchSettingsStorePort {
  readonly workspace: Workspace | null;
  readonly active: OpenDocument | undefined;
  readonly busy: boolean;
  readonly isDemo: boolean;
  readonly isWeb: boolean;
  readonly panes: readonly WorkspacePane[];
  readonly workspaceSettings: WorkspaceSettings;
  readonly workspaceSettingsError: string;
  readonly workspaceSettingsSaving: boolean;
  readonly capabilities: WorkspaceCapabilities;
  readonly capabilityError: string;
  readonly capabilitySaving: boolean;
  readonly pluginSettingsPages: PluginSettingsPage[];
  updateWorkspaceSettings(workspaceId: string, patch: WorkspaceSettingsPatch): Promise<void>;
  openViewTab(id: string): void;
  focusPane(paneId: string): void;
  openWorkspace(id?: string): Promise<void>;
  reveal(): Promise<void>;
  report(error: unknown): void;
}

export interface WorkbenchCommandsStorePort {
  readonly workspace: Workspace | null;
  readonly active: OpenDocument | undefined;
  readonly busy: boolean;
  readonly isWeb: boolean;
  readonly activePaneId: string;
  readonly capabilities: WorkspaceCapabilities;
  readonly pluginCommands: readonly PluginWorkbenchCommand[];
  createBlankTab(paneId?: string): string | undefined;
  reveal(): Promise<void>;
  openWorkspace(id?: string): Promise<void>;
  flush(): Promise<boolean>;
  interactWithPlugin(interaction: {
    workspaceId: string;
    pluginId: string;
    instanceId: string;
    kind: 'command' | 'action' | 'message' | 'diagnostic';
    name: string;
    payload?: unknown;
  }): Promise<void>;
}

export type WorkbenchShortcutsStorePort = SurfaceDismissalStorePort &
  WorkbenchCommandsStorePort &
  WorkbenchKeybindingsStorePort &
  WindowEventBridgeStorePort;

export interface AppMenuStorePort {
  readonly workspace: Workspace | null;
  readonly recent: readonly {
    readonly id: string;
    readonly name: string;
    readonly path: string;
    readonly remote?: { readonly kind?: string };
  }[];
  openWorkspace(id?: string): Promise<void>;
  report(error: unknown): void;
}

export interface CommandPaletteStorePort {
  readonly workspace: Workspace | null;
  readonly active: OpenDocument | undefined;
  readonly pluginCommands: readonly PluginWorkbenchCommand[];
  readonly pluginViews: readonly PluginWorkbenchView[];
  interactWithPlugin(interaction: {
    workspaceId: string;
    pluginId: string;
    instanceId: string;
    kind: 'command' | 'action' | 'message' | 'diagnostic';
    name: string;
    payload?: unknown;
  }): Promise<void>;
  openPluginView(pluginId: string, viewId: string): void;
  report(error: unknown): void;
}

export interface MobileRecycleStorePort {
  readonly workspace: Workspace | null;
  refresh(): Promise<void>;
}

export interface WorkspaceViewSwitcherStorePort {
  readonly pluginViews: readonly PluginWorkbenchView[];
  readonly overlaySnapshot?: WorkbenchOverlaySnapshot | null;
}

export interface NewTabPickerStorePort {
  readonly workspace: Workspace | null;
  readonly tabs: readonly DocumentTab[];
  readonly activeId: string;
  readonly busy: boolean;
  readonly fatal: string;
  openFile(file: FileEntry): Promise<void>;
}

export interface WorkspacePanesStorePort {
  readonly activePaneId: string;
  readonly detachingTabId?: string;
  readonly documents: readonly OpenDocument[];
  readonly tabs: readonly DocumentTab[];
  readonly layout: WorkspaceLayout;
  readonly windowLayouts?: Record<string, AuxiliaryWindowLayoutEntry>;
  readonly paneDrop: PaneDrop | undefined;
  readonly paneDropTabId: string;
  documentForTab(id: string): OpenDocument | undefined;
  canNavigateHistory(direction: 1 | -1, tabId?: string): boolean;
  focusPane(paneId: string): void;
  resizeSplit(splitId: string, ratio: number): void;
}

export type DesktopTabsStorePort = DesktopTabLayoutStorePort &
  DesktopTabMenuStorePort &
  DesktopTabDragStorePort & {
    readonly activePaneId?: string;
    canNavigateHistory(direction: 1 | -1, tabId?: string): boolean;
    navigateHistory(direction: 1 | -1, tabId?: string): Promise<void>;
    focusPane(paneId: string): void;
    tabDetachBlockedMessage(id: string): string | undefined;
  };

export interface ServiceBridgesStorePort {
  readonly workspace: Workspace | null;
  readonly workspaceLoading: WorkspaceLoadingState;
  readonly activePaneId: string;
  readonly activeId: string;
  report(error: unknown): void;
}

export interface WorkbenchLifecycleStorePort {
  readonly workspace: Workspace | null;
  readonly activeId: string;
  readonly activePaneId?: string;
  readonly busy: boolean;
  readonly tabs?: readonly DocumentTab[];
  readonly panes?: readonly WorkspacePane[];
  documentForTab?(id: string): OpenDocument | undefined;
  initialize(workspaceId?: string): Promise<void>;
  enableWorkspacePolling(): void;
  flush(): Promise<boolean>;
  report(error: unknown): void;
}

export interface BuildContextsStorePort {
  readonly workspace: Workspace | null;
  readonly active: OpenDocument | undefined;
  readonly activeId: string;
  readonly activities: readonly Activity[];
  readonly fatal: string;
  readonly busy: boolean;
}

export interface WorkbenchPreferencesStorePort {
  readonly workspace: Workspace | null;
  readonly active: OpenDocument | undefined;
  readonly activeId: string;
  readonly installedPlugins: readonly InstalledObjectPlugin[];
  readonly installedPluginWorkspace: string;
  readonly capabilities: WorkspaceCapabilities;
  setAutoSave(value: boolean): void;
  editDocument(id: string, content: string): void;
  report(error: unknown): void;
}

type WorkbenchStoreFactory = (pinia?: Pinia | null) => unknown;
let registeredStoreFactory: WorkbenchStoreFactory | undefined;

export function registerWorkbenchStoreFactory(factory: WorkbenchStoreFactory) {
  registeredStoreFactory = factory;
}

export function useWorkbenchStore<T = unknown>(pinia?: Pinia | null): T {
  if (!registeredStoreFactory) {
    throw new Error('工作台 Store 提供方尚未注册');
  }
  return registeredStoreFactory(pinia) as T;
}
