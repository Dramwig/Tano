import {
  canonicalPluginJson,
  checkPluginCompatibility,
  parsePluginJson,
  pluginAssistantContextMaxBytes,
  pluginRecord,
  pluginStorageLimit,
  validateAgainstPluginJsonSchema,
  TANO_PLUGIN_API_VERSION,
} from '@tano/protocol';
import type {
  ExecutablePluginManifest,
  PluginAssistantContextProviderDefinition,
  PluginAssistantToolDefinition,
  PluginCommandDefinition,
  PluginEditorDecoration,
  PluginHostEnvironment,
  PluginSettingField,
  PluginStatusBarItem,
  PluginViewDefinition,
  PluginViewNode,
  PluginJson,
  PluginUiBundle,
  Workspace,
  WorkspacePersonalPluginPolicy,
} from '@tano/protocol';
import {
  KERNEL_ABI_VERSION,
  createKernel,
  type ApprovalPresenter,
  type BootGuardStore,
  type ModuleContext,
  type ModuleManifest,
  type ModuleStore,
  type ModuleVersion,
  type SandboxExecutor,
} from '@tano/kernel';
import workbenchPackage from '../../package.json';
import {
  provideTanoSdkCapabilities,
  tanoSdkCapabilityNames,
} from '../kernel-host/kernel/tano-sdk-capabilities';
import type { InstalledObjectPlugin } from './workspace-plugins';
import {
  PluginPackageCache,
  pluginApplicationStorage,
  type PluginPackageRepository,
} from './catalog/packages';
import type { PluginEvent } from './plugin-sdk';
import type { PluginCatalogProvider } from './catalog/catalog';
import { resolveSystemPlugin } from './system';
import type { PluginViewHeader } from './runtime/view-header';
import {
  convertPluginToKernelSandboxPackage,
  createUnifiedPluginBootGuard,
} from './runtime/kernel-plugin-bridge';
import type { PluginConnectionProvider, PluginAutomationProvider } from '@tano/protocol';
import {
  TANO_RUNTIME_CAPABILITY,
  TANO_WORKSPACE_WRITE_CAPABILITIES,
  tanoPluginDispatchCapability,
} from './kernel/capability-map';
import {
  createPluginContributionBinder,
  type PluginContributionBinder,
} from './kernel/contribution-bindings';
import {
  createTanoSdkRuntimeCapabilities,
  type PluginKernelSessionView,
} from './kernel/plugin-rpc-capabilities';
import {
  adaptLegacySandboxFactoryToKernelExecutor,
  createDefaultPluginKernelExecutor,
  createManagedPluginSandboxController,
  hydrateExternalizedPluginViews,
  type LegacyMockPluginSandboxFactory,
  type ManagedPluginSandboxController,
} from './kernel/plugin-sandbox-executor';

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

interface Session extends PluginKernelSessionView {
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

function createMemoryModuleStore(): ModuleStore {
  const history = new Map<string, readonly ModuleVersion[]>();
  return {
    ids: () => [...history.keys()],
    history: (id) => history.get(id) ?? [],
    save(id, versions) {
      history.set(id, versions);
    },
  };
}

function isSandboxExecutor(value: unknown): value is SandboxExecutor {
  return Boolean(value && typeof value === 'object' && typeof (value as SandboxExecutor).start === 'function');
}

export class PluginExecutionHost {
  private workspace = '';
  private currentWorkspace: Workspace | null = null;
  private sessions = new Map<string, Session>();
  private logs = new Map<string, NonNullable<PluginRuntimeState['logs']>>();
  private pendingUnloads = new Map<string, Promise<void>>();
  private readonly bootGuard: BootGuardStore;
  private readonly sandboxController: ManagedPluginSandboxController;
  private readonly contributionBinder: PluginContributionBinder;
  private readonly kernel: ReturnType<typeof createKernel>;
  private readonly kernelReady: Promise<void>;
  private providerContext?: ModuleContext;

