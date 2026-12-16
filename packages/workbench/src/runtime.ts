import { getActivePinia } from 'pinia';
import type { Pinia } from 'pinia';
import type { Component } from 'vue';
import type { WorkspaceAdapter, AssistantTransport, WorkspaceObject, Workspace, FileEntry, SettingsGroupId } from '@tano/protocol';
import type { EditorExtension } from '@tano/editor/extension';
import type { ObjectStorage } from './objects/workspace-objects';
import type { CommentAuthor } from './workspace/workspace-comments';
import type { AttachmentService } from './files/attachments';
import type { SettingsPageId } from './settings/settings-window';
import type { PluginRuntimeServices } from './plugins/host';
import type { ImportAccountHost } from './import/account/types';
import type { WorkspaceImportWriter } from './stores/ports/workspace-import-port';
import type { DocumentSyncStatus } from './documents/document-status';
import type { WorkbenchKernelBridge } from './kernel/bridge';

export type { WorkbenchKernelBridge } from './kernel/bridge';

export interface WorkbenchActions {
  closeMenus(): void;
  createWorkspace(): void;
  openSettings(page?: SettingsPageId): void;
  showDiff(value: {title: string; before: string; after: string}): void;
}
export interface EditingSession {
  readonly active: { key: string; readOnly: boolean; extension?: EditorExtension } | null;
  readonly activeBusy: boolean;
  isManaging(id: string): boolean;
  /** Hosts with automatic sessions can safely hand off file mutations. */
  canMutateFile?(id: string): boolean;
  withFileMutation?<T>(ids: string[], mutation: () => Promise<T>): Promise<T>;
  /** Apply through the live editor transaction when a plugin edits a managed document. */
  applyPluginEdit?(id: string, before: string, after: string): Promise<string | void>;
  flush(): Promise<unknown>;
  suspendAll(): Promise<void>;
  dispose(): Promise<void>;
}
/** Host metadata shared with settings pages; no document content or window-local store. */
export interface SettingsPageContext {
  mode: 'demo' | 'web' | 'local';
  workspace: Pick<Workspace, 'id' | 'name' | 'path' | 'readOnly' | 'canDelete' | 'canManageSettings'> | null;
  activeFile: Pick<FileEntry, 'id' | 'path'> | null;
}
/** Components receive SettingsPageContext props, including in a separate settings window. */
export interface SettingsPage {
  id: string; label: string; group: string; terms: string; component: Component;
  groupId?: SettingsGroupId;
  icon?: Component;
  isVisible?: (context: SettingsPageContext) => boolean;
}
/** Only this metadata enters the tab store; components and business state stay in the overlay. */
export interface WorkbenchViewTab {
  id: string;
  label: string;
  icon: Component;
  /** Account views keep their tab identity across workspace switches. */
  scope?: 'account' | 'workspace';
  /** Window-local views cannot be transferred unless the overlay explicitly supports it. */
  detachable?: boolean;
  detachBlockedMessage?: string;
}
export interface WorkbenchViewActions {
  open(): void;
  showSidebar(): void;
}
/** Stable view:* IDs are restored only when registered by the current product. */
export interface WorkbenchView extends WorkbenchViewTab {
  component: Component;
  /** Collapse navigation when this view becomes active; users can reopen it. */
  collapseSidebarOnOpen?: boolean;
  sidebar?: Component;
  /** Optional control rendered in the workspace sidebar header. */
  header?: Component;
  overlay?: Component;
}
export interface WorkbenchObjectDetailsProps {
  workspaceId: string;
  object: WorkspaceObject;
  disabled: boolean;
}
export interface WorkbenchPinnedCommand {
  id: string;
  label: string;
  command: string;
  description?: string;
}
export interface WorkbenchOverlaySnapshot {
  readonly safeMode: boolean;
  readonly hiddenSidebarItems?: readonly string[];
  readonly sidebarOrder?: readonly string[];
  readonly pinnedCommands?: readonly WorkbenchPinnedCommand[];
  readonly homeTabViewKey?: string;
  readonly newTabViewKey?: string;
}
export interface WorkbenchOverlayExtension {
  readonly snapshot: WorkbenchOverlaySnapshot;
  setSafeMode(enabled: boolean): void;
  syncContext?(workspaceId: string, activeDocumentPath?: string): void;
  dispose?(): void;
}
export interface WorkbenchAssistantToolExecutionContext {
  workspaceId: string;
  workspacePath: string;
  runId: string;
  activeDocumentId?: string;
  supportsImageAttachments?: boolean;
  signal: AbortSignal;
}
export type WorkbenchAssistantToolExecutionResult =
  | { kind: 'result'; data: unknown; attachments?: import('@tano/protocol').AssistantMediaAttachment[] }
  | { kind: 'proposal'; proposal: import('@tano/protocol').AssistantProposal };
