// SPDX-License-Identifier: Apache-2.0
import {
  checkPluginCompatibility,
  pluginStorageLimit,
  type ExecutablePluginManifest,
  type PluginHostEnvironment,
  type PluginJson,
  type Workspace,
} from '@tano.page/protocol';
import {
  KERNEL_ABI_VERSION,
  createKernel,
  type BootGuardStore,
  type ModuleContext,
  type SandboxExecutor,
} from '@tano.page/kernel';
import workbenchPackage from '../../package.json';
import {
  resolveWorkbenchCapabilityBridge,
  type CapabilityBridge,
} from '../kernel-host/factory/capability-bridge';
import {
  provideTanoSdkCapabilities,
  tanoSdkCapabilityNames,
} from '../kernel-host/kernel/tano-sdk-capabilities';
import type { InstalledObjectPlugin } from './workspace-plugins';
import { PluginPackageCache, pluginApplicationStorage } from './catalog/packages';
import type { PluginEvent } from './plugin-sdk';
import { afterEditorPaint } from '../kernel-host/factory/activation-policy';
import { findDistroSandboxModule } from '../kernel-host/factory/distro-manifest-schema';
import { resolveSystemPlugin } from './system';
import {
  convertPluginToKernelSandboxPackage,
  createUnifiedPluginBootGuard,
} from './runtime/kernel-plugin-bridge';
import {
  TANO_READ_ONLY_DENIED_CAPABILITIES,
  TANO_RUNTIME_CAPABILITY,
  TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY,
  tanoPluginDispatchCapability,
} from './kernel/capability-map';
import {
  createPluginContributionBinder,
  type PluginContributionBinder,
} from './kernel/contribution-bindings';
import { createTanoSdkRuntimeCapabilities } from './kernel/plugin-rpc-capabilities';
import {
  adaptLegacySandboxFactoryToKernelExecutor,
  createDefaultPluginKernelExecutor,
  createManagedPluginSandboxController,
  hydrateExternalizedPluginViews,
  type LegacyMockPluginSandboxFactory,
  type ManagedPluginSandboxController,
} from './kernel/plugin-sandbox-executor';
import {
  buildPluginSyncStamp,
  createInitialPluginSession,
  createMemoryModuleStore,
  diffPluginSettings,
  isSandboxExecutor,
  projectPluginRuntimeStates,
  resolveHostCapabilities,
  type PluginAccess,
  type PluginHostSession,
  type PluginNativeContext,
  type PluginRuntimeServices,
  type PluginRuntimeState,
  type PluginSettingsRuntimeBridge,
} from './kernel/session-projection';
import {
  executePluginUiTreeActionDispatch,
  invokePluginAssistantTool,
  invokePluginCommandOrMessage,
  invokePluginCrossService,
  invokePluginServiceFromTrusted,
  queryPluginAssistantContext,
  queryPluginUiTreeNodes,
  type PluginDispatchRuntime,
} from './kernel/plugin-dispatcher';

export type {
  PluginAccess,
  PluginNativeContext,
  PluginRuntimeServices,
  PluginRuntimeState,
  PluginSettingsRuntimeBridge,
};

/**
 * Thin Plugin V2 lifecycle and UI-state adapter over `@tano.page/kernel`.
 * Execution, capability authorization, push events, and declarative contributions
 * all flow through `@tano.page/kernel` + `tano-sdk-capabilities`.
 */
export class PluginExecutionHost {
  private workspace = '';
  private currentWorkspace: Workspace | null = null;
  private sessions = new Map<string, PluginHostSession>();
  private logs = new Map<string, NonNullable<PluginRuntimeState['logs']>>();
  private pendingUnloads = new Map<string, Promise<void>>();
  private readonly bootGuard: BootGuardStore;
  private readonly sandboxController: ManagedPluginSandboxController;
  private readonly contributionBinder: PluginContributionBinder;
  private readonly kernel: ReturnType<typeof createKernel>;
  private readonly kernelReady: Promise<void>;
  private readonly dispatchRuntime: PluginDispatchRuntime;
  private providerContext?: ModuleContext;
  private detachCapabilityBridge?: () => void;
  private detachTrustedCapabilities?: () => void;
  private attachedBridge?: CapabilityBridge;
  private readonly providerListeners = new Set<() => void>();
  private lastProviderSignature = '';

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