  constructor(
    private access: PluginAccess,
    private changed: (states: PluginRuntimeState[]) => void,
    private services: PluginRuntimeServices = {},
    private storage: Pick<Storage, 'getItem' | 'setItem'> = pluginApplicationStorage(),
    executorOrLegacyFactory?: SandboxExecutor | LegacyMockPluginSandboxFactory,
  ) {
    this.bootGuard = createUnifiedPluginBootGuard(this.storage);
    const onPluginReadySync = (moduleId: string) => {
      const session = this.sessions.get(moduleId);
      if (session) this.markSessionRunning(session);
    };
    const onPluginFailureSync = (moduleId: string, message: string) => {
      const session = this.sessions.get(moduleId);
      if (session && !session.controller.signal.aborted) {
        this.failSession(session, message);
      }
    };
    const isReadOnlyPersonalModule = (moduleId: string) => {
      const session = this.sessions.get(moduleId);
      return session?.scope === 'user' && session?.personalCodePolicy === 'read-only';
    };
    this.sandboxController =
      typeof executorOrLegacyFactory === 'function'
        ? createManagedPluginSandboxController(
            adaptLegacySandboxFactoryToKernelExecutor(executorOrLegacyFactory, {
              onPluginReadySync,
              isReadOnlyPersonalModule,
            }),
            { wrapWithTanoShim: false, onPluginFailureSync, isReadOnlyPersonalModule },
          )
        : isSandboxExecutor(executorOrLegacyFactory)
          ? createManagedPluginSandboxController(executorOrLegacyFactory, {
              onPluginFailureSync,
              isReadOnlyPersonalModule,
            })
          : createDefaultPluginKernelExecutor({
              onPluginReadySync,
              onPluginFailureSync,
              isReadOnlyPersonalModule,
            });

    const kernelBootGuard: BootGuardStore = {
      read: () => this.bootGuard.read(),
      setPending: (id, pending) => {
        const session = this.sessions.get(id);
        if (session && !session.system) {
          this.bootGuard.setPending(this.bootGuardKey(id), pending);
        }
      },
    };

    this.kernel = createKernel({
      sandboxExecutor: this.sandboxController.executor,
      bootGuard: kernelBootGuard,
      moduleStore: createMemoryModuleStore(),
      sandboxObserveMs: 0,
      approve: async () => true,
      onLog: ({ moduleId, level, message }) => {
        const session = this.sessions.get(moduleId);
        if (!session || session.controller.signal.aborted) return;
        this.log(session, level === 'warn' ? 'warn' : level === 'info' ? 'info' : 'error', message);
      },
      onNotice: (notice) => {
        if (notice.kind !== 'sandbox-failure') return;
        const session = this.sessions.get(notice.id);
        if (!session || session.controller.signal.aborted) return;
        this.failSession(session, notice.message);
      },
    });

    const { runtimeMethods, runtimeEffects } = createTanoSdkRuntimeCapabilities({
      getSession: (pluginId) => this.sessions.get(pluginId),
      assertSession: (session) => this.assert(session as Session),
      publish: () => this.publish(),
      getWorkspace: () => this.currentWorkspace,
      getAccess: () => this.access,
      getServices: () => this.services,
      getStorage: () => this.storage,
      getHostEnvironment: () => this.hostEnvironment(),
      getHostCapabilities: () => this.hostCapabilities(),
      resolveHostMode: () => this.resolveHostMode(),
      ensureActivated: (pluginId) => this.ensureActivated(pluginId),
      invokeCrossPluginService: (callerSession, targetId, serviceName, payload) =>
        this.invokeCrossPluginService(callerSession as Session, targetId, serviceName, payload),
    });

    this.contributionBinder = createPluginContributionBinder({
      getState: (moduleId) => this.sessions.get(moduleId)?.state,
      publish: () => this.publish(),
    });

    const contributionBinder = this.contributionBinder;
    const setProviderContext = (ctx: ModuleContext) => {
      this.providerContext = ctx;
    };

    this.kernelReady = this.kernel.load({
      manifest: {
        id: 'tano.plugin-sdk.host',
        version: workbenchPackage.version,
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: [...tanoSdkCapabilityNames],
      },
      activate(ctx) {
        setProviderContext(ctx);
        provideTanoSdkCapabilities(ctx, {
          onBind: contributionBinder.onBind,
          runtimeMethods,
          runtimeEffects,
        });
      },
    });
    void this.kernelReady.catch(() => {});
  }

  private publish() {
    this.changed(
      [...this.sessions.values()].map((session) => ({
        ...session.state,
        logs: [...(this.logs.get(session.manifest.id) ?? [])],
        commands: [...session.state.commands],
        views: [...session.state.views],
        assistantTools: [...(session.state.assistantTools ?? [])],
        assistantContextProviders: [...(session.state.assistantContextProviders ?? [])],
        statusBar: [...(session.state.statusBar ?? [])],
        decorations: session.state.decorations
          ? Object.fromEntries(Object.entries(session.state.decorations).map(([k, v]) => [k, [...v]]))
          : undefined,
        uiBundles: session.state.uiBundles ? { ...session.state.uiBundles } : undefined,
      })),
    );
  }

