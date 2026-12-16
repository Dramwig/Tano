// SPDX-License-Identifier: Apache-2.0
import {
  canonicalPluginJson,
  type ExecutablePluginManifest,
  type PluginAssistantContextProviderDefinition,
  type PluginAssistantToolDefinition,
  type PluginAutomationProvider,
  type PluginCommandDefinition,
  type PluginConnectionProvider,
  type PluginEditorDecoration,
  type PluginHostEnvironment,
  type PluginJson,
  type PluginSettingField,
  type PluginStatusBarItem,
  type PluginUiBundle,
  type PluginViewDefinition,
  type PluginViewNode,
  type Workspace,
} from '@tano/protocol';
import type {
  ApprovalPresenter,
  ModuleManifest,
  ModuleStore,
  ModuleVersion,
  SandboxExecutor,
} from '@tano/kernel';
import type { CapabilityBridge } from '../../kernel-host/factory/capability-bridge';
import type { InstalledObjectPlugin } from '../workspace-plugins';
import type { PluginCatalogProvider } from '../catalog/catalog';
import type { PluginPackageRepository } from '../catalog/packages';
import type { PluginViewHeader } from '../runtime/view-header';
import type { PluginKernelSessionView } from './plugin-rpc-capabilities';

export interface PluginSettingsRuntimeBridge {
  get(pluginId: string, schema?: readonly PluginSettingField[], key?: string): unknown;
  set(
    pluginId: string,
    schema: readonly PluginSettingField[] | undefined,
    key: string,
    value: unknown,
  ): Promise<void>;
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

export interface PluginNativeContext {
  workspaceId: string;
  pluginId: string;
  integrity: string;
  signal: AbortSignal;
}

export interface PluginRuntimeState {
  id: string;
  instanceId: string;
  name: string;
  status: 'idle' | 'loading' | 'running' | 'blocked' | 'error';
  message: string;
  /** Host projection only, never sent into a plugin. */
  pendingFactoryCommands?: boolean;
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

export interface PluginAccess {
  call(method: string, params: Record<string, unknown>, assertCurrent: () => void): Promise<unknown>;
}

export interface PluginHostSession extends PluginKernelSessionView {
  stamp: string;
  system: boolean;
  timer?: ReturnType<typeof setTimeout>;
  inFlightInvocations: number;
  windowStart: number;
  calls: number;
  ui?: Record<string, PluginUiBundle>;
  start?: () => void;
  restart?: () => void;
  readyWaiters: { resolve: () => void; reject: (error: Error) => void }[];
  /** Validated ABI 1 kernel module manifest produced by convertPluginToKernelSandboxPackage on load. */
  kernelManifest?: ModuleManifest;
}

export function createMemoryModuleStore(): ModuleStore {
  const history = new Map<string, readonly ModuleVersion[]>();
  return {
    ids: () => [...history.keys()],
    history: (id) => history.get(id) ?? [],
    save(id, versions) {
      history.set(id, versions);
    },
  };
}

export function isSandboxExecutor(value: unknown): value is SandboxExecutor {
  return Boolean(value && typeof value === 'object' && typeof (value as SandboxExecutor).start === 'function');
}

export function resolveHostCapabilities(services: PluginRuntimeServices): string[] {
  return [
    'documents',
    'documents.frontmatter',
    'documents.move',
    'documents.trash',
    'editor.active',
    'editor.insert',
    'editor.replaceSelection',
    'editor.slashCommands',
    'editor.decorations',
    'editor.codeBlockRenderers',
    'objects',
    'relations',
    'attachments.read',
    'attachments.write',
    'security.pathScopes',
    'security.personalCodePlugins',
    'ai.invoke',
    'assistant.tools',
    'assistant.contextProviders',
    'services.rpc',
    'package.v2.zip',
    'assets.binary',
    'views.homeTab',
    'views.newTab',
    'ui',
    'ui.dialogs',
    'ui.statusBar',
    'views.documentSidebar',
    'views.documentHeader',
    'views.documentFooter',
    'views.uiTree',
    'fileHandlers',
    'settingsSchema',
    'settings.sdk',
    'activationEvents',
    'lifecycle.deactivate',
    'storage',
    'network',
    ...(services.connections ? ['connections'] : []),
    ...(services.connections?.oauth ? ['oauth'] : []),
    ...(services.automations ? ['automations'] : []),
    ...new Set([
      ...Object.keys(services.native ?? {}).map((command) => `native:${command}`),
      ...(services.capabilityBridge?.isTrustedCapabilityAvailableForSandbox('git', 'query')
        ? ['native:git.status', 'native:git.diff', 'native:git.log']
        : []),
    ]),
  ];
}

export function buildPluginSyncStamp(
  structuralRule: Omit<NonNullable<InstalledObjectPlugin['rule']>, 'settings'>,
  installation: InstalledObjectPlugin,
  pathScopes: readonly string[] | undefined,
  workspace: Workspace,
  hostEnv: PluginHostEnvironment,
  safeMode: boolean,
): string {
  return canonicalPluginJson([
    structuralRule,
    installation.authorized,
    installation.scope,
    installation.personalCodePolicy,
    pathScopes,
    workspace.readOnly,
    hostEnv,
    safeMode && !installation.system,
  ]);
}

export function diffPluginSettings(
  prevSettings: Record<string, unknown>,
  nextSettings: Record<string, unknown>,
): string[] {
  const allKeys = new Set([...Object.keys(prevSettings), ...Object.keys(nextSettings)]);
  const changedKeys: string[] = [];
  for (const key of allKeys) {
    if (canonicalPluginJson(prevSettings[key] ?? null) !== canonicalPluginJson(nextSettings[key] ?? null)) {
      changedKeys.push(key);
    }
  }
  return changedKeys;
}

export function projectPluginRuntimeStates(
  sessions: ReadonlyMap<string, PluginHostSession>,
  logs: ReadonlyMap<string, NonNullable<PluginRuntimeState['logs']>>,
): PluginRuntimeState[] {
  return [...sessions.values()].map((session) => ({
    ...session.state,
    logs: [...(logs.get(session.manifest.id) ?? [])],
    // Keep preview file handlers and commands discoverable while the dispatcher
    // waits for a deferred system session. Live registrations stay authoritative.
    pendingFactoryCommands: session.system && session.state.status === 'loading',
    commands: session.system && session.state.status === 'loading'
      ? [...session.manifest.commands] : [...session.state.commands],
    views: [...session.state.views],
    assistantTools: [...(session.state.assistantTools ?? [])],
    assistantContextProviders: [...(session.state.assistantContextProviders ?? [])],
    statusBar: [...(session.state.statusBar ?? [])],
    decorations: session.state.decorations
      ? Object.fromEntries(Object.entries(session.state.decorations).map(([k, v]) => [k, [...v]]))
      : undefined,
    uiBundles: session.state.uiBundles ? { ...session.state.uiBundles } : undefined,
  }));
}

export function createInitialPluginSession(options: {
  workspace: Workspace;
  installation: InstalledObjectPlugin;
  manifest: ExecutablePluginManifest;
  rule: NonNullable<InstalledObjectPlugin['rule']>;
  stamp: string;
  pathScopes: string[] | undefined;
  settings: Record<string, unknown>;
  safeBlocked: boolean;
  principal: string;
}): PluginHostSession {
  const { workspace, installation, manifest, rule, stamp, pathScopes, settings, safeBlocked, principal } = options;
  return {
    stamp,
    system: Boolean(installation.system),
    integrity: rule.integrity ?? '',
    workspaceId: workspace.id,
    manifest,
    controller: new AbortController(),
    inFlightInvocations: 0,
    reads: new Map(),
    windowStart: Date.now(),
    calls: 0,
    readyWaiters: [],
    activeDialog: false,
    activeAiCall: false,
    registeredServices: new Set(),
    serviceCallDepth: 0,
    scope: installation.scope,
    personalCodePolicy: installation.personalCodePolicy,
    pathScopes: pathScopes?.length ? [...pathScopes] : undefined,
    settings: { ...settings },
    settingsSubscribed: false,
    storage: `tano.plugin-data.v1.${encodeURIComponent(principal)}.${encodeURIComponent(workspace.id)}.${manifest.id}`,
    state: {
      id: manifest.id,
      instanceId: crypto.randomUUID(),
      name: manifest.name,
      status: 'blocked',
      message: safeBlocked
        ? '安全模式已启用，已跳过第三方代码插件'
        : installation.scope === 'user' && installation.personalCodePolicy === 'block'
          ? '此工作区管理员策略禁止个人代码插件访问工作区数据'
          : '等待此设备授权',
      commands: [],
      views: [],
      assistantTools: [],
      assistantContextProviders: [],
      statusBar: [],
    },
  };
}
