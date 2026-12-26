// SPDX-License-Identifier: Apache-2.0
import { computed, effectScope, ref, shallowRef, type ComputedRef, type Ref, type ShallowRef } from 'vue';
import type { ApprovalPresenter } from '@tano.page/kernel';
import type { WorkspaceCapabilities } from '@tano.page/protocol/editor-runtime';
import type {
  FileEntry,
  FileRegistry,
  FileSnapshot,
  PluginAiCompleteRequest,
  PluginAiCompleteResult,
  PluginAiStructuredRequest,
  PluginAiStructuredResult,
  PluginAssistantContextProviderDefinition,
  PluginAssistantToolDefinition,
  PluginAutomationProvider,
  PluginCodeBlockRendererDefinition,
  PluginCommandDefinition,
  PluginConnection,
  PluginConnectionInput,
  PluginConnectionProvider,
  PluginEditorDecoration,
  PluginFileHandlerDefinition,
  PluginFileHandlerMode,
  PluginHostEnvironment,
  PluginJson,
  PluginManifest,
  PluginMode,
  PluginOAuthFlow,
  PluginOAuthInput,
  PluginPackage,
  PluginPackageUsage,
  PluginSettingField,
  PluginSlashCommandDefinition,
  PluginStatusBarItem,
  PluginUiBundle,
  PluginUiConfirmOptions,
  PluginUiPickOptions,
  PluginUiPromptOptions,
  PluginUiTone,
  PluginViewDefinition,
  PluginViewNode,
  ReferenceTarget,
  RelationTypeDefinition,
  Workspace,
  WorkspaceAdapter,
  WorkspacePersonalPluginPolicy,
  WorkspacePluginRule,
  WorkspaceRelation,
} from '@tano.page/protocol';
import type { PluginCatalogRelease, PluginReleaseCatalog } from '@tano.page/protocol/plugin-catalog';
import type { PluginViewHeader } from '@tano.page/protocol/plugin-sdk';
import type { CapabilityBridge } from '../../kernel-host/factory/capability-bridge';
import type { DocumentIndexPort, ObjectRecord, OpenDocument } from '../../shell/contracts/workbench-session';
import { resolveOverlayExtension, type WorkbenchOverlaySnapshot, type WorkbenchRuntime } from '../../runtime';
import type { WorkspaceDataTableRecordLike } from './workspace-data-table-port';

export interface PluginPackageRepository {
  load(workspaceId: string, integrity: string, signal: AbortSignal): Promise<string>;
  publish(workspaceId: string, integrity: string, content: string): Promise<void>;
  usage?(workspaceId: string): Promise<PluginPackageUsage>;
  remove?(workspaceId: string, integrity: string): Promise<void>;
}

/** Supplied by the product host, never by a workspace or an executing plugin. */
export interface PluginCatalogSource {
  readonly id: string;
  readonly url: string;
  readonly label: string;
  readonly kind: 'official' | 'custom';
  readonly enabled: boolean;
  readonly addedAt?: string;
}

export interface LoadedPluginCatalogSource {
  readonly source: PluginCatalogSource;
  readonly catalog?: PluginReleaseCatalog;
  readonly error?: string;
  readonly loadedAt?: string;
}

export interface PluginCatalogProvider {
  readonly source: string;
  list(signal: AbortSignal): Promise<PluginReleaseCatalog>;
  download(release: PluginCatalogRelease, signal: AbortSignal): Promise<{ pkg: PluginPackage; sourceUrl?: string }>;
}

export interface PluginSettingsRuntimeBridge {
  get(pluginId: string, schema?: readonly PluginSettingField[], key?: string): unknown;
  set(
    pluginId: string,
    schema: readonly PluginSettingField[] | undefined,
    key: string,
    value: unknown,
  ): Promise<void>;
}

export interface PluginNativeContext {
  workspaceId: string;
  pluginId: string;
  integrity: string;
  signal: AbortSignal;
}