export interface WorkbenchAssistantStarter {
  id: string;
  label: string;
  prompt: string;
  icon?: Component;
  requiresActiveDocument?: boolean;
}
export interface WorkbenchAssistantCapabilityNote {
  id: string;
  label: string;
  detail?: string;
  tone?: 'default' | 'warning';
}
export interface WorkbenchAssistantProposalCardDescriptor {
  component: Component;
  kindLabel?: string;
  applyLabel?: string;
  defaultOpen?: boolean;
  hideDefaultDiff?: boolean;
  hideDefaultActions?: boolean;
}
export interface WorkbenchAssistantExtension {
  listTools(context: {
    workspaceReadOnly: boolean;
    inline: boolean;
    background: boolean;
  }): NonNullable<import('@tano/protocol').AssistantRequest['tools']>;
  toolLabel?(name: string): string | undefined;
  promptHints?(context: { workspaceReadOnly: boolean }): string[];
  executeTool(
    name: string,
    args: Record<string, unknown>,
    context: WorkbenchAssistantToolExecutionContext,
  ): Promise<WorkbenchAssistantToolExecutionResult | undefined>;
  applyProposal?(
    proposal: import('@tano/protocol').AssistantProposal,
    parsedArgs: Record<string, unknown>,
  ): Promise<{ before?: string; after: string; hash: string; fileId: string; undoSnapshot?: string } | undefined>;
  canUndoProposal?(proposal: import('@tano/protocol').AssistantProposal): boolean;
  undoProposal?(proposal: import('@tano/protocol').AssistantProposal): Promise<boolean>;
  proposalCard?(
    proposal: import('@tano/protocol').AssistantProposal,
  ): WorkbenchAssistantProposalCardDescriptor | undefined;
  starters?(context: { demo: boolean }): readonly WorkbenchAssistantStarter[];
  capabilitySummary?(context: {
    workspaceReadOnly: boolean;
    safeMode: boolean;
  }): readonly WorkbenchAssistantCapabilityNote[];
}
export interface WorkbenchExtensions {
  commands?: import('./shell/navigation/command-palette').WorkbenchCommand[];
  editing: EditingSession;
  /** Per-document persistence state, supplied by hosts that synchronize content. */
  documentStatus?(id: string): DocumentSyncStatus | undefined;
  /**
   * workspace-menu-layout can wrap built-in workspace actions through its default slot.
   * about-extra renders additional product sections inside the About settings page.
   * plugin-customize receives WorkbenchActions in the plugin center's user-facing customization tab.
   * plugin-forge receives WorkbenchActions + { canPublish, developerMode } inside the Developer Area.
   * plugin-publishing receives WorkbenchActions inside the Developer Area's submissions view.
   */
  regions: Record<string, Component>;
  views?: readonly WorkbenchView[];
  /** Optional product-owned workbench overlay hook (Safe Mode, sidebar overrides, home/new tab views). */
  overlay?: WorkbenchOverlayExtension;
  /** Optional product-owned assistant tools, prompt hints, and proposal appliers. */
  assistant?: WorkbenchAssistantExtension;
  /** Receives WorkbenchObjectDetailsProps for a saved workspace object. */
  objectDetails?: Component;
  commentAuthor?: () => CommentAuthor;
  settingsPages?: SettingsPage[];
  settingSections?: import('./settings/registry').SettingsSectionDefinition[];
  settings?: import('./settings/registry').TrustedSettingDefinition[];
  /**
   * Optional server compatibility verdict. The About page merges it with the
   * native updater into a single "Version & updates" status.
   */
  updateAdvisory?: import('./updates/update-view').UpdateAdvisorySource;
  historyView?: Component;
  readonly historyEnabled?: boolean;
  refresh(): Promise<unknown>;
  disconnect(): Promise<void>;
  showHistory?(): void;
}
export const DEFAULT_DOCUMENT_COVER_BASE_URL = 'https://assets.tano.page/covers';

