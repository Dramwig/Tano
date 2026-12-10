// SPDX-License-Identifier: Apache-2.0
import {
  KERNEL_ABI_VERSION,
  type createKernel,
  type ModuleContext,
} from '@tano/kernel';
import {
  DISTRO_MANIFEST_VERSION,
  resolveDistroModules,
  validateDistroManifest,
  type DistroManifest,
  type DistroModuleEntry,
} from './distro-manifest-schema';
import { version } from '../../../package.json';
import { isFeatureEnabled as defaultIsFeatureEnabled } from '../../features';
import type {
  FactoryContributionContext,
  FactoryContributionDefinition,
  WorkbenchContributionRegistry,
  WorkbenchContributions,
} from '../../shell/contributions';
import {
  FACTORY_CAPABILITY_NAMES,
  resolveDistroPlatform,
  tanoFactoryModuleLoaders,
  tanoWorkbenchDistroManifest,
} from './distro-manifest';

type ContributionPoint = keyof WorkbenchContributions;

export const factoryCapabilityNames = Object.values(FACTORY_CAPABILITY_NAMES);

const scopedToken = Symbol('workbench scoped contribution handle');

export interface ScopedContributionHandle<K extends ContributionPoint> {
  readonly [scopedToken]: true;
  readonly point: K;
  register(
    groupId: string,
    items: readonly WorkbenchContributions[K][],
    options?: { keepUnavailable?: boolean },
  ): () => Promise<void>;
}

/**
 * Provides one least-privilege registration handle per contribution point.
 * Factory modules never receive the full WorkbenchContributionRegistry and
 * can only register into contribution points declared in their manifest `requires`.
 */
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
      options?: { keepUnavailable?: boolean },
    ) => registry.registerPoint(groupId, point, items, options),
  });
}

export function provideFactoryContributionCapabilities(
  ctx: ModuleContext,
  registry: WorkbenchContributionRegistry,
) {
  for (const point of Object.keys(FACTORY_CAPABILITY_NAMES) as ContributionPoint[]) {
    const name = FACTORY_CAPABILITY_NAMES[point];
    ctx.provide(name, createScopedHandle(registry, point));
  }
}

export interface FactoryModuleLoaderOptions {
  conversation?: import('../sandbox-workbench/conversation').ClientConversation;
  /** Distribution manifest declaring module order, platform/feature gates, and required capabilities. */
  manifest?: DistroManifest;
  /** Dynamic module loader map indexed by module ID (defaults to Tano built-in loaders). */
  loaders?: Readonly<Record<string, () => Promise<FactoryContributionDefinition>>>;
  /** Feature-flag predicate used when resolving manifest entries (defaults to workbench isFeatureEnabled). */
  isFeatureEnabled?: (feature: string) => boolean;
  /** Convenience override for unit tests passing inline definitions directly. */
  definitions?: readonly FactoryContributionDefinition[];
  onError(id: string, error: unknown): void;
}

interface ResolvedFactoryTarget {
  entry: DistroModuleEntry;
  loadDefinition: () => Promise<FactoryContributionDefinition>;
}

interface ActiveFactoryModule {
  flushFileHandlers: () => Promise<void>;
  withdrawAll: () => Promise<void>;
}