  private log(session: Session, level: 'info' | 'warn' | 'error', message: unknown) {
    const entries = this.logs.get(session.manifest.id) ?? [];
    entries.push({ time: new Date().toISOString(), level, message: String(message).slice(0, 1500) });
    if (entries.length > 100) entries.splice(0, entries.length - 100);
    this.logs.set(session.manifest.id, entries);
    this.publish();
  }

  clearLogs(id: string) {
    this.logs.delete(id);
    this.publish();
  }

  storageUsage(workspaceId: string, pluginId: string) {
    const key = `tano.plugin-data.v1.${encodeURIComponent(this.services.principal ?? 'device')}.${encodeURIComponent(workspaceId)}.${pluginId}`;
    return { used: new TextEncoder().encode(this.storage.getItem(key) ?? '{}').length, limit: pluginStorageLimit };
  }

  private hostEnvironment(): PluginHostEnvironment {
    return this.services.host ?? { coreVersion: workbenchPackage.version, platform: 'web' };
  }

  private hostCapabilities(): string[] {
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
      ...(this.services.connections ? ['connections'] : []),
      ...(this.services.connections?.oauth ? ['oauth'] : []),
      ...(this.services.automations ? ['automations'] : []),
      ...Object.keys(this.services.native ?? {}).map((command) => `native:${command}`),
    ];
  }

  private settleWaiters(session: Session, error?: Error) {
    const waiters = session.readyWaiters.splice(0);
    for (const waiter of waiters) if (error) waiter.reject(error);
    else waiter.resolve();
  }

  private bootGuardKey(pluginId: string) {
    return `plugin.${pluginId}`;
  }

  private markSessionRunning(session: Session) {
    if (
      session.controller.signal.aborted ||
      this.sessions.get(session.manifest.id) !== session ||
      session.state.status === 'running'
    ) {
      return;
    }
    if (!session.system) this.bootGuard.setPending(this.bootGuardKey(session.manifest.id), false);
    clearTimeout(session.timer);
    session.state.status = 'running';
    session.state.message = '';
    this.settleWaiters(session);
    this.log(session, 'info', `已启动 ${session.manifest.version}`);
  }

  private failSession(session: Session, message: string) {
    const guardKey = this.bootGuardKey(session.manifest.id);
    if (!session.system) this.bootGuard.setPending(guardKey, false);
    if (session.controller.signal.aborted) return;
    this.stop(session, false);
    session.state.status = 'error';
    session.state.message = message.slice(0, 1000);
    this.log(session, 'error', message);
  }

  private stop(session: Session, graceful = true) {
    if (!session.system) {
      this.bootGuard.setPending(this.bootGuardKey(session.manifest.id), false);
    }
    const pluginId = session.manifest.id;
    const wasRunning = session.state.status === 'running';
    session.activeDialog = false;
    session.activeAiCall = false;
    session.registeredServices.clear();
    session.serviceCallDepth = 0;
    session.inFlightInvocations = 0;
    session.controller.abort();
    clearTimeout(session.timer);
    const live = this.sandboxController.getInstance(pluginId);
    if (live) {
      if (graceful && wasRunning && live.dispose) void live.dispose();
      else live.terminate();
    }
    this.sandboxController.setExternalizedAssets(pluginId, undefined);
    const unloading = this.kernel.unload(pluginId).catch(() => {});
    this.pendingUnloads.set(pluginId, unloading);
    void unloading.finally(() => {
      if (this.pendingUnloads.get(pluginId) === unloading) this.pendingUnloads.delete(pluginId);
    });
    this.settleWaiters(session, new Error('插件已停止'));
    session.state.commands = [];
    session.state.views = [];
    session.state.assistantTools = [];
    session.state.assistantContextProviders = [];
    session.state.statusBar = [];
    session.state.decorations = undefined;
    session.state.uiBundles = undefined;
    session.reads.clear();
  }

  dispose() {
    for (const session of this.sessions.values()) this.stop(session);
    this.sessions.clear();
    this.logs.clear();
    this.workspace = '';
    this.currentWorkspace = null;
    this.publish();
  }

  invalidate(id: string) {
    const session = this.sessions.get(id);
    if (session) this.stop(session);
    this.sessions.delete(id);
    this.publish();
  }