export interface WorkbenchRuntime {
  adapter: WorkspaceAdapter;
  kernel?: WorkbenchKernelBridge;
  contributionLoading?: 'kernel';
  /** Absolute, localized documentation root supplied by the product host. */
  documentationBaseUrl?: string;
  /** Optional HTTPS/relative base URL hosting curated document cover WebP files. */
  documentCoverBaseUrl?: string;
  attachments?: AttachmentService;
  personalPlans?: ObjectStorage;
  assistant?: AssistantTransport;
  plugins?: PluginRuntimeServices;
  /** Optional account-import backend; desktop uses its native credential boundary by default. */
  accountImports?: ImportAccountHost;
  /** Optional lazy workspace import writer fallback used when `tano.import` is not loaded via kernel (e.g. unit tests). */
  importWriter?: WorkspaceImportWriter;
  native: boolean;
  mobile: boolean;
  /** Optional stateless overlay hook available before workspace store initialization. */
  overlay?: WorkbenchOverlayExtension;
  /** Optional stateless assistant extension hook available before workspace store initialization. */
  assistantExtension?: WorkbenchAssistantExtension;
  extensions?: () => WorkbenchExtensions;
}

// The public workbench owns this contract. Cloud implementations live outside
// the MIT source tree and receive only the adapter and extension surfaces.
export const CLOUD_EXTENSION_API_VERSION = 1 as const;
export interface CloudExtension {
  readonly apiVersion: typeof CLOUD_EXTENSION_API_VERSION;
  /** Optional stateless overlay hook resolved without instantiating workspace-bound extensions. */
  readonly overlay?: WorkbenchOverlayExtension;
  /** Optional stateless assistant extension hook resolved without instantiating workspace-bound extensions. */
  readonly assistant?: WorkbenchAssistantExtension;
  createWorkbenchExtensions(pinia: Pinia): WorkbenchExtensions;
}

const runtimes = new WeakMap<Pinia, WorkbenchRuntime>();
const uiTreeHosts = new WeakMap<Pinia, import('./ui-tree/registry').UiTreeHostLike>();
const uiTreeCaptureHandlers = new WeakMap<Pinia, import('./ui-tree/registry').UiTreeCaptureHandler>();
const uiTreeVisualStateProviders = new WeakMap<
  Pinia,
  import('./ui-tree/registry').UiTreeVisualStateProvider
>();
let customCoverBaseUrlCount = 0;

export function registerWorkbenchUiTreeHost(
  pinia: Pinia,
  host: import('./ui-tree/registry').UiTreeHostLike,
): () => void {
  uiTreeHosts.set(pinia, host);
  const existingCapture = uiTreeCaptureHandlers.get(pinia);
  if (existingCapture) {
    host.setCaptureHandler(existingCapture);
  }
  const existingVisualState = uiTreeVisualStateProviders.get(pinia);
  if (existingVisualState) {
    host.setVisualStateProvider?.(existingVisualState);
  }
  return () => {
    if (uiTreeHosts.get(pinia) === host) {
      uiTreeHosts.delete(pinia);
    }
  };
}

export function registerWorkbenchUiTreeCaptureHandler(
  pinia: Pinia,
  handler: import('./ui-tree/registry').UiTreeCaptureHandler,
): () => void {
  uiTreeCaptureHandlers.set(pinia, handler);
  uiTreeHosts.get(pinia)?.setCaptureHandler(handler);
  return () => {
    if (uiTreeCaptureHandlers.get(pinia) === handler) {
      uiTreeCaptureHandlers.delete(pinia);
      uiTreeHosts.get(pinia)?.setCaptureHandler(undefined);
    }
  };
}

