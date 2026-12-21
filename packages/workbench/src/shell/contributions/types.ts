// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type {
  CapabilityEffects,
  CapabilityHandleFactory,
  ModuleContext,
  ModuleOrigin,
} from '@tano.page/kernel';
import type {
  AssistantConnection,
  AssistantSource,
  WorkspaceObject,
  AssistantTranscriptionRequest,
  CommentKind,
  CommentThread,
  FileEntry,
  PluginJson,
  ReferenceTarget,
  Workspace,
} from '@tano.page/protocol';
import type { ContributionHints } from '@tano.page/protocol/contributions';
import type { Component, ObjectDirective, Ref, ShallowRef } from 'vue';
import type { AttachmentService } from '../contracts/attachments';
import type {
  BufferConflictDescription,
  BufferDescriptor,
  BufferFlushResult,
  BufferProviderContribution,
} from '../contracts/buffers';
import type { ResourceSchemeContribution } from '../contracts/resources';

export type {
  BufferConflictDescription,
  BufferDescriptor,
  BufferFlushResult,
  BufferProviderContribution,
  ResourceSchemeContribution,
};

/**
 * A control or status scoped to the active view (`workbench.view-status`,
 * `workbench.view-actions`). Entries with a `label` can be hidden by the user;
 * a label-only entry names a control that another contribution renders.
 * `order` sorts entries of the same kind; shells may ignore it.
 */
export interface ViewSlotContribution {
  readonly id: string;
  readonly component?: Component;
  readonly label?: string;
  readonly order?: number;
  matches?(context: PaneContentContext): boolean;
}

export interface AgentToolContribution {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly parameters?: Record<string, unknown>;
  execute(input: Record<string, unknown>): Promise<unknown> | unknown;
}
import type { SettingsPage, WorkbenchView, WorkbenchViewTab } from '../../runtime';
import type { SettingsSnapshot } from '../../settings/settings-window';
import type { SettingsSectionDefinition, TrustedSettingDefinition } from '../../settings/registry';
import type { DocumentTab, ObjectRecord, OpenDocument } from '../contracts/workbench-session';
import type { UiTreeSubtreeProvider } from '../../ui-tree/registry';
import type { WorkbenchUiTreeBindingDeps } from '../../ui-tree/workbench-binding';
import type { TrustedAssistantToolsProvider } from './assistant-tools';
import type { WorkbenchContributionRegistry } from './registry';
import type { WorkbenchCommandsDeps } from '../../shells/workbench/navigation/use-workbench-commands';
import type { WorkbenchCommand } from '../../shells/workbench/navigation/command-palette';
import type { ShortcutBindings } from '../../shells/workbench/navigation/shortcuts';

export interface PaneContentContext {
  tabId: string;
  tab?: DocumentTab;
  document?: OpenDocument;
  file?: FileEntry;
}