export interface PluginRuntimeServices {
  principal?: string;
  host?: PluginHostEnvironment;
  repository?: PluginPackageRepository;
  catalog?: PluginCatalogProvider;
  connections?: PluginConnectionProvider;
  /** Owner-facing host administration. Never exposed to executable plugin code. */
  automations?: PluginAutomationProvider;
  /** Trusted host integrations, explicitly named in a package and device authorization. */
  native?: Record<string, (args: unknown, context: PluginNativeContext) => Promise<unknown>>;
  /** Optional host settings service bridge for scope-aware tano.settings.* RPCs. */
  settings?: PluginSettingsRuntimeBridge;
  /** Optional unified kernel approval presenter (defaults to `createApprovalPresenter`). */
  approve?: ApprovalPresenter;
  /** Host runtime mode ('local' | 'web' | 'demo') used for workspace settings permission checks. */
  hostMode?: 'demo' | 'web' | 'local';
  /** Optional trusted <-> sandbox capability bridge bound to the workbench kernel host. */
  capabilityBridge?: CapabilityBridge;
  /** Lazy getter resolving the workbench capability bridge when created after the workspace store. */
  getCapabilityBridge?: () => CapabilityBridge | undefined;
}

export const PLUGINS_TAB_ID = 'view:plugins';
export type MarketplaceSection = 'featured' | 'plugins' | 'templates' | 'installed' | 'customize' | 'developer';
export interface MarketplaceBreadcrumbPage {
  id: string;
  label: string;
  current?: boolean;
  disabled?: boolean;
  action?: () => void;
}
export type PluginInstallScope = 'system' | 'workspace' | 'user';
export interface InstalledObjectPlugin {
  system?: boolean;
  factory?: boolean;
  scope?: PluginInstallScope;
  shadowedUserPlugin?: boolean;
  globallyAuthorized?: boolean;
  personalCodePolicy?: WorkspacePersonalPluginPolicy;
  pathScopes?: string[];
  manifest: PluginManifest;
  enabled: boolean;
  rule?: WorkspacePluginRule;
  authorized?: boolean;
}
export type PluginChange =
  | {
      install: PluginManifest;
      package?: PluginPackage;
      binaryAssets?: Record<string, Uint8Array>;
      sourceUrl?: string;
      scope?: 'workspace' | 'user';
    }
  | { id: string; enabled: boolean; scope?: 'workspace' | 'user' }
  | { uninstall: string; scope?: 'workspace' | 'user' }
  | { id: string; forgetVersion: string }
  | { id: string; mode: PluginMode; settings: Record<string, unknown>; sourceUrl?: string; pathScopes?: string[] }
  | { id: string; settings: Record<string, unknown>; pathScopes?: string[]; scope: 'user' }
  | { personalCodePlugins: WorkspacePersonalPluginPolicy };