    this.dispatchRuntime = {
      getSession: (pluginId) => this.sessions.get(pluginId),
      assertSession: (session) => this.assert(session),
      getInstance: (pluginId) => this.sandboxController.getInstance(pluginId),
      ensureActivated: (pluginId) => this.ensureActivated(pluginId),
      stopSession: (session, graceful) => this.stop(session, graceful),
      log: (session, level, message) => this.log(session, level, message),
      hasKernelCapability: (pluginId, capability) => this.hasKernelCapability(pluginId, capability),
    };

    const { runtimeMethods, runtimeEffects } = createTanoSdkRuntimeCapabilities({
      getSession: (pluginId) => this.sessions.get(pluginId),
      assertSession: (session) => this.assert(session as PluginHostSession),
      publish: () => this.publish(),
      getWorkspace: () => this.currentWorkspace,
      getAccess: () => this.access,
      getServices: () => this.services,
      getStorage: () => this.storage,
      getHostEnvironment: () => this.hostEnvironment(),
      getHostCapabilities: () => resolveHostCapabilities(this.services),
      resolveHostMode: () => this.resolveHostMode(),
      ensureActivated: (pluginId) => this.ensureActivated(pluginId),
      invokeCrossPluginService: (callerSession, targetId, serviceName, payload) =>
        invokePluginCrossService(
          this.dispatchRuntime,
          callerSession as PluginHostSession,
          targetId,
          serviceName,
          payload,
        ),
      getCapabilityBridge: () => this.resolveCapabilityBridge(),
    });