export interface ViewContribution {
  id: string;
  component: Component;
  tab?: Omit<WorkbenchViewTab, 'id'>;
  /** Allow multiple open tabs matched by this view to retain independent instances keyed by `tabId`. */
  multiInstance?: boolean;
  /** Resolve dynamic tab metadata (title, icon, scope, detachability) for a matched `tabId`. */
  resolveTab?(tabId: string): Omit<WorkbenchViewTab, 'id'> | undefined;
  matches?(context: PaneContentContext): boolean;
  lifetime?: 'cached' | 'open';
  auxiliaryTopbar?: boolean;
  auxiliaryTopbarMatches?(context: PaneContentContext): boolean;
  home?: boolean;
  hints?: ContributionHints;
  /** @deprecated Shell-specific hint; shells may ignore this. */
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

/** @deprecated Use `ViewContribution` (`workbench.views`). */
export type TabViewContribution = ViewContribution;

export interface FileHandlerContribution {
  id: string;
  component: Component;
  priority?: number;
  renderWhileLoading?: boolean;
  matches(context: PaneContentContext): boolean;
}

export interface NavigationContribution {
  id: string;
  label: string;
  component?: Component;
  available?: boolean;
  sidebar?: Component;
  sidebarMatches?(view: string): boolean;
  retainSidebar?: boolean;
  workspaceIcon?: Component;
  open?(): void;
  hints?: ContributionHints;
}

/** @deprecated Use `NavigationContribution` (`workbench.navigation`). */
export type NavigationItem = NavigationContribution;

export type CommandContribution = (WorkbenchCommand | {
  id: string;
  resolve(context: WorkbenchCommandsDeps): WorkbenchCommand;
}) & { icon?: Component; placement?: 'file' | 'editor' | 'extension' | 'new-tab' };

export interface CommandSource {
  id: string;
  setup(deps: WorkbenchCommandsDeps, pinia: Pinia, registry: WorkbenchContributionRegistry): Ref<WorkbenchCommand[]>;
}

export interface StatusContribution {
  id: string;
  label?: string;
  component?: Component;
  /** @deprecated Layout position from 0.x `topbarItems`; use `viewStatusItems` or `viewActionItems`. */
  section?: 'leading' | 'trailing';
  matches?(context: PaneContentContext): boolean;
  hints?: ContributionHints;
}

/** @deprecated Use `StatusContribution` (`workbench.status`). */
export type TopbarItem = StatusContribution;

export interface WorkbenchUpdatesService {
  id: 'updates';
  readonly state: SettingsSnapshot['updates'];
  check(): Promise<void>;
  download(): Promise<void>;
  install(): Promise<void>;
}

export interface WorkbenchSuggestionSessionSummary {
  readonly mode: boolean;
  readonly loading: boolean;
  readonly reviewing: boolean;
}

export interface WorkbenchSuggestionsService {
  id: 'suggestions';
  get(fileId: string): WorkbenchSuggestionSessionSummary | undefined;
  toggle(fileId: string): Promise<void>;
}

export type WorkbenchPlanScope = 'workspace' | 'personal' | 'all';

export type WorkbenchPlanDocumentSource = Pick<AssistantSource, 'selection' | 'workspaceId' | 'fileId'>;

export type WorkbenchPlanViewKind = 'calendar' | 'tasks';
export type WorkbenchCalendarViewMode = 'day' | 'four-days' | 'week' | 'month' | 'year' | 'agenda';
export interface WorkbenchCalendarDateRange {
  start: string;
  end: string;
}
export interface WorkbenchSelectionTodoSession {
  readonly text: string;
  readonly source: unknown;
  readonly workspaceName: string;
  readonly name: string;
  readonly created: ObjectRecord | undefined;
  save(name: string, append?: boolean, options?: Record<string, unknown>): Promise<void>;
}

export type PersonalPlanDraft = Pick<WorkspaceObject, 'type' | 'name' | 'description' | 'properties' | 'archived'>;

export interface WorkbenchPlansService {
  canEdit(record: ObjectRecord): boolean;
  setCompleted(record: ObjectRecord, completed: boolean): Promise<void>;
  createPersonal(draft: PersonalPlanDraft): Promise<ObjectRecord>;
  id: 'plans';
  view: WorkbenchPlanScope;
  readonly personal: readonly ObjectRecord[];
  readonly aggregatedExternalRecords: readonly ObjectRecord[];
  readonly personalWritable: boolean;
  readonly workspaceWritable: boolean;
  recordsFor(scope: WorkbenchPlanScope): ObjectRecord[];
  findEventByKey(key: string): ObjectRecord | undefined;
  extractDocumentSource(record?: ObjectRecord): WorkbenchPlanDocumentSource | undefined;
  formatCalendarPeriodTitle(date: Date, mode: WorkbenchCalendarViewMode): string;
  shiftCalendarDate(date: Date, mode: WorkbenchCalendarViewMode, offset: number): Date;
  createSelectionTodoSession?(
    text: string,
    source: ReferenceTarget,
    port: {
      create: (draft: unknown) => Promise<ObjectRecord>;
      insert: (record: ObjectRecord, append: boolean) => Promise<void>;
    },
    context?: {
      workspaceName: string;
      source: { workspaceId: string; fileId: string; selection: { text: string; from?: number; to?: number } };
    },
  ): WorkbenchSelectionTodoSession;
  readonly syncDialogOpen: boolean;
  closeSyncDialog(): void;
}

export interface WorkbenchPluginsService {
  id: 'plugins';
  readonly iconComponent: Component;
  getViewHeaderTitle(runtime: unknown, view: { pluginId: string; id: string }): string | undefined;
  getPreviewStatus(runtime: unknown, view: { pluginId: string; id: string }): { kind: 'preview'; label: string; detail: string }[];
  matchShortcutCommand(
    event: KeyboardEvent,
    commands: readonly unknown[],
    shortcuts: ShortcutBindings,
  ): { pluginId: string; instanceId: string; id: string; label: string } | undefined;
}

export interface WorkbenchButterflyPerch {
  id: string;
  scope: string;
  label: string;
  kind?: 'home' | 'component' | 'text';
  rects?: () => readonly { left: number; top: number; right: number; bottom: number }[];
  placement?: {
    edge?: 'top' | 'bottom' | 'left' | 'right' | 'center';
    align?: number;
    gap?: number;
    angle?: number;
  };
  available?: () => boolean;
  temporary?: boolean;
  onDispose?: () => void;
}

export interface WorkbenchButterflyHandle {
  readonly state: {
    readonly enabled: boolean;
    readonly phase: string;
    readonly scope: string;
    readonly visible?: boolean;
    readonly reducedMotion?: boolean;
  };
  setContext(scope: string, enabled: boolean): void;
  setReducedMotion(value: boolean): void;
  registerTarget(
    target: WorkbenchButterflyPerch & { element: () => Element | null | undefined },
  ): { update(target: WorkbenchButterflyPerch & { element: () => Element | null | undefined }): void; dispose(): void };
  flyTo(id: string): Promise<unknown>;
  returnHome(): Promise<unknown>;
  cancel(): void;
  dispose(): void;
}

export interface WorkbenchAssistantHandle {
  readonly available: boolean;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly applying: boolean;
  readonly anyBusy: boolean;
  readonly anyApplying: boolean;
  readonly canConfigure: boolean;
  readonly demo: boolean;
  opened: boolean;
  readonly displayMode: 'sidebar' | 'floating' | 'fullscreen' | 'window';
  readonly fullscreenTabId: string | undefined;
  readonly fullscreenPaneId: string | undefined;
  isFullscreenTab(id: string): boolean;
  readonly connections: readonly Readonly<Pick<AssistantConnection, 'id' | 'name' | 'endpoint' | 'kind' | 'icon' | 'platformProvider' | 'managed'>>[];
  readonly connectionId: string;
  readonly connection: Readonly<Pick<AssistantConnection, 'platformProvider' | 'managed'>> | undefined;
  readonly sessions: readonly { readonly id: string; readonly connectionId?: string }[];
  readonly session: {
    readonly id: string;
    readonly title: string;
    readonly messages: readonly unknown[];
    readonly connectionId?: string;
  } | null | undefined;
  selectConnection(id: string): Promise<void>;
  readonly canTranscribeApi: boolean;
  transcribeAudio(request: AssistantTranscriptionRequest, signal: AbortSignal): Promise<string>;
  setDisplayMode(mode: 'sidebar' | 'floating' | 'fullscreen' | 'window'): void;
  exitFullscreen(): void;
  newSession(): void;
  settle(): Promise<void>;
  stop(): void;
  setManaged(fn: (id: string) => boolean): void;
  reloadConnections(): Promise<void>;
}

export interface WorkbenchInlineRunnerHandle {
  readonly busy: boolean;
  readonly applying: boolean;
  readonly progress: string;
  readonly canTranscribeApi: boolean;
  transcribeAudio(request: AssistantTranscriptionRequest, signal: AbortSignal): Promise<string>;
  settle(): Promise<void>;
  stop(): void;
  setManaged(fn: (id: string) => boolean): void;
}

export interface WorkbenchAgentInboxHandle {
  readonly error: Ref<string>;
  settle(): Promise<void>;
  resume(): void;
}

export interface WorkbenchAssistantShellControllers {
  assistant: WorkbenchAssistantHandle;
  inlineRunner: WorkbenchInlineRunnerHandle;
  agentInbox: WorkbenchAgentInboxHandle;
  butterfly: WorkbenchButterflyHandle;
  vButterflyPerch: ObjectDirective<HTMLElement, WorkbenchButterflyPerch | undefined>;
  paneButterflyScope: (paneId: string, fileId: string) => string;
}

export interface WorkbenchInlineAssistantAnchor {
  element: HTMLElement;
  getRects: () => DOMRect[];
  dispose: () => void;
}

export interface WorkbenchInlineAssistantTarget {
  paneId: string;
  fileId: string;
  text: string;
  sourceSelection: { text: string; from?: number; to?: number };
  anchor: WorkbenchInlineAssistantAnchor;
  blankBlock?: boolean;
  sessionId?: string;
}

export interface WorkbenchInlineAssistantController {
  inlineAssistant: ShallowRef<WorkbenchInlineAssistantTarget | undefined>;
  inlineAssistantPrompt: Ref<string>;
  inlineAssistantState: Ref<'input' | 'loading' | 'completed' | 'response' | 'error'>;
  inlineAssistantError: Ref<string>;
  inlineAssistantMessage: Ref<string>;
  assistantTaskActive(): boolean;
  closeInlineAssistant(): void;
  openInlineAssistant(
    paneId: string,
    fileId: string,
    text: string,
    sourceSelection?: { text: string; from?: number; to?: number },
    options?: { anchor?: WorkbenchInlineAssistantAnchor; blankBlock?: boolean },
  ): void;
  submitInlineAssistant(): Promise<void>;
  openBlankBlockAssistant(paneId: string, fileId: string): void;
  undoInlineAssistant(): Promise<void>;
  continueInlineConversation(): void;
  selectionTodo: ShallowRef<WorkbenchSelectionTodoSession | undefined>;
  showSourceTodo: (paneId: string, doc: OpenDocument) => boolean;
  beginSelectionTodo(paneId: string, fileId: string): void;
  openAssistant(
    paneId?: string,
    fileId?: string,
    options?: { forcePanel?: boolean; capturedSelection?: WorkbenchInlineAssistantTarget['sourceSelection'] },
  ): void;
  toggleAssistant(): void;
  startDocumentDraft(paneId: string, fileId: string): void;
  discussWithAssistant(
    paneId: string,
    fileId: string,
    request: { kind: CommentKind; thread: CommentThread; quote?: string },
  ): void;
}

export interface WorkbenchAssistantService {
  readonly id: 'assistant';
  readonly assistant: WorkbenchAssistantHandle;
  setupShellControllers(store: unknown): WorkbenchAssistantShellControllers;
  createInlineController(deps: Record<string, unknown>): WorkbenchInlineAssistantController;
  createPerchDirective(): ObjectDirective<HTMLElement, WorkbenchButterflyPerch | undefined>;
  openPage(store: unknown, id?: string, create?: boolean): void;
  /** Opens document context without sending. A busy assistant keeps its current draft. */
  openForDocument(documentId: string, prompt?: string): boolean;
  preloadPanel(): Promise<void>;
}

export interface WorkbenchTemplatesService {
  readonly id: 'templates';
  readonly libraryComponent: Component;
  readonly thumbnailComponent: Component;
  orderedBuiltinTemplates(): readonly unknown[];
  filterTemplates(templates: readonly unknown[], category: string, query: string): readonly unknown[];
  templateInfo(template: unknown): { category: string; description: string; tone: string };
  templateStructureLabel(template: unknown): string;
  documentStarter(kind: 'meeting' | 'weekly' | 'todo', workspaceName: string): string;
  templateStarterBody(content: string): string;
  list(request?: { source?: 'all' | 'builtin' | 'workspace'; shape?: 'page' | 'pages' | 'folder' }): Promise<{
    templates: Array<{
      id: string;
      name: string;
      shape: 'page' | 'pages' | 'folder';
      source: 'builtin' | 'workspace';
      variables: string[];
    }>;
  }>;
  render(request: {
    templateId?: string;
    content?: string;
    variables?: Record<string, string>;
    weekStart?: 'monday' | 'sunday';
    now?: string;
  }): Promise<{
    content: string;
    templateId?: string;
    variables: string[];
    unresolved: string[];
  }>;
  registerVariableProvider(provider: {
    readonly id: string;
    readonly names?: readonly string[];
    resolve(
      name: string,
      arg: string | undefined,
      context: {
        readonly date: Date;
        readonly now: Date;
        readonly weekStart: 'monday' | 'sunday';
        readonly variables: Readonly<Record<string, string>>;
        readonly templateId?: string;
      },
    ): string | undefined | Promise<string | undefined>;
  }): () => void;
  listVariableProviders(): readonly string[];
}

export interface WorkbenchEditorInputRulesService {
  readonly id: 'editor-input-rules';
  bindDeclarativeRules(
    moduleId: string,
    moduleName: string,
    origin: ModuleOrigin,
    rawRules: readonly unknown[],
  ): (() => void) | undefined;
  bindFallbackChineseInput(): Promise<(() => void) | undefined>;
}

export interface WorkbenchWorkspaceAttachmentsService {
  readonly id: 'workspace-attachments';
  readonly nativeAttachments: AttachmentService;
}

export interface WorkbenchCustomService {
  readonly id: string;
  readonly [key: string]: unknown;
}

export type KnownWorkbenchServiceContribution =
  | WorkbenchUpdatesService
  | WorkbenchSuggestionsService
  | WorkbenchPlansService
  | WorkbenchPluginsService
  | WorkbenchAssistantService
  | WorkbenchTemplatesService
  | WorkbenchEditorInputRulesService
  | WorkbenchWorkspaceAttachmentsService;

export type WorkbenchServiceContribution =
  | KnownWorkbenchServiceContribution
  | WorkbenchCustomService;

export interface WorkbenchContributions {
  /** Intent-based view contributions (`workbench.views`, ADR 0007 S2). */
  views: ViewContribution;
  /** Intent-based navigation entry contributions (`workbench.navigation`, ADR 0007 S2). */
  navigation: NavigationContribution;
  /** Intent-based global status contributions (`workbench.status`, ADR 0007 S2). */
  status: StatusContribution;
  /** @deprecated Use `views` (`workbench.views`). */
  tabViews: TabViewContribution;
  fileHandlers: FileHandlerContribution;
  resources: ResourceSchemeContribution;
  buffers: BufferProviderContribution;
  /** @deprecated Use `navigation` (`workbench.navigation`). */
  sidebarItems: NavigationItem;
  /** @deprecated Use `navigation` (`workbench.navigation`, `hints: { priority: 'secondary' }`). */
  headerItems: NavigationItem;
  /** @deprecated Use `status` for global status, `viewStatusItems` / `viewActionItems` for view-scoped controls. */
  topbarItems: TopbarItem;
  /** @deprecated Merged into `viewActionItems` (`workbench.view-actions`). */
  viewToolbarItems: NavigationItem;
  /** General pane view status slot (`workbench.view-status`). */
  viewStatusItems: ViewSlotContribution;
  /** General pane view action slot (`workbench.view-actions`, absorbing `viewToolbarItems`). */
  viewActionItems: ViewSlotContribution;
  /** General agent tool contributions (`workbench.agent-tools`). */
  agentTools: AgentToolContribution | TrustedAssistantToolsProvider;
  /** @deprecated Merged into `viewActionItems` (`workbench.view-actions`). */
  documentToolItems: NavigationItem;
  commands: CommandContribution;
  commandSources: CommandSource;
  settingsPages: SettingsPage;
  settingSections: SettingsSectionDefinition;
  settings: TrustedSettingDefinition;
  /** Shell-private layout regions (`shell.workbench.regions`, not part of neutral 1.0 API). */
  regions: { id: string; component: Component; isModalOpen?(): boolean };
  services: WorkbenchServiceContribution;
  uiTreeProviders: { id: string; create(deps: WorkbenchUiTreeBindingDeps): UiTreeSubtreeProvider };
}

export interface WorkbenchContributionGroup {
  id: string;
  keepUnavailable?: boolean;
  onDispose?: () => void | Promise<void>;
  contributions: { [K in keyof WorkbenchContributions]?: readonly WorkbenchContributions[K][] };
}

export interface FactoryCapabilitySandboxExposure {
  readonly enabled: true;
  readonly approvalSummary: string;
  readonly parameters?: Record<string, unknown>;
  readonly returns?: Record<string, unknown>;
  invoke(
    payload: PluginJson,
    caller: { readonly moduleId: string; readonly origin: string; readonly pathScopes?: readonly string[] },
  ): Promise<PluginJson | void> | PluginJson | void;
}

export interface FactoryCapabilityEffects extends CapabilityEffects {
  /**
   * Optional opt-in exposure to sandboxed modules (`usesServices`).
   * Capabilities are closed to sandboxed modules by default.
   */
  readonly sandbox?: FactoryCapabilitySandboxExposure;
}

export interface FactoryCapabilityContext extends Omit<ModuleContext, 'provide'> {
  /** Register mandatory asynchronous startup work before activate() returns.
   * Rejection aborts activation and runs the already-registered disposer. */
  waitUntilReady?(ready: Promise<void>): void;
  /** Request normal preflight and removal of this activation after losing
   * a required resource. Does not modify the persisted profile. */
  requestDeactivation?(): void;
  provide<T>(
    name: string,
    impl: CapabilityHandleFactory<T> | T,
    effects?: FactoryCapabilityEffects,
  ): void;
  /** Calls a sandboxed Plugin V2 service declared in `requires` (with timeout & payload size bounds). */
  callSandboxService<T = PluginJson>(
    targetModuleId: string,
    serviceName: string,
    payload?: PluginJson,
    options?: { readonly timeoutMs?: number; readonly maxPayloadBytes?: number },
  ): Promise<T>;
  /** Returns whether a sandboxed Plugin V2 service is currently available. */
  isSandboxServiceAvailable(targetModuleId: string, serviceName: string): boolean;
  /** Lists currently available sandbox module IDs providing `serviceName`. */
  listSandboxServiceProviders?(serviceName: string): readonly string[];
  /** Subscribes to availability changes for sandbox service providers. */
  onSandboxServiceProvidersChanged?(listener: () => void): () => void;
}

export interface FactoryConversationProvider {
  provide(ctx: ModuleContext, pinia: Pinia): void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface FactoryContributionContext<TStore = any> {
  pinia: Pinia;
  store: TStore;
  native: boolean;
  mobile: boolean;
  /** Optional host-provided conversation capability binder for sandbox chat views. */
  conversation?: FactoryConversationProvider;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface FactoryContributionDefinition<TStore = any> {
  id: string;
  /** Capability names this trusted module provides (registered inside `activate` via `moduleCtx.provide`). */
  provides?: readonly string[];
  /** Additional capability requirements (including optional sandbox services `tano.service.<id>.<name>`). */
  requires?: readonly (string | { readonly name: string; readonly optional?: boolean })[];
  /** The signal belongs to this activation only. Previews have no active lease. */
  create(context: FactoryContributionContext<TStore>, signal?: AbortSignal): WorkbenchContributionGroup['contributions'] | undefined;
  activate?(
    context: FactoryContributionContext<TStore>,
    moduleCtx?: FactoryCapabilityContext,
  ): void | (() => void | Promise<void>);
}