export interface PluginRuntimeState {
  id: string;
  instanceId: string;
  name: string;
  status: 'idle' | 'loading' | 'running' | 'blocked' | 'error';
  message: string;
  commands: PluginCommandDefinition[];
  views: (PluginViewDefinition & {
    header?: PluginViewHeader;
    tree?: PluginViewNode;
    hasUiTreeProvider?: boolean;
    custom?: { bundle: PluginUiBundle; state: PluginJson };
  })[];
  assistantTools?: PluginAssistantToolDefinition[];
  assistantContextProviders?: PluginAssistantContextProviderDefinition[];
  statusBar?: PluginStatusBarItem[];
  decorations?: Record<string, PluginEditorDecoration[]>;
  uiBundles?: Record<string, PluginUiBundle>;
  logs?: { time: string; level: 'info' | 'warn' | 'error'; message: string }[];
}
export interface PluginDevelopmentState {
  pluginId: string;
  active: boolean;
  message: string;
  updatedAt?: string;
}
export interface PluginWorkbenchView extends PluginViewDefinition {
  key: string;
  pluginId: string;
  pluginName: string;
}
export interface PluginWorkbenchCommand extends PluginCommandDefinition {
  key: string;
  pluginId: string;
  pluginName: string;
  instanceId: string;
}
export interface PluginWorkbenchFileHandler extends PluginFileHandlerDefinition {
  pluginId: string;
  pluginName: string;
  system: boolean;
  viewKey: string;
}
export interface PluginWorkbenchStatusBarItem extends PluginStatusBarItem {
  key: string;
  pluginId: string;
  pluginName: string;
  instanceId: string;
}
export interface PluginWorkbenchSlashCommand extends PluginSlashCommandDefinition {
  key: string;
  pluginId: string;
  pluginName: string;
  instanceId: string;
}
export interface PluginWorkbenchCodeBlockRenderer extends PluginCodeBlockRendererDefinition {
  key: string;
  pluginId: string;
  pluginName: string;
  instanceId: string;
  bundle?: PluginUiBundle;
  status?: 'idle' | 'loading' | 'running';
}
export interface PluginWorkbenchDecoration extends PluginEditorDecoration {
  key: string;
  pluginId: string;
  pluginName: string;
  instanceId: string;
}
export interface PluginInteraction {
  workspaceId: string;
  pluginId: string;
  instanceId: string;
  kind: 'command' | 'action' | 'message' | 'diagnostic';
  name: string;
  payload?: unknown;
}
export interface PluginSettingsPage {
  view: PluginWorkbenchView;
  workspaceId: string;
  runtime?: PluginRuntimeState;
}
export type PluginUiDialogRequest =
  | { id: string; kind: 'pick'; pluginId: string; pluginName: string; options: PluginUiPickOptions }
  | { id: string; kind: 'prompt'; pluginId: string; pluginName: string; options: PluginUiPromptOptions }
  | { id: string; kind: 'confirm'; pluginId: string; pluginName: string; options: PluginUiConfirmOptions };
export interface PluginUiToastItem {
  id: string;
  pluginId: string;
  pluginName: string;
  message: string;
  tone: PluginUiTone;
}
export interface PluginEditorBridge {
  applyEdit(id: string, before: string, after: string): Promise<boolean>;
  activeEditor?(): {
    fileId: string;
    mode: 'rich' | 'source';
    readOnly: boolean;
    selection: { from: number; to: number; empty: boolean };
    selectedText: string;
    blockType?: string;
  } | null;
  applySelectionEdit?(id: string, text: string, mode: 'insert' | 'replace'): Promise<boolean>;
}
export type PluginAiRunner = (options: {
  pluginId: string;
  pluginName: string;
  structured: boolean;
  request: PluginAiCompleteRequest | PluginAiStructuredRequest;
  signal: AbortSignal;
}) => Promise<PluginAiCompleteResult | PluginAiStructuredResult>;

export interface WorkspacePluginsStateDeps {
  adapter: WorkspaceAdapter;
  runtime: WorkbenchRuntime;
  workspace: Ref<Workspace | null>;
  fileRegistry: Ref<FileRegistry | null>;
  documents: Ref<OpenDocument[]>;
  documentIndex: DocumentIndexPort;
  dataTableRecords?: Ref<WorkspaceDataTableRecordLike[]>;
  capabilities: Ref<WorkspaceCapabilities>;
  objects: Ref<ObjectRecord[]>;
  relations: Ref<WorkspaceRelation[]>;
  relationError: Ref<string>;
  getRelationBase: () => FileSnapshot | null;
  relationDefinitions: Ref<RelationTypeDefinition[]>;
  referenceTargets: Ref<ReferenceTarget[]>;
  tabIds: Ref<string[]>;
  activeId: Ref<string>;
  installedPlugins: Ref<InstalledObjectPlugin[]>;
  activePluginSidebar: Ref<string>;
  serial: <T>(task: () => Promise<T>) => Promise<T>;
  writable: () => void;
  scheduleRefresh: () => void;
  refreshObjects: () => Promise<void>;
  openInternal: (file: FileEntry, replaceId?: string, current?: () => boolean) => Promise<void>;
  saveInternal: (doc: OpenDocument) => Promise<void>;
  ensureTabNavigation: (tabId: string, targetId?: string) => void;
  touchNavigation: () => void;
}

