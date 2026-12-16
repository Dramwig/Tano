// SPDX-License-Identifier: Apache-2.0
import { isFeatureEnabled } from '../../features';
import {
  getDefaultDistroManifest,
  getDefaultFactoryModuleLoaders,
  resolveDistroModules,
  resolveDistroPlatform,
  type DistroManifest,
} from '../../kernel-host/factory/distro-manifest-schema';
import type { WorkbenchContributionRegistry } from './registry';
import { shellContribution } from './shell-contribution';
import type { FactoryContributionContext } from './types';

const bootstrapped = new WeakMap<WorkbenchContributionRegistry, Promise<void>>();

/**
 * Embedded/test fallback used only when `App.vue` is mounted outside a kernel host
 * (e.g. cloud web/mobile entry points or bare component unit tests where
 * `contributionLoading !== 'kernel'`). Desktop and browser client boots always load
 * factory modules through `@tano.page/kernel` via `bootKernelWorkbench` / `bootCloudDesktopKernel`.
 */
export function registerFactoryContributions(
  registry: WorkbenchContributionRegistry,
  context: FactoryContributionContext,
  manifest: DistroManifest = getDefaultDistroManifest(),
): Promise<void> {
  const existing = bootstrapped.get(registry);
  if (existing) return existing;

  registry.setGroupOrder([
    shellContribution.id,
    ...manifest.modules.map((entry) => entry.groupId ?? entry.id.replace(/^tano\./, '')),
  ]);
  const shellItems = shellContribution.create(context);
  if (shellItems) {
    let cleanup: (() => void | Promise<void>) | void;
    registry.register({ id: shellContribution.id, contributions: shellItems, onDispose: () => cleanup?.() });
    cleanup = shellContribution.activate?.(context);
  }

  const platform = resolveDistroPlatform(context.native, context.mobile);
  const resolved = resolveDistroModules(manifest, {
    platform,
    onlineWorkspace: Boolean(context.store?.isWeb),
    isFeatureEnabled: (feature) => isFeatureEnabled(feature as never),
  });

  const task = (async () => {
    for (const entry of resolved) {
      const load = getDefaultFactoryModuleLoaders()[entry.id];
      if (!load) continue;
      const group = await load();
      const contributions = group.create(context);
      if (!contributions) continue;
      let cleanup: (() => void | Promise<void>) | void;
      registry.register({ id: group.id, contributions, onDispose: () => cleanup?.() });
      cleanup = group.activate?.(context);
    }
  })();
  bootstrapped.set(registry, task);
  return task;
}