  private activateSession(
    session: Session,
    workspaceId: string,
    installation: InstalledObjectPlugin,
    rule: NonNullable<InstalledObjectPlugin['rule']>,
  ) {
    if (session.controller.signal.aborted || session.state.status === 'loading' || session.state.status === 'running') {
      return;
    }
    const pluginId = session.manifest.id;
    const guardKey = this.bootGuardKey(pluginId);
    if (!installation.system && this.bootGuard.read().includes(guardKey)) {
      this.bootGuard.setPending(guardKey, false);
      session.state.status = 'blocked';
      session.state.message = '上次启动意外中断，已由启动保护跳过本次加载';
      this.log(session, 'warn', session.state.message);
      return;
    }
    session.state.status = 'loading';
    session.state.message = '正在校验并加载';
    // Clear pre-populated idle commands so the running plugin explicitly registers its live handlers.
    session.state.commands = [];
    session.state.assistantTools = [];
    session.state.assistantContextProviders = [];
    this.publish();

    const fail = (message: string) => this.failSession(session, message);
    session.timer = setTimeout(() => fail('插件启动超时，已停止运行'), 15000);

    void (async () => {
      try {
        await this.kernelReady;
        await this.pendingUnloads.get(pluginId);
        if (session.controller.signal.aborted) return;

        const pkg = await (installation.system
          ? resolveSystemPlugin(rule)
          : new PluginPackageCache(this.storage).resolve(
              workspaceId,
              rule,
              session.controller.signal,
              installation.scope === 'user' ? undefined : this.services.repository,
            ));
        if (session.controller.signal.aborted) return;

        // Enforce `personalCodePolicy: 'read-only'` at kernel capability binding time:
        // personal-scope modules in read-only workspaces never receive workspace write capabilities.
        const deniedCapabilities =
          installation.scope === 'user' && installation.personalCodePolicy === 'read-only'
            ? TANO_WORKSPACE_WRITE_CAPABILITIES
            : undefined;
        const converted = await convertPluginToKernelSandboxPackage(pkg, {
          origin: installation.scope === 'workspace' ? 'workspace' : 'user',
          pathScopes: session.pathScopes,
          deniedCapabilities,
        });
        if (session.controller.signal.aborted) return;

        session.kernelManifest = converted.pkg.manifest;
        const hydratedViews = hydrateExternalizedPluginViews(converted.pkg, converted.externalizedAssets) ?? pkg.ui;
        session.ui = hydratedViews;
        session.state.uiBundles = hydratedViews ? { ...hydratedViews } : undefined;
        this.sandboxController.setExternalizedAssets(pluginId, converted.externalizedAssets);

        if (!installation.system) this.bootGuard.setPending(guardKey, true);

        const staged = await this.kernel.stage(converted.pkg);
        if (session.controller.signal.aborted) return;
        if (!staged.ok) {
          throw new Error(staged.error);
        }

        const installed = await this.kernel.install(staged.draftId, session.controller.signal);
        if (session.controller.signal.aborted) return;
        if (!installed.ok) {
          throw new Error(installed.error);
        }

        // Keep boot guard pending across Phase-2 plugin activate() execution until ready.
        if (!installation.system) this.bootGuard.setPending(guardKey, true);

        const instance = this.sandboxController.getInstance(pluginId);
        if (!instance) throw new Error('内核沙箱实例未就绪');
        await instance.call(tanoPluginDispatchCapability(pluginId), 'activate', [], 15000);
        this.markSessionRunning(session);
      } catch (error) {
        if (session.controller.signal.aborted) return;
        fail(error instanceof Error ? error.message : String(error));
      }
    })();
  }

  ensureActivated(pluginId: string): Promise<void> {
    const session = this.sessions.get(pluginId);
    if (!session) return Promise.reject(new Error('插件尚未运行'));
    if (session.state.status === 'running') return Promise.resolve();
    if (session.state.status === 'idle' && session.start) {
      const start = session.start;
      session.start = undefined;
      return new Promise<void>((resolve, reject) => {
        session.readyWaiters.push({ resolve, reject });
        start();
      });
    }
    if (session.state.status === 'loading') {
      return new Promise<void>((resolve, reject) => {
        session.readyWaiters.push({ resolve, reject });
      });
    }
    return Promise.reject(new Error(session.state.message || '插件尚未运行'));
  }