export interface WorkspacePluginsStatePort {
  pluginRuntime: Ref<PluginRuntimeState[]>;
  pluginHostEnvironment: PluginHostEnvironment;
  canManagePlugins: ComputedRef<boolean>;
  installedPlugins: Ref<InstalledObjectPlugin[]>;
  installedPluginWorkspace: Ref<string>;
  personalCodePluginPolicy: Ref<WorkspacePersonalPluginPolicy>;
  overlaySnapshot: ComputedRef<WorkbenchOverlaySnapshot>;
  setSafeMode: (enabled: boolean) => void;
  pluginHomeTabView: ComputedRef<PluginWorkbenchView | null>;
  pluginNewTabView: ComputedRef<PluginWorkbenchView | null>;
  pluginDevelopment: Ref<PluginDevelopmentState>;
  pluginViews: ComputedRef<PluginWorkbenchView[]>;
  pluginCommands: ComputedRef<PluginWorkbenchCommand[]>;
  pluginFileHandlers: ComputedRef<PluginWorkbenchFileHandler[]>;
  pluginSlashCommands: ComputedRef<PluginWorkbenchSlashCommand[]>;
  pluginCodeBlockRenderers: ComputedRef<PluginWorkbenchCodeBlockRenderer[]>;
  pluginDecorationsFor: (fileId: string) => PluginWorkbenchDecoration[];
  pluginStatusBarItems: ComputedRef<PluginWorkbenchStatusBarItem[]>;
  pluginContextProviders: ComputedRef<{
    key: string;
    pluginId: string;
    pluginName: string;
    provider: PluginAssistantContextProviderDefinition;
  }[]>;
  activePluginSidebar: Ref<string>;
  activeDocumentPluginSidebar: Ref<string>;
  activePluginDialog: ShallowRef<PluginUiDialogRequest | null>;
  resolvePluginDialog: (id: string, value: string | boolean | null) => void;
  pluginToasts: ShallowRef<PluginUiToastItem[]>;
  dismissPluginToast: (id: string) => void;
  pluginSettingsRequest: ShallowRef<{ key: string; sequence: number } | undefined>;
  pluginSettingsPages: ComputedRef<PluginSettingsPage[]>;
  pluginError: Ref<string>;
  refreshPlugins: (current: Workspace) => Promise<void>;
  openPluginView: (pluginId: string, viewId: string) => void;
  ensurePluginActivated: (pluginId: string) => Promise<void>;
  interactWithPlugin: (interaction: PluginInteraction) => Promise<void>;
  invokePluginAssistantTool: (pluginId: string, toolName: string, args: Record<string, unknown>) => Promise<PluginJson>;
  queryPluginAssistantContext: (
    pluginId: string,
    providerId: string,
    query: string,
  ) => Promise<{ title: string; content: string; metadata?: PluginJson }>;
  queryPluginUiTree: (
    pluginId: string,
    viewId: string,
    context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
  ) => Promise<unknown[]>;
  executePluginUiTreeAction: (
    pluginId: string,
    viewId: string,
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
    context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
  ) => Promise<{ message?: string }>;
  setPluginAiRunner: (runner?: PluginAiRunner) => void;
  startPluginOAuth: (workspaceId: string, input: PluginOAuthInput, signal: AbortSignal) => Promise<PluginOAuthFlow>;
  loadPluginConnections: (workspaceId: string, signal: AbortSignal) => Promise<PluginConnection[]>;
  savePluginConnection: (workspaceId: string, input: PluginConnectionInput, signal: AbortSignal) => Promise<PluginConnection>;
  removePluginConnection: (workspaceId: string, pluginId: string, origin: string, version: string, signal: AbortSignal) => Promise<void>;
  removePluginPackage: (integrity: string, expectedWorkspace: string) => Promise<void>;
  loadPluginPackageUsage: (expectedWorkspace: string) => Promise<PluginPackageUsage | undefined>;
  clearPluginLogs: (id: string) => void;
  userPluginIntegrities: () => Set<string>;
  setPluginEditor: (bridge?: PluginEditorBridge | ((id: string, before: string, after: string) => Promise<boolean>)) => void;
  authorizePlugin: (id: string, integrity: string | undefined, expectedWorkspace: string, options?: { allWorkspaces?: boolean }) => Promise<void>;
  restartPlugin: (id: string, expectedWorkspace: string) => Promise<void>;
  rollbackPlugin: (id: string, integrity: string, expectedWorkspace: string) => Promise<void>;
  startPluginDevelopment: (id: string, url: string) => void;
  stopPluginDevelopment: () => void;
  pluginStorageUsage: (workspaceId: string, id: string) => { used: number; limit: number };
  catalogSources: ComputedRef<readonly PluginCatalogSource[]>;
  loadedPluginCatalogs: ComputedRef<readonly LoadedPluginCatalogSource[]>;
  addCatalogSource: (url: string, label?: string) => PluginCatalogSource;
  removeCatalogSource: (sourceId: string) => void;
  toggleCatalogSource: (sourceId: string, enabled: boolean) => void;
  loadAllPluginCatalogs: (signal: AbortSignal) => Promise<readonly LoadedPluginCatalogSource[]>;
  loadPluginCatalogSource: (sourceId: string, signal: AbortSignal) => Promise<LoadedPluginCatalogSource>;
  approveCatalogInstallation: (id: string, integrity: string, expectedWorkspace: string, signal: AbortSignal) => Promise<boolean>;
  installFromCatalogSource: (sourceId: string, release: PluginCatalogRelease, expectedWorkspace: string, signal: AbortSignal, scope?: 'workspace' | 'user') => Promise<void>;
  loadPluginCatalog: (signal: AbortSignal) => Promise<PluginReleaseCatalog>;
  installCatalogRelease: (release: PluginCatalogRelease, expectedWorkspace: string, signal: AbortSignal, scope?: 'workspace' | 'user') => Promise<void>;
  cachePluginPackage: (content: string, binaryAssets?: Record<string, Uint8Array>) => Promise<string>;
  changePlugin: (change: PluginChange, expectedWorkspace: string) => Promise<void>;
  invokeFileHandlerCommand: (pluginId: string, command: string, payload: unknown) => Promise<unknown>;
  resolveFileHandler: (path: string, mode: PluginFileHandlerMode) => PluginWorkbenchFileHandler | undefined;
  isPreviewTab: (tabId: string) => boolean;
  findCatalogManifest: (tabId: string) => PluginManifest | undefined;
  catalogDetailTabIds: () => string[];
  disposeExecutor: () => void;
  disposeHostAndExecutor: () => void;
  disposePlugins: () => void;
}