export function registerWorkbenchUiTreeVisualStateProvider(
  pinia: Pinia,
  provider: import('./ui-tree/registry').UiTreeVisualStateProvider,
): () => void {
  uiTreeVisualStateProviders.set(pinia, provider);
  uiTreeHosts.get(pinia)?.setVisualStateProvider?.(provider);
  return () => {
    if (uiTreeVisualStateProviders.get(pinia) === provider) {
      uiTreeVisualStateProviders.delete(pinia);
      uiTreeHosts.get(pinia)?.setVisualStateProvider?.(undefined);
    }
  };
}

export function resolveWorkbenchUiTreeHost(
  explicitPinia?: Pinia,
): import('./ui-tree/registry').UiTreeHostLike | undefined {
  const pinia = explicitPinia ?? getActivePinia();
  return pinia ? uiTreeHosts.get(pinia) : undefined;
}
export function configureWorkbench(pinia: Pinia, runtime: WorkbenchRuntime) {
  if (runtimes.has(pinia)) throw new Error('工作台实例已配置；切换存储请创建新实例');
  const defaultImportWriter: WorkspaceImportWriter = async (
    adapter,
    prepared,
    folderName,
    expectedWorkspaceId,
    options,
  ) => {
    const { writeWorkspaceImport } = await import('./import/workspace-import');
    return writeWorkspaceImport(adapter, prepared, folderName, expectedWorkspaceId, options);
  };
  runtimes.set(pinia, {
    ...runtime,
    importWriter: runtime.importWriter ?? defaultImportWriter,
  });
  if (runtime.documentCoverBaseUrl) customCoverBaseUrlCount++;
  if (runtime.native && !runtime.mobile) {
    void import('./assistant/agents/live-bridge')
      .then(mod => mod.startDesktopLiveBridge(pinia))
      .catch(() => {});
  }
  return pinia;
}
export function configureWorkbenchWithCloudExtension(
  pinia: Pinia,
  runtime: Omit<WorkbenchRuntime, 'extensions' | 'overlay' | 'assistantExtension'>,
  cloud: CloudExtension,
) {
  if (cloud.apiVersion !== CLOUD_EXTENSION_API_VERSION)
    throw new Error(`不支持的云扩展接口版本：${cloud.apiVersion}`);
  return configureWorkbench(pinia, {
    ...runtime,
    ...(cloud.overlay ? { overlay: cloud.overlay } : {}),
    ...(cloud.assistant ? { assistantExtension: cloud.assistant } : {}),
    extensions: () => cloud.createWorkbenchExtensions(pinia),
  });
}
export function resolveOverlayExtension(runtime: WorkbenchRuntime): WorkbenchOverlayExtension | undefined {
  return runtime.overlay ?? runtime.extensions?.().overlay;
}
export function resolveAssistantExtension(runtime: WorkbenchRuntime): WorkbenchAssistantExtension | undefined {
  return runtime.assistantExtension ?? runtime.extensions?.().assistant;
}
export function useWorkbenchRuntime(explicitPinia?: Pinia): WorkbenchRuntime {
  const pinia = explicitPinia ?? getActivePinia();
  const runtime = pinia && runtimes.get(pinia);
  if (!runtime) throw new Error('工作台缺少存储配置');
  return runtime;
}
export function resolveDocumentCoverBaseUrl(pinia?: Pinia): string {
  const active = pinia ?? (customCoverBaseUrlCount > 0 ? getActivePinia() : undefined);
  const configured = active ? runtimes.get(active)?.documentCoverBaseUrl : undefined;
  const envUrl = (import.meta as { env?: { VITE_TANO_COVER_BASE_URL?: string } }).env
    ?.VITE_TANO_COVER_BASE_URL;
  const raw = (configured ?? envUrl ?? DEFAULT_DOCUMENT_COVER_BASE_URL).trim();
  return (raw || DEFAULT_DOCUMENT_COVER_BASE_URL).replace(/\/+$/, '');
}
export function createLocalExtensions(): WorkbenchExtensions {
  const done = async () => {};
  return { editing: { active: null, activeBusy: false, isManaging: () => false, flush: done, suspendAll: done, dispose: done }, regions: {}, refresh: done, disconnect: done };
}
