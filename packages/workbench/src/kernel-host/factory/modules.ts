// SPDX-License-Identifier: Apache-2.0
import {
  buildDependencyGraph,
  KERNEL_ABI_VERSION,
  type CapabilityRequirement,
  type ExecutionDomain,
  type DeactivationReason,
  type ModuleContext,
  type ModuleOrigin,
  type ModuleState,
  type createKernel,
} from '@tano.page/kernel';
import {
  distroEntryDomain,
  distroEntryEnabledByDefault,
  normalizeDistroRequirement,
  resolveDistroModules,
  validateDistroManifest,
  type DistroCapabilityRequirement,
  type DistroManifest,
  type DistroModuleEntry,
  type LoadedDistroSandboxPackage,
} from './distro-manifest-schema';
import type { Pinia } from 'pinia';
import { shallowReactive } from 'vue';
import {
  createBufferDeactivationPreflight,
  flushWorkbenchBuffers,
  type BufferDeactivationPreflightOptions,
} from '../../shell/contracts/buffers';
import { deferredEntries, watchRestoredTabs } from './deferred-entries';
import { afterEditorPaint } from './activation-policy';
import { bindAgentTool } from './agent-tools';
import { version } from '../../../package.json';
import { isFeatureEnabled as defaultIsFeatureEnabled } from '../../features';
import { useTrustedAssistantTools } from '../../shell/contributions/assistant-tools';
import type {
  FactoryCapabilityContext,
  FactoryContributionContext,
  FactoryContributionDefinition,
  FactoryConversationProvider,
  WorkbenchContributionRegistry,
  WorkbenchContributionGroup,
  WorkbenchContributions,
} from '../../shell/contributions';
import { convertPluginToKernelSandboxPackage } from '../../plugins/runtime/kernel-plugin-bridge';
import {
  createCapabilityBridge,
  registerWorkbenchCapabilityBridge,
  type CapabilityBridge,
} from './capability-bridge';
import {
  FACTORY_CAPABILITY_NAMES,
  INTENT_CONTRIBUTION_CAPABILITIES,
  SHELL_WORKBENCH_REGIONS_CAPABILITY,
  getDefaultDistroManifest,
  getDefaultFactoryModuleLoaders,
  resolveDistroPlatform,
} from './distro-manifest-schema';

type ContributionPoint = keyof WorkbenchContributions;

/**
 * Additional canonical intent-based capability aliases provided alongside
 * `FACTORY_CAPABILITY_NAMES` so modules can migrate without breaking 0.x consumers.
 */
const CANONICAL_POINT_ALIASES: Readonly<Partial<Record<ContributionPoint, string>>> = {
  views: INTENT_CONTRIBUTION_CAPABILITIES.views,
  tabViews: INTENT_CONTRIBUTION_CAPABILITIES.views,
  navigation: INTENT_CONTRIBUTION_CAPABILITIES.navigation,
  sidebarItems: INTENT_CONTRIBUTION_CAPABILITIES.navigation,
  headerItems: INTENT_CONTRIBUTION_CAPABILITIES.navigation,
  status: INTENT_CONTRIBUTION_CAPABILITIES.status,
  topbarItems: INTENT_CONTRIBUTION_CAPABILITIES.status,
  viewToolbarItems: INTENT_CONTRIBUTION_CAPABILITIES.viewActions,
  documentToolItems: INTENT_CONTRIBUTION_CAPABILITIES.viewActions,
  commands: INTENT_CONTRIBUTION_CAPABILITIES.commands,
  commandSources: INTENT_CONTRIBUTION_CAPABILITIES.commandSources,
  settingsPages: INTENT_CONTRIBUTION_CAPABILITIES.settingsPages,
  settingSections: INTENT_CONTRIBUTION_CAPABILITIES.settingSections,
  settings: INTENT_CONTRIBUTION_CAPABILITIES.settings,
  services: INTENT_CONTRIBUTION_CAPABILITIES.services,
  uiTreeProviders: INTENT_CONTRIBUTION_CAPABILITIES.uiTreeProviders,
  fileHandlers: INTENT_CONTRIBUTION_CAPABILITIES.fileHandlers,
  regions: SHELL_WORKBENCH_REGIONS_CAPABILITY,
};

export const factoryCapabilityNames = [
  ...new Set([
    ...Object.values(FACTORY_CAPABILITY_NAMES),
    ...Object.values(CANONICAL_POINT_ALIASES).filter((name): name is string => Boolean(name)),
  ]),
];

const scopedToken = Symbol('workbench scoped contribution handle');