export type WorkspacePluginsStateFactory = (deps: WorkspacePluginsStateDeps) => WorkspacePluginsStatePort;

const EMPTY_DEV_STATE: PluginDevelopmentState = { pluginId: '', active: false, message: '' };
const disabledError = () => Promise.reject(new Error('插件模块未启用'));

export function createWorkspacePluginsHost(deps: WorkspacePluginsStateDeps) {
  const active = shallowRef<WorkspacePluginsStatePort>();
  let pendingEditor: PluginEditorBridge | ((id: string, before: string, after: string) => Promise<boolean>) | undefined;
  let pendingAiRunner: PluginAiRunner | undefined;
  const fallbackError = shallowRef('');
  const fallbackActiveDocumentSidebar = shallowRef('');
  const fallbackRuntime = shallowRef<PluginRuntimeState[]>([]);
  const fallbackPolicy = ref<WorkspacePersonalPluginPolicy>('allow');
  const fallbackSettingsRequest = shallowRef<{ key: string; sequence: number }>();

  function attach(factory: WorkspacePluginsStateFactory): () => void {
    const scope = effectScope(true);
    const state = scope.run(() => factory(deps))!;
    if (pendingEditor) state.setPluginEditor(pendingEditor);
    if (pendingAiRunner) state.setPluginAiRunner(pendingAiRunner);
    active.value = state;
    const current = deps.workspace.value;
    if (current) {
      void state.refreshPlugins(current);
    }
    return () => {
      state.disposePlugins();
      scope.stop();
      if (active.value === state) {
        active.value = undefined;
        deps.installedPlugins.value = [];
        deps.activePluginSidebar.value = '';
      }
    };
  }

  const pluginHostEnvironment: PluginHostEnvironment = deps.runtime.plugins?.host ?? {
    coreVersion: '0.0.0',
    platform: deps.runtime.mobile
      ? 'mobile'
      : deps.adapter.mode === 'desktop'
        ? 'desktop-local'
        : deps.runtime.native
          ? 'desktop-online'
          : 'web',
  };

  return {
    attach,
    pluginRuntime: computed<PluginRuntimeState[]>({
      get: () => active.value?.pluginRuntime.value ?? fallbackRuntime.value,
      set: (value) => {
        fallbackRuntime.value = value;
        if (active.value) active.value.pluginRuntime.value = value;
      },
    }),
    pluginConnectionStorageLabel: computed(() => active.value ? deps.runtime.plugins?.connections?.storageLabel ?? '' : ''),
    pluginHostEnvironment: computed(() => active.value?.pluginHostEnvironment ?? pluginHostEnvironment),
    canManagePlugins: computed(() => active.value?.canManagePlugins.value ?? false),
    installedPluginWorkspace: computed(() => active.value?.installedPluginWorkspace.value ?? ''),
    personalCodePluginPolicy: computed<WorkspacePersonalPluginPolicy>({
      get: () => active.value?.personalCodePluginPolicy.value ?? fallbackPolicy.value,
      set: (value) => {
        fallbackPolicy.value = value;
        if (active.value) active.value.personalCodePluginPolicy.value = value;
      },
    }),
    overlaySnapshot: computed<WorkbenchOverlaySnapshot>(
      () => active.value?.overlaySnapshot.value ?? resolveOverlayExtension(deps.runtime)?.snapshot ?? { safeMode: false },
    ),
    setSafeMode: (enabled: boolean) => {
      if (active.value) active.value.setSafeMode(enabled);
      else resolveOverlayExtension(deps.runtime)?.setSafeMode(enabled);
    },
    pluginHomeTabView: computed(() => active.value?.pluginHomeTabView.value ?? null),
    pluginNewTabView: computed(() => active.value?.pluginNewTabView.value ?? null),
    pluginDevelopment: computed(() => active.value?.pluginDevelopment.value ?? EMPTY_DEV_STATE),
    pluginViews: computed(() => active.value?.pluginViews.value ?? []),
    pluginCommands: computed(() => active.value?.pluginCommands.value ?? []),
    pluginFileHandlers: computed(() => active.value?.pluginFileHandlers.value ?? []),
    pluginSlashCommands: computed(() => active.value?.pluginSlashCommands.value ?? []),
    pluginCodeBlockRenderers: computed(() => active.value?.pluginCodeBlockRenderers.value ?? []),
    pluginDecorationsFor: (fileId: string) => active.value?.pluginDecorationsFor(fileId) ?? [],
    pluginStatusBarItems: computed(() => active.value?.pluginStatusBarItems.value ?? []),
    pluginContextProviders: computed(() => active.value?.pluginContextProviders.value ?? []),
    activeDocumentPluginSidebar: computed({
      get: () => active.value?.activeDocumentPluginSidebar.value ?? fallbackActiveDocumentSidebar.value,
      set: (value: string) => {
        fallbackActiveDocumentSidebar.value = value;
        if (active.value) active.value.activeDocumentPluginSidebar.value = value;
      },
    }),
    activePluginDialog: computed(() => active.value?.activePluginDialog.value ?? null),
    resolvePluginDialog: (id: string, value: string | boolean | null) => active.value?.resolvePluginDialog(id, value),
    pluginToasts: computed(() => active.value?.pluginToasts.value ?? []),
    dismissPluginToast: (id: string) => active.value?.dismissPluginToast(id),
    pluginSettingsRequest: computed<{ key: string; sequence: number } | undefined>({
      get: () => active.value?.pluginSettingsRequest.value ?? fallbackSettingsRequest.value,
      set: (value) => {
        fallbackSettingsRequest.value = value;
        if (active.value) active.value.pluginSettingsRequest.value = value;
      },
    }),
    pluginSettingsPages: computed(() => active.value?.pluginSettingsPages.value ?? []),
    pluginError: computed({
      get: () => active.value?.pluginError.value ?? fallbackError.value,
      set: (value: string) => {
        fallbackError.value = value;
        if (active.value) active.value.pluginError.value = value;
      },
    }),
    refreshPlugins: (current: Workspace) => (active.value ? active.value.refreshPlugins(current) : Promise.resolve()),
    openPluginView: (pluginId: string, viewId: string) => active.value?.openPluginView(pluginId, viewId),
    ensurePluginActivated: (pluginId: string) =>
      active.value ? active.value.ensurePluginActivated(pluginId) : disabledError(),
    interactWithPlugin: (interaction: PluginInteraction) =>
      active.value ? active.value.interactWithPlugin(interaction) : disabledError(),
    invokePluginAssistantTool: (pluginId: string, toolName: string, args: Record<string, unknown>) =>
      active.value ? active.value.invokePluginAssistantTool(pluginId, toolName, args) : disabledError(),
    queryPluginAssistantContext: (pluginId: string, providerId: string, query: string) =>
      active.value ? active.value.queryPluginAssistantContext(pluginId, providerId, query) : disabledError(),
    queryPluginUiTree: (
      pluginId: string,
      viewId: string,
      context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
    ) =>
      active.value ? active.value.queryPluginUiTree(pluginId, viewId, context) : Promise.resolve([]),
    executePluginUiTreeAction: (
      pluginId: string,
      viewId: string,
      nodeId: string,
      action: string,
      args: Record<string, unknown>,
      context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
    ) =>
      active.value
        ? active.value.executePluginUiTreeAction(pluginId, viewId, nodeId, action, args, context)
        : disabledError(),
    setPluginAiRunner: (runner?: PluginAiRunner) => {
      pendingAiRunner = runner;
      active.value?.setPluginAiRunner(runner);
    },
    startPluginOAuth: (workspaceId: string, input: PluginOAuthInput, signal: AbortSignal) =>
      active.value ? active.value.startPluginOAuth(workspaceId, input, signal) : disabledError(),
    loadPluginConnections: (workspaceId: string, signal: AbortSignal) =>
      active.value ? active.value.loadPluginConnections(workspaceId, signal) : disabledError(),
    savePluginConnection: (workspaceId: string, input: PluginConnectionInput, signal: AbortSignal) =>
      active.value ? active.value.savePluginConnection(workspaceId, input, signal) : disabledError(),
    removePluginConnection: (workspaceId: string, pluginId: string, origin: string, version: string, signal: AbortSignal) =>
      active.value ? active.value.removePluginConnection(workspaceId, pluginId, origin, version, signal) : disabledError(),
    removePluginPackage: (integrity: string, expectedWorkspace: string) =>
      active.value ? active.value.removePluginPackage(integrity, expectedWorkspace) : disabledError(),
    loadPluginPackageUsage: (expectedWorkspace: string) =>
      active.value ? active.value.loadPluginPackageUsage(expectedWorkspace) : disabledError(),
    clearPluginLogs: (id: string) => active.value?.clearPluginLogs(id),
    userPluginIntegrities: () => active.value?.userPluginIntegrities() ?? new Set<string>(),
    setPluginEditor: (bridge?: PluginEditorBridge | ((id: string, before: string, after: string) => Promise<boolean>)) => {
      pendingEditor = bridge;
      active.value?.setPluginEditor(bridge);
    },
    authorizePlugin: (id: string, integrity: string | undefined, expectedWorkspace: string, options?: { allWorkspaces?: boolean }) =>
      active.value ? active.value.authorizePlugin(id, integrity, expectedWorkspace, options) : disabledError(),
    restartPlugin: (id: string, expectedWorkspace: string) =>
      active.value ? active.value.restartPlugin(id, expectedWorkspace) : disabledError(),
    rollbackPlugin: (id: string, integrity: string, expectedWorkspace: string) =>
      active.value ? active.value.rollbackPlugin(id, integrity, expectedWorkspace) : disabledError(),
    startPluginDevelopment: (id: string, url: string) => {
      if (!active.value) throw new Error('插件模块未启用');
      active.value.startPluginDevelopment(id, url);
    },
    stopPluginDevelopment: () => active.value?.stopPluginDevelopment(),
    pluginStorageUsage: (workspaceId: string, id: string) =>
      active.value?.pluginStorageUsage(workspaceId, id) ?? { used: 0, limit: 0 },
    catalogSources: computed(() => active.value?.catalogSources.value ?? []),
    loadedPluginCatalogs: computed(() => active.value?.loadedPluginCatalogs.value ?? []),
    addCatalogSource: (url: string, label?: string) => {
      if (!active.value) throw new Error('插件模块未启用');
      return active.value.addCatalogSource(url, label);
    },
    removeCatalogSource: (sourceId: string) => active.value?.removeCatalogSource(sourceId),
    toggleCatalogSource: (sourceId: string, enabled: boolean) => active.value?.toggleCatalogSource(sourceId, enabled),
    loadAllPluginCatalogs: (signal: AbortSignal) => active.value?.loadAllPluginCatalogs(signal) ?? Promise.resolve([]),
    loadPluginCatalogSource: (sourceId: string, signal: AbortSignal) =>
      active.value ? active.value.loadPluginCatalogSource(sourceId, signal) : disabledError(),
    approveCatalogInstallation: (id: string, integrity: string, expectedWorkspace: string, signal: AbortSignal) =>
      active.value ? active.value.approveCatalogInstallation(id, integrity, expectedWorkspace, signal) : disabledError(),
    installFromCatalogSource: (sourceId: string, release: PluginCatalogRelease, expectedWorkspace: string, signal: AbortSignal, scope?: 'workspace' | 'user') =>
      active.value ? active.value.installFromCatalogSource(sourceId, release, expectedWorkspace, signal, scope) : disabledError(),
    loadPluginCatalog: (signal: AbortSignal) =>
      active.value ? active.value.loadPluginCatalog(signal) : disabledError(),
    installCatalogRelease: (release: PluginCatalogRelease, expectedWorkspace: string, signal: AbortSignal, scope?: 'workspace' | 'user') =>
      active.value ? active.value.installCatalogRelease(release, expectedWorkspace, signal, scope) : disabledError(),
    cachePluginPackage: (content: string, binaryAssets?: Record<string, Uint8Array>) =>
      active.value ? active.value.cachePluginPackage(content, binaryAssets) : disabledError(),
    changePlugin: (change: PluginChange, expectedWorkspace: string) =>
      active.value ? active.value.changePlugin(change, expectedWorkspace) : disabledError(),
    invokeFileHandlerCommand: (pluginId: string, command: string, payload: unknown) =>
      active.value ? active.value.invokeFileHandlerCommand(pluginId, command, payload) : disabledError(),
    resolveFileHandler: (path: string, mode: PluginFileHandlerMode) =>
      active.value?.resolveFileHandler(path, mode),
    isPreviewTab: (tabId: string) => active.value?.isPreviewTab(tabId) ?? false,
    findCatalogManifest: (tabId: string) => active.value?.findCatalogManifest(tabId),
    catalogDetailTabIds: () => active.value?.catalogDetailTabIds() ?? [],
    disposeExecutor: () => active.value?.disposeExecutor(),
    disposeHostAndExecutor: () => active.value?.disposeHostAndExecutor(),
    disposePlugins: () => active.value?.disposePlugins(),
  };
}

export type WorkspacePluginsHost = ReturnType<typeof createWorkspacePluginsHost>;