    this.ensureCapabilityBridgeAttached();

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
        provides: [...tanoSdkCapabilityNames, TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY],
      },
      activate(ctx) {
        setProviderContext(ctx);
        provideTanoSdkCapabilities(ctx, {
          onBind: contributionBinder.onBind,
          runtimeMethods,
          runtimeEffects,
        });
        ctx.provide(TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY, {});
      },
    });
    void this.kernelReady.catch(() => {});
  }

  private resolveCapabilityBridge(): CapabilityBridge | undefined {
    return (
      this.services.capabilityBridge ??
      this.services.getCapabilityBridge?.() ??
      resolveWorkbenchCapabilityBridge()
    );
  }

  private ensureCapabilityBridgeAttached() {
    const bridge = this.resolveCapabilityBridge();
    if (!bridge) return;
    if (this.detachCapabilityBridge && this.attachedBridge === bridge) return;
    this.detachCapabilityBridge?.();
    this.detachTrustedCapabilities?.();
    this.attachedBridge = bridge;
    this.detachCapabilityBridge = bridge.attachSandboxDispatcher({
      isAvailable: (targetModuleId, serviceName) => {
        const target = this.sessions.get(targetModuleId);
        if (!target || (target.state.status !== 'running' && target.state.status !== 'idle')) {
          return false;
        }
        return Boolean(target.manifest.services?.some((item) => item.name === serviceName));
      },
      listProviders: (serviceName) => {
        const providers: string[] = [];
        for (const [id, session] of this.sessions.entries()) {
          if (session.state.status !== 'running' && session.state.status !== 'idle') continue;
          if (session.manifest.services?.some((item) => item.name === serviceName)) {
            providers.push(id);
          }
        }
        return providers;
      },
      onProvidersChanged: (listener) => {
        this.providerListeners.add(listener);
        return () => {
          this.providerListeners.delete(listener);
        };
      },
      invoke: (callerModuleId, targetModuleId, serviceName, payload, timeoutMs, signal) =>
        invokePluginServiceFromTrusted(
          this.dispatchRuntime,
          callerModuleId,
          targetModuleId,
          serviceName,
          payload,
          timeoutMs,
          signal,
        ),
    });
    this.detachTrustedCapabilities = bridge.onTrustedCapabilitiesChanged(() => {
      this.notify({ type: 'workspace.changed' });
    });
  }

  private hasKernelCapability(pluginId: string, capability: string): boolean {
    const activeModule = this.kernel
      .inspect()
      .modules.find((mod) => mod.manifest.id === pluginId && mod.state === 'active');
    return Boolean(activeModule?.manifest.requires?.some((req) => req.name === capability));
  }

  private computeProviderSignature(): string {
    const parts: string[] = [];
    for (const [id, session] of this.sessions.entries()) {
      if (!session.manifest.services?.length) continue;
      if (session.state.status !== 'running' && session.state.status !== 'idle') continue;
      const names = session.manifest.services.map((item) => item.name).sort().join(',');
      parts.push(`${id}@${session.integrity}:${names}`);
    }
    return parts.sort().join('|');
  }

  private publish() {
    this.changed(projectPluginRuntimeStates(this.sessions, this.logs));
    const sig = this.computeProviderSignature();
    if (sig !== this.lastProviderSignature) {
      this.lastProviderSignature = sig;
      for (const listener of [...this.providerListeners]) {
        try {
          listener();
        } catch {
          // Ignore individual listener errors.
        }
      }
    }
  }

  private log(session: PluginHostSession, level: 'info' | 'warn' | 'error', message: unknown) {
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

  private resolveHostMode(): 'demo' | 'web' | 'local' {
    if (this.services.hostMode) return this.services.hostMode;
    const platform = this.hostEnvironment().platform;
    return platform === 'web' || platform === 'desktop-online' ? 'web' : 'local';
  }

  private bootGuardKey(pluginId: string) {
    return `plugin.${pluginId}`;
  }

  private settleWaiters(session: PluginHostSession, error?: Error) {
    const waiters = session.readyWaiters.splice(0);
    for (const waiter of waiters) if (error) waiter.reject(error);
    else waiter.resolve();
  }

  private markSessionRunning(session: PluginHostSession) {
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

  private failSession(session: PluginHostSession, message: string) {
    const guardKey = this.bootGuardKey(session.manifest.id);
    if (!session.system) this.bootGuard.setPending(guardKey, false);
    if (session.controller.signal.aborted) return;
    this.stop(session, false);
    session.state.status = 'error';
    session.state.message = message.slice(0, 1000);
    this.log(session, 'error', message);
  }

  private stop(session: PluginHostSession, graceful = true) {
    if (!session.system) this.bootGuard.setPending(this.bootGuardKey(session.manifest.id), false);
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

  private clearWorkspaceState() {
    for (const session of this.sessions.values()) this.stop(session);
    this.sessions.clear();
    this.logs.clear();
    this.workspace = '';
    this.currentWorkspace = null;
    this.publish();
  }

  dispose() {
    this.detachCapabilityBridge?.();
    this.detachCapabilityBridge = undefined;
    this.detachTrustedCapabilities?.();
    this.detachTrustedCapabilities = undefined;
    this.attachedBridge = undefined;
    this.clearWorkspaceState();
  }

  invalidate(id: string) {
    const session = this.sessions.get(id);
    if (session) this.stop(session);
    this.sessions.delete(id);
    this.publish();
  }

  private activateSession(
    session: PluginHostSession,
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
      this.settleWaiters(session, new Error(session.state.message));
      this.log(session, 'warn', session.state.message);
      return;
    }
    session.state.status = 'loading';
    session.state.message = '正在校验并加载';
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

        const pkg = await (installation.system || installation.factory
          ? resolveSystemPlugin(rule)
          : new PluginPackageCache(this.storage).resolve(
              workspaceId,
              rule,
              session.controller.signal,
              installation.scope === 'user' ? undefined : this.services.repository,
            ));
        if (session.controller.signal.aborted) return;

        // Enforce `personalCodePolicy: 'read-only'` at kernel capability binding time.
        const deniedCapabilities =
          installation.scope === 'user' && installation.personalCodePolicy === 'read-only'
            ? TANO_READ_ONLY_DENIED_CAPABILITIES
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
        if (!staged.ok) throw new Error(staged.error);

        const installed = await this.kernel.install(staged.draftId, session.controller.signal);
        if (session.controller.signal.aborted) return;
        if (!installed.ok) throw new Error(installed.error);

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

  private createSession(
    workspace: Workspace,
    installation: InstalledObjectPlugin,
    manifest: ExecutablePluginManifest,
    rule: NonNullable<InstalledObjectPlugin['rule']>,
    stamp: string,
    pathScopes: string[] | undefined,
    settings: Record<string, unknown>,
    safeBlocked: boolean,
  ): PluginHostSession {
    const session = createInitialPluginSession({
      workspace,
      installation,
      manifest,
      rule,
      stamp,
      pathScopes,
      settings,
      safeBlocked,
      principal: this.services.principal ?? 'device',
    });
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
    if (nextSettings) session.settings = { ...nextSettings };
    if (!keys.length) return;
    if (session.state.status !== 'running' || session.controller.signal.aborted) return;
    if (session.settingsSubscribed) {
      this.providerContext?.emitCapabilityEvent(TANO_RUNTIME_CAPABILITY, 'settings.changed', {
        pluginId,
        keys: [...new Set(keys)],
      });
      return;
    }
    if (options?.source === 'plugin') return;
    session.restart?.();
  }

  sync(workspace: Workspace, plugins: InstalledObjectPlugin[], safeMode = false) {
    this.ensureCapabilityBridgeAttached();
    const scope = `${workspace.id}:${workspace.path}`;
    if (this.workspace !== scope) {
      this.clearWorkspaceState();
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
      const stamp = buildPluginSyncStamp(structuralRule, installation, pathScopes, workspace, hostEnv, safeMode);
      const existing = this.sessions.get(manifest.id);
      if (existing?.stamp === stamp) {
        const nextSettings = ruleSettings ? { ...ruleSettings } : {};
        const changedKeys = diffPluginSettings(existing.settings, nextSettings);
        if (!changedKeys.length) continue;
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
      if (existing) this.stop(existing);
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
      const hasNativeCommand = (command: string) =>
        Boolean(
          (this.services.native && Object.hasOwn(this.services.native, command)) ||
            ((command === 'git.status' || command === 'git.diff' || command === 'git.log') &&
              this.resolveCapabilityBridge()?.isTrustedCapabilityAvailableForSandbox('git', 'query')),
        );
      if (manifest.nativeCommands.some((command) => !hasNativeCommand(command))) {
        session.state.message = '当前运行环境不提供此插件要求的本机能力';
        continue;
      }
      const lazy = !!manifest.activationEvents?.length && !manifest.activationEvents.includes('onStartup');
      const phase = installation.factory && findDistroSandboxModule(manifest.id)?.activation;
      if (lazy || phase === 'on-demand' || phase === 'after-first-paint') {
        session.state.status = 'idle';
        session.state.message = '按需激活（等待触发）';
        session.state.commands = [...manifest.commands];
        session.state.assistantTools = [...(manifest.assistantTools ?? [])];
        session.state.assistantContextProviders = [...(manifest.assistantContextProviders ?? [])];
        session.start = () => this.activateSession(session, workspace.id, installation, rule);
        if (phase === 'after-first-paint') {
          afterEditorPaint(session.controller.signal, () => {
            // The dispatcher can claim the same session first. Failure is published by failSession.
            void this.ensureActivated(manifest.id).catch(() => {});
          });
        }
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

  private assert(session: PluginHostSession) {
    if (session.controller.signal.aborted || this.sessions.get(session.manifest.id) !== session) {
      throw new Error('插件运行实例已失效');
    }
  }

  invoke(
    pluginId: string,
    kind: 'command' | 'action' | 'message' | 'diagnostic',
    name: string,
    payload?: unknown,
    instanceId?: string,
  ) {
    return invokePluginCommandOrMessage(this.dispatchRuntime, pluginId, kind, name, payload, instanceId);
  }

  invokeAssistantTool(
    pluginId: string,
    toolName: string,
    args: Record<string, unknown>,
    context: { workspaceId: string; activeFileId?: string },
  ): Promise<PluginJson> {
    return invokePluginAssistantTool(this.dispatchRuntime, pluginId, toolName, args, context);
  }

  queryAssistantContext(
    pluginId: string,
    providerId: string,
    query: string,
    context: { workspaceId: string; activeFileId?: string },
  ): Promise<{ title: string; content: string; metadata?: PluginJson }> {
    return queryPluginAssistantContext(this.dispatchRuntime, pluginId, providerId, query, context);
  }

  queryPluginUiTree(
    pluginId: string,
    viewId: string,
    context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
  ): Promise<unknown[]> {
    return queryPluginUiTreeNodes(this.dispatchRuntime, pluginId, viewId, context);
  }

  executePluginUiTreeAction(
    pluginId: string,
    viewId: string,
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
    context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
  ): Promise<{ message?: string }> {
    return executePluginUiTreeActionDispatch(
      this.dispatchRuntime,
      pluginId,
      viewId,
      nodeId,
      action,
      args,
      context,
    );
  }

  /** Returns active declarative capability bindings tracked by `@tano.page/kernel` for `pluginId`. */
  activeDeclarativeBindings(pluginId: string) {
    return this.contributionBinder.listBindings(pluginId);
  }

  notify(event: PluginEvent) {
    const capability =
      event.type === 'workspace.changed'
        ? 'tano.runtime'
        : event.type === 'documents.changed'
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