export interface ScopedContributionHandle<K extends ContributionPoint> {
  readonly [scopedToken]: true;
  readonly point: K;
  register(
    groupId: string,
    items: readonly WorkbenchContributions[K][],
    options?: { keepUnavailable?: boolean; managedPreflight?: boolean; targetPoint?: ContributionPoint },
  ): () => Promise<void>;
}

function createScopedHandle<K extends ContributionPoint>(
  registry: WorkbenchContributionRegistry,
  point: K,
): ScopedContributionHandle<K> {
  return Object.freeze({
    [scopedToken]: true as const,
    point,
    register: (
      groupId: string,
      items: readonly WorkbenchContributions[K][],
      options?: { keepUnavailable?: boolean; managedPreflight?: boolean; targetPoint?: ContributionPoint },
    ) => registry.registerPoint(groupId, (options?.targetPoint ?? point) as K, items, options),
  });
}

export function attachScopedContributionHandle<T extends object, K extends ContributionPoint>(
  target: T,
  registry: WorkbenchContributionRegistry,
  point: K,
): T & ScopedContributionHandle<K> {
  const handle = createScopedHandle(registry, point);
  Object.defineProperty(target, scopedToken, { value: true, enumerable: false });
  Object.defineProperty(target, 'point', { value: handle.point, enumerable: false });
  Object.defineProperty(target, 'register', { value: handle.register, enumerable: false });
  return target as T & ScopedContributionHandle<K>;
}

export function provideFactoryContributionCapabilities(
  ctx: ModuleContext,
  registry: WorkbenchContributionRegistry,
  pinia?: Pinia,
  skipNames?: ReadonlySet<string>,
) {
  const provided = new Set<string>(skipNames ?? []);
  const allPoints = Object.keys(FACTORY_CAPABILITY_NAMES) as ContributionPoint[];
  // Register primary capability names first so canonical points (e.g. viewActionItems -> workbench.view-actions)
  // are never shadowed by deprecated aliases (e.g. viewToolbarItems -> workbench.view-actions).
  for (const point of allPoints) {
    const name = FACTORY_CAPABILITY_NAMES[point];
    if (provided.has(name)) continue;
    provided.add(name);
    ctx.provide(
      name,
      createScopedHandle(registry, point),
      point === 'agentTools'
        ? {
            events: [
              { name: 'before-execute', mode: 'bail', deadlineMs: 250, onTimeout: 'pass' },
            ],
          }
        : undefined,
    );
  }
  for (const point of allPoints) {
    const alias = CANONICAL_POINT_ALIASES[point];
    if (!alias || provided.has(alias)) continue;
    provided.add(alias);
    ctx.provide(alias, createScopedHandle(registry, point));
  }
  if (pinia) {
    const detach = useTrustedAssistantTools(pinia).setBeforeExecuteDispatcher((payload) =>
      ctx.dispatchCapabilityEvent(FACTORY_CAPABILITY_NAMES.agentTools, 'before-execute', payload),
    );
    ctx.onDispose(detach);
  }
}

export interface FactorySandboxPluginBridge {
  load(entry: DistroModuleEntry, loaded: LoadedDistroSandboxPackage): Promise<void>;
  unload(id: string): Promise<void>;
}

export interface FactoryModuleLoaderOptions {
  conversation?: FactoryConversationProvider;
  /** Distribution manifest declaring module order, domain, platform/feature gates, and capabilities. */
  manifest?: DistroManifest;
  /** Dynamic trusted module loader map indexed by module ID (defaults to Tano built-in loaders). */
  loaders?: Readonly<Record<string, () => Promise<FactoryContributionDefinition>>>;
  /** Feature-flag predicate used when resolving manifest entries (defaults to workbench isFeatureEnabled). */
  isFeatureEnabled?: (feature: string) => boolean;
  /** Optional predicate controlling whether a resolved distro module should auto-load on `start()`. */
  isModuleEnabled?: (entry: DistroModuleEntry) => boolean;
  /** Optional trusted <-> sandbox capability bridge instance (created and bound to Pinia if omitted). */
  capabilityBridge?: CapabilityBridge;
  /** Optional Plugin V2 host adapter for loading/unloading Plugin V2 factory sandboxed entries. */
  sandboxPluginBridge?: FactorySandboxPluginBridge;
  /** Binds declarative services from a loaded kernel sandbox module to host registries. */
  onSandboxModuleLoaded?: (
    entry: DistroModuleEntry,
    loaded: LoadedDistroSandboxPackage,
  ) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;
  /** When true, auto-starts `enabledByDefault` kernel-sandbox entries during `start()`. Defaults to false so cold-start boot and sandboxless test kernels do not block or fail. */
  enableKernelSandbox?: boolean;
  /** Convenience override for unit tests passing inline definitions directly. */
  definitions?: readonly FactoryContributionDefinition[];
  /** Optional callback fired once the first startup round settles (without waiting for unavailable capabilities). */
  onSettled?: () => void;
  confirmFlush?: BufferDeactivationPreflightOptions['confirmFlush'];
  onError(id: string, error: unknown): void;
}