  private resolveHostMode(): 'demo' | 'web' | 'local' {
    if (this.services.hostMode) return this.services.hostMode;
    const platform = this.hostEnvironment().platform;
    return platform === 'web' || platform === 'desktop-online' ? 'web' : 'local';
  }

  private createSession(
    workspace: Workspace,
    installation: InstalledObjectPlugin,
    manifest: ExecutablePluginManifest,
    rule: NonNullable<InstalledObjectPlugin['rule']>,
    stamp: string,
    pathScopes: string[] | undefined,
    settings: Record<string, unknown>,
    safeBlocked: boolean,
  ): Session {
    const session: Session = {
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
      storage: `tano.plugin-data.v1.${encodeURIComponent(this.services.principal ?? 'device')}.${encodeURIComponent(workspace.id)}.${manifest.id}`,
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
    session.restart = () => {
      if (this.sessions.get(manifest.id) !== session) return;
      const latestSettings = { ...session.settings };
      const updatedRule = { ...rule, settings: latestSettings };
      this.stop(session);
      const nextSession = this.createSession(
        workspace,
        installation,
        manifest,
        updatedRule,
        stamp,
        pathScopes,
        latestSettings,
        false,
      );
      this.sessions.set(manifest.id, nextSession);
      this.activateSession(nextSession, workspace.id, installation, updatedRule);
    };
    return session;
  }

  notifySettingsChanged(
    pluginId: string,
    keys: string[],
    nextSettings?: Record<string, unknown>,
    options?: { source?: 'external' | 'plugin' },
  ) {
    const session = this.sessions.get(pluginId);
    if (!session) return;
    if (nextSettings) {
      session.settings = { ...nextSettings };
    }
    if (!keys.length) return;
    // Never wake idle (lazy-activated) plugins on setting changes; they read latest values on activation.
    if (session.state.status !== 'running' || session.controller.signal.aborted) return;
    if (session.settingsSubscribed) {
      this.providerContext?.emitCapabilityEvent(TANO_RUNTIME_CAPABILITY, 'settings.changed', {
        pluginId,
        keys: [...new Set(keys)],
      });
      return;
    }
    // Legacy plugins that never subscribed to tano.settings.onDidChange restart on external edits
    // so context().settings reflects the new values; never restart mid-RPC when the plugin itself writes.
    if (options?.source === 'plugin') return;
    session.restart?.();
  }

  sync(workspace: Workspace, plugins: InstalledObjectPlugin[], safeMode = false) {
    const scope = `${workspace.id}:${workspace.path}`;
    if (this.workspace !== scope) {
      this.dispose();
      this.workspace = scope;
    }
    this.currentWorkspace = workspace;
    const active = new Set<string>();
    const hostEnv = this.hostEnvironment();
    for (const installation of plugins) {
      const { manifest, rule } = installation;
      if (manifest.manifestVersion !== 2 || !installation.enabled || !rule) continue;
      active.add(manifest.id);
      const pathScopes = installation.pathScopes ?? rule.pathScopes;
      const { settings: ruleSettings, ...structuralRule } = rule;
      const stamp = canonicalPluginJson([
        structuralRule,
        installation.authorized,
        installation.scope,
        installation.personalCodePolicy,
        pathScopes,
        workspace.readOnly,
        hostEnv,
        safeMode && !installation.system,
      ]);
      const existing = this.sessions.get(manifest.id);
      if (existing?.stamp === stamp) {
        const nextSettings = ruleSettings ? { ...ruleSettings } : {};
        const prevSettings = existing.settings;
        const allKeys = new Set([...Object.keys(prevSettings), ...Object.keys(nextSettings)]);
        const changedKeys: string[] = [];
        for (const key of allKeys) {
          if (canonicalPluginJson(prevSettings[key] ?? null) !== canonicalPluginJson(nextSettings[key] ?? null)) {
            changedKeys.push(key);
          }
        }
        if (!changedKeys.length) continue;
        // Idle (lazy) plugins keep updated settings without waking; subscribed plugins receive live push;
        // legacy plugins that never subscribed to onDidChange restart so context().settings reflects changes.
        if (existing.state.status === 'idle') {
          existing.settings = nextSettings;
          continue;
        }
        if (existing.settingsSubscribed) {
          existing.settings = nextSettings;
          this.notifySettingsChanged(manifest.id, changedKeys);
          continue;
        }
      }
      const prior = existing;
      if (prior) this.stop(prior);
      const safeBlocked = safeMode && !installation.system;
      const session = this.createSession(
        workspace,
        installation,
        manifest,
        rule,
        stamp,
        pathScopes,
        ruleSettings ? { ...ruleSettings } : {},
        safeBlocked,
      );
      this.sessions.set(manifest.id, session);
      if (safeBlocked) continue;
      if (installation.scope === 'user' && installation.personalCodePolicy === 'block') continue;
      if (!installation.authorized) continue;
      const compatibility = checkPluginCompatibility(manifest, hostEnv);
      if (!compatibility.compatible) {
        session.state.message = compatibility.reason ?? '当前运行环境不兼容此插件';
        continue;
      }
      if (
        manifest.nativeCommands.some(
          (command) => !this.services.native || !Object.hasOwn(this.services.native, command),
        )
      ) {
        session.state.message = '当前运行环境不提供此插件要求的本机能力';
        continue;
      }
      const lazy = !!manifest.activationEvents?.length && !manifest.activationEvents.includes('onStartup');
      if (lazy) {
        session.state.status = 'idle';
        session.state.message = '按需激活（等待触发）';
        session.state.commands = [...manifest.commands];
        session.state.assistantTools = [...(manifest.assistantTools ?? [])];
        session.state.assistantContextProviders = [...(manifest.assistantContextProviders ?? [])];
        session.start = () => this.activateSession(session, workspace.id, installation, rule);
        continue;
      }
      this.activateSession(session, workspace.id, installation, rule);
    }
    for (const [id, session] of this.sessions) {
      if (!active.has(id)) {
        this.stop(session);
        this.sessions.delete(id);
      }
    }
    this.publish();
  }

  private assert(session: Session) {
    if (session.controller.signal.aborted || this.sessions.get(session.manifest.id) !== session) {
      throw new Error('插件运行实例已失效');
    }
  }

  private async callPluginDispatch(
    session: Session,
    kind: string,
    name: string,
    payload: unknown,
    timeoutMs: number,
    options?: { stopOnTimeout?: boolean; timeoutMessage?: string; extendForDialog?: boolean },
  ): Promise<unknown> {
    if (session.inFlightInvocations >= 32) throw new Error('插件操作过多，请稍后重试');
    this.assert(session);
    const instance = this.sandboxController.getInstance(session.manifest.id);
    if (!instance) throw new Error('插件尚未运行');

    session.inFlightInvocations++;
    const dispatchCap = tanoPluginDispatchCapability(session.manifest.id);
    const hardDeadline = Date.now() + (options?.extendForDialog ? 300_000 : timeoutMs);
    const rpcTimeout = options?.extendForDialog ? 300_000 : timeoutMs;

    try {
      return await new Promise<unknown>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(new Error('插件已停止'));
        };
        const arm = (): ReturnType<typeof setTimeout> =>
          setTimeout(() => {
            if (settled) return;
            if (
              options?.extendForDialog &&
              session.activeDialog &&
              Date.now() < hardDeadline &&
              !session.controller.signal.aborted
            ) {
              timer = arm();
              return;
            }
            settled = true;
            session.controller.signal.removeEventListener('abort', onAbort);
            const message = options?.timeoutMessage ?? '插件操作超时，已停止运行';
            if (options?.stopOnTimeout) {
              this.stop(session, false);
              session.state.status = 'error';
              session.state.message = message;
              this.log(session, 'error', message);
            }
            reject(new Error(message));
          }, timeoutMs);

        let timer = arm();
        session.controller.signal.addEventListener('abort', onAbort, { once: true });

        void instance.call(dispatchCap, 'invoke', [kind, name, payload], rpcTimeout).then(
          (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            session.controller.signal.removeEventListener('abort', onAbort);
            resolve(value);
          },
          (error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            session.controller.signal.removeEventListener('abort', onAbort);
            reject(error instanceof Error ? error : new Error(String(error)));
          },
        );
      });
    } finally {
      session.inFlightInvocations = Math.max(0, session.inFlightInvocations - 1);
    }
  }

  private async invokeCrossPluginService(
    callerSession: Session,
    targetId: string,
    serviceName: string,
    payload: PluginJson,
  ): Promise<unknown> {
    let target = this.sessions.get(targetId);
    if (!target) throw new Error(`服务提供方插件 ${targetId} 未启用或未授权`);
    if (target.state.status === 'idle' || target.state.status === 'loading') {
      await this.ensureActivated(targetId);
      this.assert(callerSession);
      target = this.sessions.get(targetId);
      if (!target || target.state.status !== 'running') {
        throw new Error(`服务提供方插件 ${targetId} 激活失败`);
      }
    }
    if (target.inFlightInvocations >= 32) throw new Error('目标插件服务请求过多，请稍后重试');
    target.serviceCallDepth = Math.max(target.serviceCallDepth, callerSession.serviceCallDepth + 1);
    try {
      return await this.callPluginDispatch(
        target,
        'service',
        serviceName,
        { args: payload, callerPluginId: callerSession.manifest.id },
        15000,
        { timeoutMessage: `跨插件服务 ${targetId}.${serviceName} 调用超时` },
      );
    } finally {
      target.serviceCallDepth = Math.max(0, target.serviceCallDepth - 1);
    }
  }

  async invoke(
    pluginId: string,
    kind: 'command' | 'action' | 'message' | 'diagnostic',
    name: string,
    payload?: unknown,
    instanceId?: string,
  ) {
    let session = this.sessions.get(pluginId);
    if (!session) throw new Error('插件尚未运行');
    if (instanceId && session.state.instanceId !== instanceId) {
      throw new Error('插件运行版本已变化，请重新打开界面');
    }
    if ((session.state.status === 'idle' || session.state.status === 'loading') && kind !== 'diagnostic') {
      await this.ensureActivated(pluginId);
      session = this.sessions.get(pluginId);
      if (!session || (instanceId && session.state.instanceId !== instanceId)) {
        throw new Error('插件运行版本已变化，请重新打开界面');
      }
    }
    if (session.state.status !== 'running') throw new Error('插件尚未运行');
    const hasUiTarget =
      session.state.views.some((view) => view.id === name && view.custom) ||
      (!!session.ui &&
        Object.hasOwn(session.ui, name) &&
        !!session.manifest.codeBlockRenderers?.some((r) => r.view === name));
    if (kind === 'diagnostic') {
      if (!hasUiTarget || !pluginRecord(payload) || typeof payload.message !== 'string') {
        throw new Error('插件界面日志无效');
      }
      if (Date.now() - session.windowStart > 1000) {
        session.windowStart = Date.now();
        session.calls = 0;
      }
      if (++session.calls > 200) throw new Error('插件日志超过速率限制');
      this.log(
        session,
        payload.level === 'warn' ? 'warn' : payload.level === 'error' ? 'error' : 'info',
        `[界面 ${name}] ${payload.message.slice(0, 1400)}`,
      );
      return;
    }
    if (kind === 'message') {
      if (!hasUiTarget) throw new Error('插件界面已关闭');
      payload = parsePluginJson(payload, 16 * 1024);
    }
    await this.callPluginDispatch(session, kind, name, payload, 30000, {
      stopOnTimeout: true,
      timeoutMessage: '插件操作超时，已停止运行',
      extendForDialog: true,
    });
  }

  async invokeAssistantTool(
    pluginId: string,
    toolName: string,
    args: Record<string, unknown>,
    context: { workspaceId: string; activeFileId?: string },
  ): Promise<PluginJson> {
    let session = this.sessions.get(pluginId);
    if (!session) throw new Error('插件尚未运行');
    const definition = session.manifest.assistantTools?.find((item) => item.name === toolName);
    if (!definition) throw new Error('助手工具没有在插件清单中声明');
    if (session.scope === 'user' && session.personalCodePolicy === 'block')
      throw new Error('此工作区管理员策略禁止个人代码插件运行');
    if (session.scope === 'user' && session.personalCodePolicy === 'read-only' && definition.effect === 'write')
      throw new Error('此工作区管理员策略仅允许个人代码插件只读访问');
    validateAgainstPluginJsonSchema(args, definition.parameters);
    if (session.state.status === 'idle' || session.state.status === 'loading') {
      await this.ensureActivated(pluginId);
      session = this.sessions.get(pluginId);
      if (!session) throw new Error('插件运行实例已失效');
    }
    if (session.state.status !== 'running') throw new Error(session.state.message || '插件尚未运行');
    const raw = await this.callPluginDispatch(session, 'assistant-tool', toolName, { args, context }, 30000, {
      timeoutMessage: '插件助手工具执行超时',
    });
    return parsePluginJson(raw ?? null, 32 * 1024);
  }

  async queryAssistantContext(
    pluginId: string,
    providerId: string,
    query: string,
    context: { workspaceId: string; activeFileId?: string },
  ): Promise<{ title: string; content: string; metadata?: PluginJson }> {
    let session = this.sessions.get(pluginId);
    if (!session) throw new Error('插件尚未运行');
    const definition = session.manifest.assistantContextProviders?.find((item) => item.id === providerId);
    if (!definition) throw new Error('助手上下文提供者没有在插件清单中声明');
    if (session.scope === 'user' && session.personalCodePolicy === 'block')
      throw new Error('此工作区管理员策略禁止个人代码插件运行');
    if (session.state.status === 'idle' || session.state.status === 'loading') {
      await this.ensureActivated(pluginId);
      session = this.sessions.get(pluginId);
      if (!session) throw new Error('插件运行实例已失效');
    }
    if (session.state.status !== 'running') throw new Error(session.state.message || '插件尚未运行');
    const raw = await this.callPluginDispatch(
      session,
      'assistant-context',
      providerId,
      { query: query.slice(0, 500), context },
      10000,
      { timeoutMessage: '插件上下文读取超时' },
    );
    const maxBytes = Math.min(definition.maxBytes ?? pluginAssistantContextMaxBytes, pluginAssistantContextMaxBytes);
    let title = definition.label;
    let content = '';
    let metadata: PluginJson | undefined;
    if (typeof raw === 'string') {
      content = raw;
    } else if (pluginRecord(raw) && typeof raw.content === 'string') {
      if (typeof raw.title === 'string' && raw.title.trim()) title = raw.title.trim().slice(0, 80);
      content = raw.content;
      if (raw.metadata !== undefined) metadata = parsePluginJson(raw.metadata, 4096);
    } else {
      throw new Error('插件上下文返回值无效');
    }
    const encoded = new TextEncoder().encode(content);
    if (encoded.length > maxBytes) {
      content =
        new TextDecoder('utf-8', { fatal: false }).decode(encoded.subarray(0, maxBytes)) +
        '\n...[已按上下文上限截断]';
    }
    return { title, content, ...(metadata !== undefined ? { metadata } : {}) };
  }

  async queryPluginUiTree(pluginId: string, viewId: string): Promise<unknown[]> {
    const session = this.sessions.get(pluginId);
    if (!session || session.state.status !== 'running') return [];
    if (session.scope === 'user' && session.personalCodePolicy === 'block') return [];
    const view = session.state.views.find((item) => item.id === viewId);
    if (!view?.hasUiTreeProvider) return [];
    const raw = await this.callPluginDispatch(session, 'ui-tree-provide', viewId, {}, 2000, {
      timeoutMessage: '插件 UI 树读取超时',
    });
    const parsed = parsePluginJson(raw ?? [], 32 * 1024);
    return Array.isArray(parsed) ? parsed : [];
  }

  async executePluginUiTreeAction(
    pluginId: string,
    viewId: string,
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<{ message?: string }> {
    const session = this.sessions.get(pluginId);
    if (!session || session.state.status !== 'running') throw new Error('插件尚未运行');
    if (session.scope === 'user' && session.personalCodePolicy === 'block')
      throw new Error('此工作区管理员策略禁止个人代码插件运行');
    if (session.scope === 'user' && session.personalCodePolicy === 'read-only')
      throw new Error('此工作区管理员策略仅允许个人代码插件只读访问');
    const view = session.state.views.find((item) => item.id === viewId);
    if (!view?.hasUiTreeProvider) throw new Error('插件视图未注册自定义 UI 树提供者');
    const safeArgs = parsePluginJson(args ?? {}, 16 * 1024);
    const raw = await this.callPluginDispatch(
      session,
      'ui-tree-act',
      viewId,
      { nodeId, action, args: safeArgs },
      10000,
      { timeoutMessage: '插件 UI 树动作执行超时' },
    );
    if (pluginRecord(raw) && typeof raw.message === 'string') {
      return { message: raw.message.slice(0, 300) };
    }
    return {};
  }

  /** Returns active declarative capability bindings tracked by `@tano/kernel` for `pluginId`. */
  activeDeclarativeBindings(pluginId: string) {
    return this.contributionBinder.listBindings(pluginId);
  }

  notify(event: PluginEvent) {
    const capability =
      event.type === 'documents.changed'
        ? 'tano.documents.read'
        : event.type === 'objects.changed'
          ? 'tano.objects.read'
          : event.type === 'relations.changed'
            ? 'tano.relations.read'
            : undefined;
    if (!capability || !this.providerContext) return;
    this.providerContext.emitCapabilityEvent(capability, 'changed', event);
  }
}