export function createFactoryModuleLoader(
  kernel: Pick<ReturnType<typeof createKernel>, 'load' | 'unload'>,
  registry: WorkbenchContributionRegistry,
  context: FactoryContributionContext,
  options: FactoryModuleLoaderOptions,
) {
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
          requires: factoryCapabilityNames,
        },
        loadDefinition: async () => def,
      });
    }
  } else {
    const manifest = validateDistroManifest(options.manifest ?? tanoWorkbenchDistroManifest);
    manifestVersion = manifest.version;
    const loaders = options.loaders ?? tanoFactoryModuleLoaders;
    const platform = resolveDistroPlatform(context.native, context.mobile);
    const resolved = resolveDistroModules(manifest, {
      platform,
      isFeatureEnabled: options.isFeatureEnabled ?? ((feature) => defaultIsFeatureEnabled(feature as never)),
    });
    registry.setGroupOrder([
      'shell',
      ...manifest.modules.map((entry) => entry.groupId ?? entry.id.replace(/^tano\./, '')),
    ]);
    for (const entry of resolved) {
      const loader = loaders[entry.id];
      if (!loader) continue;
      targets.set(entry.id, { entry, loadDefinition: loader });
    }
  }

  const active = new Map<string, ActiveFactoryModule>();
  let pending: Promise<void> = Promise.resolve();

  function serialize(task: () => Promise<void>) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }

  async function load(id: string) {
    const target = targets.get(id);
    if (!target) throw new Error('Unknown factory contribution module: ' + id);
    if (active.has(id)) return;

    const definition = await target.loadDefinition();
    const declaredRequires = (target.entry.requires ?? factoryCapabilityNames).map((name) => ({ name }));
    const conversation = id === 'tano.assistant' && options.conversation;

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
          ...(conversation && { provides: ['assistant.session', 'assistant.conversation'] }),
        },
        activate(ctx) {
          // Execute module create() inside the kernel activation scope.
          const contributions = definition.create(context);
          createdContributions = contributions;
          if (!contributions) return;

          if (conversation) conversation.provide(ctx, context.pinia);

          const points = (Object.keys(contributions) as ContributionPoint[]).filter(
            (point) => (contributions[point]?.length ?? 0) > 0,
          );
          // Resolve ONLY the point-scoped capability handles this module actually needs.
          // Undeclared points are rejected by the kernel's requires enforcement.
          const scopedHandles = points.map((point) => {
            const capName = FACTORY_CAPABILITY_NAMES[point];
            const handle = ctx.capability<ScopedContributionHandle<typeof point>>(capName);
            if (!handle || handle[scopedToken] !== true || handle.point !== point) {
              throw new Error(`Factory contribution capability is unavailable: ${id} (${capName})`);
            }
            return { point, handle };
          });

          const pointDisposers: Array<{ point: ContributionPoint; withdraw: () => Promise<void> }> = [];
          try {
            for (const { point, handle } of scopedHandles) {
              const items = contributions[point]!;
              const withdraw = handle.register(
                definition.id,
                items as never,
                { keepUnavailable: true },
              );
              pointDisposers.push({ point, withdraw });
            }
          } catch (error) {
            for (const entry of pointDisposers.reverse()) {
              void entry.withdraw().catch(() => {});
            }
            throw error;
          }

          let activateCleanup: (() => void | Promise<void>) | void;
          let disposed = false;
          const flushFileHandlers = async () => {
            for (const entry of pointDisposers) {
              if (entry.point === 'fileHandlers') {
                await entry.withdraw();
              }
            }
          };
          const withdrawAll = async () => {
            if (disposed) return;
            disposed = true;
            await flushFileHandlers();
            for (const entry of [...pointDisposers].reverse()) {
              if (entry.point !== 'fileHandlers') {
                await entry.withdraw();
              }
            }
            await activateCleanup?.();
          };

          active.set(id, { flushFileHandlers, withdrawAll });
          ctx.onDispose(async () => {
            try {
              await withdrawAll();
            } finally {
              active.delete(id);
            }
          });

          try {
            activateCleanup = definition.activate?.(context);
          } catch (error) {
            active.delete(id);
            for (const entry of [...pointDisposers].reverse()) {
              void entry.withdraw().catch(() => {});
            }
            throw error;
          }
        },
      });
    } catch (error) {
      if (createdContributions) {
        registry.rememberUnavailable({ id: definition.id, contributions: createdContributions });
      }
      throw error;
    }
  }

  async function unload(id: string) {
    if (!targets.has(id)) throw new Error('Unknown factory contribution module: ' + id);
    const entry = active.get(id);
    if (!entry) return;
    // Decline an unload on save failure before the kernel begins irreversible disposal.
    await entry.flushFileHandlers();
    await kernel.unload(id);
  }

  return {
    async start(signal?: AbortSignal) {
      for (const id of targets.keys()) {
        signal?.throwIfAborted();
        try {
          await serialize(() => load(id));
        } catch (error) {
          options.onError(id, error);
        }
      }
    },
    load: (id: string) => serialize(() => load(id)),
    unload: (id: string) => serialize(() => unload(id)),
    async stop() {
      for (const id of [...active.keys()].reverse()) await serialize(() => unload(id));
    },
    list: () => [...targets.keys()].map((id) => ({ id, active: active.has(id) })),
  };
}