export type FactoryModuleInactiveReason =
  | 'platform-filtered'
  | 'user-disabled'
  | 'no-provider'
  | 'needs-reapproval'
  | 'failed';

export interface ListedFactoryModule {
  readonly id: string;
  readonly active: boolean;
  readonly state?: ModuleState | 'disabled' | 'filtered';
  readonly deferred?: boolean;
  readonly domain: ExecutionDomain;
  readonly origin: ModuleOrigin;
  readonly enabledByDefault: boolean;
  readonly groupId?: string;
  readonly name?: string;
  readonly description?: string;
  readonly system?: boolean;
  readonly missing?: readonly string[];
  readonly possibleProviders?: Readonly<Record<string, readonly string[]>>;
  readonly waitingReason?: string;
  readonly needsReapproval?: boolean;
  readonly lastError?: string;
  readonly inactiveReason?: FactoryModuleInactiveReason;
}

interface ResolvedFactoryTarget {
  entry: DistroModuleEntry;
  domain: ExecutionDomain;
  loadDefinition?: () => Promise<FactoryContributionDefinition>;
}

interface ActiveFactoryModule {
  domain: ExecutionDomain;
  sandboxPluginManaged?: boolean;
  resourceLost?: boolean;
  contributions?: WorkbenchContributionGroup['contributions'];
  withdrawAll: () => Promise<void>;
}

function mergeRequires(
  entryRequires: readonly DistroCapabilityRequirement[] | undefined,
  definitionRequires: readonly DistroCapabilityRequirement[] | undefined,
  fallback: readonly string[],
): CapabilityRequirement[] {
  const byName = new Map<string, CapabilityRequirement>();
  const base = entryRequires ?? fallback;
  for (const item of [...base, ...(definitionRequires ?? [])]) {
    const normalized = normalizeDistroRequirement(item);
    const existing = byName.get(normalized.name);
    if (!existing) {
      byName.set(normalized.name, normalized);
    } else if (existing.optional && !normalized.optional) {
      byName.set(normalized.name, { name: normalized.name });
    }
  }
  return [...byName.values()];
}

export function createFactoryModuleLoader(
  kernel: Pick<ReturnType<typeof createKernel>, 'load' | 'unload'> &
    Partial<Pick<ReturnType<typeof createKernel>, 'inspect' | 'onBeforeDeactivate'>>,
  registry: WorkbenchContributionRegistry,
  context: FactoryContributionContext,
  options: FactoryModuleLoaderOptions,
) {
  const capabilityBridge = options.capabilityBridge ?? createCapabilityBridge();
  const detachBridge = context.pinia
    ? registerWorkbenchCapabilityBridge(context.pinia, capabilityBridge)
    : undefined;
  const activationContext: FactoryContributionContext = options.conversation
    ? { ...context, conversation: options.conversation }
    : context;
  const targets = new Map<string, ResolvedFactoryTarget>();
  let manifestVersion = version;

  if (options.definitions) {
    const inlineDefs = options.definitions.filter(({ id }) => id !== 'shell');
    const allGroupOrder = options.definitions.map(({ id }) => id);
    registry.setGroupOrder(allGroupOrder);
    for (const [index, def] of inlineDefs.entries()) {
      const id = `tano.${def.id}`;
      targets.set(id, {
        entry: {
          id,
          groupId: def.id,
          order: index,
          origin: 'factory',
          domain: 'trusted',
          enabledByDefault: true,
          requires: factoryCapabilityNames,
          ...(def.provides?.length ? { provides: def.provides } : {}),
        },
        domain: 'trusted',
        loadDefinition: async () => def,
      });
    }
  } else {
    const manifest = validateDistroManifest(options.manifest ?? getDefaultDistroManifest());
    manifestVersion = manifest.version;
    const loaders = options.loaders ?? getDefaultFactoryModuleLoaders();
    const platform = resolveDistroPlatform(context.native, context.mobile);
    const resolved = resolveDistroModules(manifest, {
      platform,
      onlineWorkspace: Boolean(context.store?.isWeb),
      isFeatureEnabled: options.isFeatureEnabled ?? ((feature) => defaultIsFeatureEnabled(feature as never)),
    });
    registry.setGroupOrder([
      'shell',
      ...manifest.modules
        .filter((entry) => distroEntryDomain(entry) === 'trusted')
        .map((entry) => entry.groupId ?? entry.id.replace(/^tano\./, '')),
    ]);
    for (const entry of resolved) {
      const domain = distroEntryDomain(entry);
      if (domain === 'sandboxed') {
        targets.set(entry.id, { entry, domain });
        continue;
      }
      const loader = loaders[entry.id];
      if (!loader) continue;
      targets.set(entry.id, { entry, domain, loadDefinition: memoizeDefinitionLoader(loader) });
    }
  }

  function memoizeDefinitionLoader(loader: () => Promise<FactoryContributionDefinition>) {
    let cached: Promise<FactoryContributionDefinition> | undefined;
    return () => {
      cached ??= loader().catch((error) => {
        cached = undefined;
        throw error;
      });
      return cached;
    };
  }

  const previews = shallowReactive(new Map<string, () => void>());
  const active = shallowReactive(new Map<string, ActiveFactoryModule>());
  // Saving is vetoable. Removing a registration is only safe after every hook has agreed.
  const preflight = async (ids: readonly string[], reason: DeactivationReason) => {
    if (reason === 'crash') {
      // Involuntary crash cascades cannot be vetoed; flush all dirty buffers best-effort.
      await flushWorkbenchBuffers(ids.flatMap(id => active.get(id)?.contributions?.buffers ?? []));
      await registry.preflightFileHandlers(ids.flatMap(id => active.get(id)?.contributions?.fileHandlers ?? [])).catch(() => {});
      return;
    }
    const checkBuffers = createBufferDeactivationPreflight(
      affected => affected.flatMap(id => active.get(id)?.contributions?.buffers ?? []),
      reason === 'disable' ? { confirmFlush: options.confirmFlush } : {},
    );
    const result = await checkBuffers(ids);
    if (!result.allow) throw new Error(result.reason);
    await registry.preflightFileHandlers(ids.flatMap(id => active.get(id)?.contributions?.fileHandlers ?? []));
  };
  const detachPreflight = kernel.onBeforeDeactivate?.(preflight);
  let pending: Promise<void> = Promise.resolve();

  // Lazy previews have no kernel scope yet. Suspend their entry points while a
  // required service is absent, without loading the modules just to put them on hold.
  const suspended = shallowReactive(new Map<string, readonly string[]>());
  function reconcilePreviews() {
    if (!previews.size && !suspended.size) return;
    const available = kernel.inspect?.().capabilities;
    if (!available) return;
    for (const id of [...previews.keys(), ...suspended.keys()]) {
      const entry = targets.get(id)!.entry;
      const missing = (entry.requires ?? []).map(normalizeDistroRequirement)
        .filter(req => !req.optional && !Object.hasOwn(available, req.name))
        .map(req => req.name);
      if (missing.length) {
        previews.get(id)?.();
        suspended.set(id, missing);
      } else if (suspended.delete(id)) {
        defer(entry);
      }
    }
  }

  function serialize(task: () => Promise<void>) {
    const result = pending.then(task).finally(() => { if (settled) reconcilePreviews(); });
    pending = result.catch(() => {});
    return result;
  }

  function defer(entry: DistroModuleEntry) {
    const { id } = entry;
    const controller = new AbortController();
    let request: Promise<void> | undefined;
    const activate = () => request ??= serialize(async () => {
      if (controller.signal.aborted) {
        if (active.has(id)) return;
        throw new Error('Module disabled: ' + id);
      }
      try {
        await load(id);
      } catch (error) {
        options.onError(id, error);
        throw error;
      }
    });
    const group = deferredEntries(entry, context, registry, activate);
    if (!group) return false; // No discovery contract: keep the original eager behavior.
    const required = new Set(entry.requires?.map(item => normalizeDistroRequirement(item).name));
    for (const point of Object.keys(group.contributions) as ContributionPoint[]) {
      const legacyName = FACTORY_CAPABILITY_NAMES[point];
      const canonicalName = CANONICAL_POINT_ALIASES[point];
      if (!required.has(legacyName) && !(canonicalName && required.has(canonicalName))) return false;
    }
    const withdraw = registry.registerPreview(group);
    const stop = watchRestoredTabs(context, group, activate);
    previews.set(id, () => {
      controller.abort();
      stop();
      void withdraw();
      previews.delete(id);
      registry.rememberUnavailable(group);
    });
    if (entry.activation === 'after-first-paint') {
      afterEditorPaint(controller.signal, () => { void activate().catch(() => {}); });
    }
    return true;
  }

  function createModuleCapabilityContext(
    moduleId: string,
    ctx: ModuleContext,
    declaredRequireNames: readonly string[],
  ): FactoryCapabilityContext {
    return {
      manifest: ctx.manifest,
      signal: ctx.signal,
      capability: ctx.capability,
      optionalCapability: ctx.optionalCapability,
      emitCapabilityEvent: ctx.emitCapabilityEvent,
      onCapabilityEvent: ctx.onCapabilityEvent,
      dispatchCapabilityEvent: ctx.dispatchCapabilityEvent,
      mount: ctx.mount,
      onDispose: ctx.onDispose,
      log: ctx.log,
      reportFailure: ctx.reportFailure,
      provide(name, impl, effects) {
        ctx.signal.throwIfAborted();
        const unregister = capabilityBridge.registerTrustedCapability(moduleId, name, effects?.sandbox);
        ctx.signal.addEventListener('abort', unregister, { once: true });
        ctx.provide(name, impl, effects);
      },
      async callSandboxService<T>(...args: Parameters<FactoryCapabilityContext['callSandboxService']>) {
        ctx.signal.throwIfAborted();
        const [target, service, payload, options] = args;
        const result = await capabilityBridge.callSandboxService<T>(
          moduleId, declaredRequireNames, target, service, payload, { ...options, signal: ctx.signal },
        );
        ctx.signal.throwIfAborted();
        return result;
      },
      isSandboxServiceAvailable(targetModuleId, serviceName) {
        return !ctx.signal.aborted && capabilityBridge.isSandboxServiceAvailable(targetModuleId, serviceName);
      },
      listSandboxServiceProviders(serviceName) {
        if (ctx.signal.aborted) return [];
        return capabilityBridge.listSandboxServiceProviders(serviceName);
      },
      onSandboxServiceProvidersChanged(listener) {
        ctx.signal.throwIfAborted();
        const detach = capabilityBridge.onSandboxServiceProvidersChanged(() => {
          if (!ctx.signal.aborted) listener();
        });
        ctx.signal.addEventListener('abort', detach, { once: true });
        return () => {
          ctx.signal.removeEventListener('abort', detach);
          detach();
        };
      },
    };
  }

  async function loadSandboxed(id: string, target: ResolvedFactoryTarget) {
    const sandboxLoader = target.entry.sandboxLoader;
    if (!sandboxLoader) {
      throw new Error(`Sandboxed factory module ${id} is missing sandboxLoader`);
    }
    const loaded = await sandboxLoader.load();
    if (loaded.format === 'plugin-v2') {
      if (options.sandboxPluginBridge) {
        await options.sandboxPluginBridge.load(target.entry, loaded);
        active.set(id, {
          domain: 'sandboxed',
          sandboxPluginManaged: true,
          withdrawAll: async () => {
            await options.sandboxPluginBridge!.unload(id);
          },
        });
        return;
      }
      if (!loaded.pluginPackage) {
        throw new Error(`Sandboxed factory module ${id} did not return a Plugin V2 package`);
      }
      const converted = await convertPluginToKernelSandboxPackage(loaded.pluginPackage, {
        origin: 'user',
      });
      await kernel.load(converted.pkg);
      active.set(id, {
        domain: 'sandboxed',
        withdrawAll: async () => {},
      });
      return;
    }

    if (!loaded.kernelPackage) {
      throw new Error(`Sandboxed factory module ${id} did not return a kernel sandbox package`);
    }
    await kernel.load(loaded.kernelPackage);
    let hostCleanup: (() => void | Promise<void>) | undefined;
    try {
      const cleanup = await options.onSandboxModuleLoaded?.(target.entry, loaded);
      hostCleanup = typeof cleanup === 'function' ? cleanup : undefined;
    } catch (error) {
      await kernel.unload(id).catch(() => {});
      throw error;
    }
    active.set(id, {
      domain: 'sandboxed',
      withdrawAll: async () => {
        await hostCleanup?.();
      },
    });
  }

  async function load(id: string) {
    const target = targets.get(id);
    if (!target) throw new Error('Unknown factory contribution module: ' + id);
    // A veto leaves the old contributions attached to protect dirty data.
    // Explicit retry must complete that withdrawal before activating again.
    if (active.get(id)?.resourceLost) await unload(id, 'unload');
    if (active.has(id)) return;
    if (target.domain === 'sandboxed') {
      await loadSandboxed(id, target);
      return;
    }

    const definition = await target.loadDefinition!().catch(error => {
      previews.get(id)?.();
      throw error;
    });
    const declaredRequires = mergeRequires(
      target.entry.requires,
      definition.requires,
      factoryCapabilityNames,
    );
    const declaredRequireNames = declaredRequires.map((item) => item.name);
    const declaredProvides = [
      ...new Set([...(target.entry.provides ?? []), ...(definition.provides ?? [])]),
    ];

    suspended.delete(id);
    previews.get(id)?.();
    let createdContributions: ReturnType<FactoryContributionDefinition['create']>;
    try {
      await kernel.load({
        manifest: {
          id,
          version: target.entry.version ?? manifestVersion,
          origin: target.entry.origin ?? 'factory',
          domain: 'trusted',
          abi: KERNEL_ABI_VERSION,
          requires: declaredRequires,
          ...(declaredProvides.length > 0 && { provides: declaredProvides }),
        },
        async activate(ctx) {
          previews.get(id)?.();
          const startup: Promise<void>[] = [];
          const moduleCtx: FactoryCapabilityContext = {
            ...createModuleCapabilityContext(id, ctx, declaredRequireNames),
            waitUntilReady(ready) { startup.push(ready); },
            requestDeactivation() {
              const current = active.get(id);
              if (ctx.signal.aborted || !current || current.resourceLost) return;
              active.set(id, { ...current, resourceLost: true });
              // A queued reload may already have replaced the caller by the
              // time its request reaches the front of the lifecycle queue.
              void serialize(async () => {
                if (!ctx.signal.aborted) await unload(id, 'unload');
              }).catch(error => options.onError(id, error));
            },
          };
          // Execute module create() inside the kernel activation scope.
          const contributions = definition.create(activationContext, ctx.signal);
          createdContributions = contributions;

          const pointDisposers: Array<{ point: ContributionPoint; withdraw: () => Promise<void> }> = [];
          if (contributions) {
            const points = (Object.keys(contributions) as ContributionPoint[]).filter(
              (point) => (contributions[point]?.length ?? 0) > 0,
            );
            // Resolve ONLY the point-scoped capability handles this module actually needs.
            // Undeclared points are rejected by the kernel's requires enforcement.
            const declaredMap = new Map(declaredRequires.map((item) => [item.name, item]));
            const scopedHandles: Array<{ point: ContributionPoint; handle: ScopedContributionHandle<ContributionPoint> }> = [];
            for (const point of points) {
              const canonicalName = CANONICAL_POINT_ALIASES[point];
              const legacyName = FACTORY_CAPABILITY_NAMES[point];
              const capName =
                canonicalName && declaredMap.has(canonicalName)
                  ? canonicalName
                  : legacyName;
              const req = declaredMap.get(capName);
              const handle = req?.optional
                ? ctx.optionalCapability<ScopedContributionHandle<ContributionPoint>>(capName)
                : ctx.capability<ScopedContributionHandle<ContributionPoint>>(capName);
              if (!handle) {
                if (req?.optional) continue;
                throw new Error(`Factory contribution capability is unavailable: ${id} (${capName})`);
              }
              if (handle[scopedToken] !== true) {
                throw new Error(`Factory contribution capability is unavailable: ${id} (${capName})`);
              }
              scopedHandles.push({ point, handle });
            }

            try {
              for (const { point, handle } of scopedHandles) {
                // Deprecated positional points keep their own key; the registry
                // folds them into the intent-based lists (ADR 0007 S2.3).
                const items = point === 'agentTools'
                  ? contributions.agentTools!.map(tool => bindAgentTool(tool, ctx.signal))
                  : contributions[point]!;
                const withdraw = handle.register(
                  definition.id,
                  items as never,
                  {
                    keepUnavailable: true,
                    managedPreflight: !!detachPreflight,
                    targetPoint: point,
                  },
                );
                pointDisposers.push({ point, withdraw });
              }
            } catch (error) {
              const failures: unknown[] = [error];
              for (const entry of pointDisposers.reverse()) {
                try { await entry.withdraw(); } catch (cause) { failures.push(cause); }
              }
              if (failures.length > 1) throw new AggregateError(failures, '模块注册失败且撤回异常：' + id);
              throw error;
            }
          }

          let activateCleanup: (() => void | Promise<void>) | void;
          let disposed = false;
          const withdrawAll = async () => {
            if (disposed) return;
            disposed = true;
            // Preflight already accepted deactivation. A failing observer must
            // not strand other registrations, native leases or the instance.
            const failures: unknown[] = [];
            for (const entry of [...pointDisposers].reverse()) {
              try { await entry.withdraw(); } catch (error) { failures.push(error); }
            }
            try { await activateCleanup?.(); } catch (error) { failures.push(error); }
            if (failures.length === 1) throw failures[0];
            if (failures.length) throw new AggregateError(failures, '模块释放时发生多个错误：' + id);
          };

          active.set(id, { domain: 'trusted', contributions: contributions ?? undefined, withdrawAll });
          ctx.onDispose(async () => {
            try {
              await withdrawAll();
            } finally {
              active.delete(id);
            }
          });

          try {
            activateCleanup = definition.activate?.(activationContext, moduleCtx);
            if (startup.length) await Promise.all(startup);
          } catch (error) {
            // activate() can throw before Promise.all subscribes to pending claims.
            // Observe their settlement without delaying withdrawal or replacing the cause.
            void Promise.allSettled(startup);
            active.delete(id);
            await withdrawAll();
            throw error;
          }
        },
      }, { whenUnavailable: 'wait' });
    } catch (error) {
      previews.get(id)?.();
      if (createdContributions) {
        registry.rememberUnavailable({ id: definition.id, contributions: createdContributions });
      }
      throw error;
    }
  }

  async function unload(id: string, reason: DeactivationReason = 'disable') {
    if (!targets.has(id)) throw new Error('Unknown factory contribution module: ' + id);
    suspended.delete(id);
    previews.get(id)?.();
    const entry = active.get(id);
    if (!entry) {
      // Waiting modules have no live contribution group, but the kernel still owns their intent.
      if (kernel.inspect?.().modules.some(m => m.manifest.id === id && m.state === 'waiting')) {
        await kernel.unload(id);
      }
      return;
    }
    if (entry.sandboxPluginManaged) {
      try {
        await entry.withdrawAll();
      } finally {
        active.delete(id);
      }
      return;
    }
    if (entry.domain === 'sandboxed') {
      await kernel.unload(id);
      active.delete(id);
      await entry.withdrawAll();
      return;
    }
    if (!detachPreflight) await preflight([id], reason);
    await kernel.unload(id, { reason });
  }

  const shouldEnableOnStart = (target: ResolvedFactoryTarget): boolean => {
    const defaultEnabled = distroEntryEnabledByDefault(target.entry);
    const enabled = options.isModuleEnabled ? options.isModuleEnabled(target.entry) : defaultEnabled;
    if (!enabled) return false;
    // In the workbench, workspace-scoped Plugin V2 factory modules (word-preview, presentation-preview)
    // are executed by `tano.plugins` (`WorkspacePluginHost` + `PluginExecutionHost`) once a workspace opens,
    // unless an explicit `sandboxPluginBridge` is supplied.
    if (
      target.domain === 'sandboxed' &&
      target.entry.sandboxLoader?.format === 'plugin-v2' &&
      !options.sandboxPluginBridge
    ) {
      return false;
    }
    if (
      target.domain === 'sandboxed' &&
      target.entry.sandboxLoader?.format === 'kernel-sandbox' &&
      !options.enableKernelSandbox
    ) {
      return false;
    }
    return true;
  };

  const possibleProvidersByCap = new Map<string, string[]>();
  for (const target of targets.values()) {
    for (const cap of target.entry.provides ?? []) {
      const list = possibleProvidersByCap.get(cap) ?? [];
      if (!list.includes(target.entry.id)) list.push(target.entry.id);
      possibleProvidersByCap.set(cap, list);
    }
  }

  let settled = false;
  const settledListeners = new Set<() => void>();
  const markSettled = () => {
    if (settled) return;
    settled = true;
    options.onSettled?.();
    for (const fn of settledListeners) fn();
    settledListeners.clear();
  };

  return {
    capabilityBridge,
    get settled() {
      return settled;
    },
    onSettled(listener: () => void) {
      if (settled) {
        listener();
        return () => {};
      }
      settledListeners.add(listener);
      return () => {
        settledListeners.delete(listener);
      };
    },
    async start(signal?: AbortSignal) {
      // Prefetch every startup module chunk in parallel; activate level-by-level in parallel
      // following the topological dependency graph (ADR 0002 D5 + ADR 0003 D9 & Q7).
      const enabledTargets: ResolvedFactoryTarget[] = [];
      for (const target of targets.values()) {
        if (!shouldEnableOnStart(target)) continue;
        enabledTargets.push(target);
        if (target.domain === 'trusted') {
          if (target.entry.activation && target.entry.activation !== 'critical' && defer(target.entry)) continue;
          void target.loadDefinition?.().catch(() => {});
        }
      }
      const graph = buildDependencyGraph(
        enabledTargets.map((target) => ({
          id: target.entry.id,
          domain: target.domain,
          requires: (target.entry.requires ?? []).map(normalizeDistroRequirement),
          provides: target.entry.provides,
        })),
      );
      const levels: readonly (readonly string[])[] =
        graph.ok && graph.topologicalLevels.length > 0
          ? graph.topologicalLevels
          : (graph.topologicalOrder.length
              ? graph.topologicalOrder
              : enabledTargets.map((target) => target.entry.id)
            ).map((id) => [id]);
      for (const level of levels) {
        signal?.throwIfAborted();
        const batch = level.filter((id) => !previews.has(id));
        if (!batch.length) continue;
        if (batch.length === 1) {
          const id = batch[0];
          try {
            await serialize(() => load(id));
          } catch (error) {
            options.onError(id, error);
          }
        } else {
          await serialize(async () => {
            await Promise.all(
              batch.map(async (id) => {
                try {
                  await load(id);
                } catch (error) {
                  options.onError(id, error);
                }
              }),
            );
          });
        }
      }
      reconcilePreviews();
      markSettled();
    },
    load: (id: string) => serialize(() => load(id)),
    unload: (id: string) => serialize(() => unload(id)),
    async stop() {
      await pending;
      suspended.clear();
      for (const dispose of previews.values()) dispose();
      for (const id of [...active.keys()].reverse()) await serialize(() => unload(id, 'unload'));
      for (const record of kernel.inspect?.().modules ?? []) {
        if (record.state === 'waiting' && targets.has(record.manifest.id)) {
          await serialize(() => unload(record.manifest.id));
        }
      }
      detachPreflight?.();
      detachBridge?.();
    },
    list: (): ListedFactoryModule[] => {
      const inspected = new Map(
        (kernel.inspect?.().modules ?? []).map((entry) => [entry.manifest.id, entry]),
      );
      return [...targets.values()].map((target) => {
        const { entry, domain } = target;
        const runtime = inspected.get(entry.id);
        const resourceLost = active.get(entry.id)?.resourceLost;
        const isActive = !resourceLost && (runtime ? runtime.state === 'active' : active.has(entry.id));
        const blocked = suspended.get(entry.id);
        const state: ListedFactoryModule['state'] = resourceLost ? 'failed' : blocked ? 'waiting' :
          runtime?.state ?? (active.has(entry.id) ? 'active' : 'disabled');
        const missing = blocked ?? runtime?.missing;
        const possibleProviders = missing?.length
          ? Object.fromEntries(
              missing.map((cap) => [cap, [...(possibleProvidersByCap.get(cap) ?? [])]]),
            )
          : undefined;
        let inactiveReason: FactoryModuleInactiveReason | undefined;
        if (!isActive) {
          if (runtime?.needsReapproval) inactiveReason = 'needs-reapproval';
          else if (state === 'waiting') inactiveReason = 'no-provider';
          else if (state === 'failed') inactiveReason = 'failed';
          else if (domain === 'trusted' && !shouldEnableOnStart(target)) inactiveReason = 'user-disabled';
        }
        return {
          id: entry.id,
          active: isActive,
          ...(previews.has(entry.id) && { deferred: true }),
          state,
          domain,
          origin: entry.origin ?? 'factory',
          enabledByDefault: distroEntryEnabledByDefault(entry),
          ...(entry.groupId !== undefined && { groupId: entry.groupId }),
          ...(entry.name !== undefined && { name: entry.name }),
          ...(entry.description !== undefined && { description: entry.description }),
          ...(entry.sandboxLoader?.system !== undefined && { system: entry.sandboxLoader.system }),
          ...(missing?.length ? { missing } : {}),
          ...(possibleProviders ? { possibleProviders } : {}),
          ...(runtime?.waitingReason !== undefined && { waitingReason: runtime.waitingReason }),
          ...(runtime?.needsReapproval ? { needsReapproval: true } : {}),
          ...(resourceLost ? { lastError: '模块所需资源已失效，请保存修改后重新启用' } :
            runtime?.lastError !== undefined && { lastError: runtime.lastError }),
          ...(inactiveReason !== undefined && { inactiveReason }),
        };
      });
    },
  };
}
