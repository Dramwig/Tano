// SPDX-License-Identifier: Apache-2.0
import { bundledObjectPlugins, type PluginManifest, type PluginPackage } from '@tano.page/protocol';
import type { InstalledObjectPlugin } from '../../stores/ports/workspace-plugins-port';
import { distroEntryExposure, findDistroSandboxModule, listDistroMarketplaceModules, onDefaultDistroChanged, type DistroManifest, type DistroResolutionEnv } from '../../kernel-host/factory/distro-manifest-schema';

/** Catalog metadata is separate from the portable plugin manifest. */
export interface PluginCatalogEntry {
  manifest: PluginManifest;
  category: { id: string; label: string };
  /** True when derived from a factory sandboxed entry in `tanoWorkbenchDistroManifest`. */
  factorySandboxed?: boolean;
  /** Bundled executable bytes can be installed without a network catalog. */
  package?: PluginPackage;
  /** Large offline integrations are loaded only when explicitly installed. */
  loadPackage?: () => Promise<PluginPackage>;
}

const categories: Record<string, PluginCatalogEntry['category']> = {
  research: { id: 'research', label: '学术研究' },
  reading: { id: 'reading', label: '阅读写作' },
};

/** Declarative object plugins shipped with Core (not sandboxed code modules). */
export const bundledObjectPluginCatalog: readonly PluginCatalogEntry[] = Object.freeze(
  bundledObjectPlugins.map((manifest) => ({
    manifest,
    category: categories[manifest.id] ?? { id: 'tools', label: '其他工具' },
  })),
);

function buildFactorySandboxedPluginCatalog(manifest?: DistroManifest, env?: DistroResolutionEnv): PluginCatalogEntry[] {
  return listDistroMarketplaceModules(manifest, env)
    .filter((entry) => entry.sandboxLoader?.format === 'plugin-v2' && entry.sandboxLoader.pluginManifest)
    .map((entry): PluginCatalogEntry => ({
      manifest: entry.sandboxLoader!.pluginManifest!,
      category: entry.sandboxLoader!.category ?? { id: 'tools', label: '其他工具' },
      factorySandboxed: true,
      loadPackage: async () => {
        const loaded = await entry.sandboxLoader!.load();
        if (!loaded.pluginPackage) {
          throw new Error(`出厂沙箱模块 ${entry.id} 未提供插件包`);
        }
        return loaded.pluginPackage;
      },
    }));
}

/** Factory support components have their own management surfaces. */
export function isUserFacingInstalledPlugin(item: InstalledObjectPlugin, manifest?: DistroManifest): boolean {
  if (!item.factory && !item.system && item.scope !== 'system') return true;
  const entry = findDistroSandboxModule(item.manifest.id, manifest);
  return entry !== undefined && distroEntryExposure(entry) === 'marketplace';
}

export function buildBundledPluginCatalog(manifest: DistroManifest, env?: DistroResolutionEnv): readonly PluginCatalogEntry[] {
  return [...buildFactorySandboxedPluginCatalog(manifest, env), ...bundledObjectPluginCatalog];
}

const factorySandboxedCatalogMutable: PluginCatalogEntry[] = [];
const bundledPluginCatalogMutable: PluginCatalogEntry[] = [];

function syncBundledPluginCatalog(): void {
  const factoryEntries = buildFactorySandboxedPluginCatalog();
  factorySandboxedCatalogMutable.splice(0, factorySandboxedCatalogMutable.length, ...factoryEntries);
  bundledPluginCatalogMutable.splice(
    0,
    bundledPluginCatalogMutable.length,
    ...factoryEntries,
    ...bundledObjectPluginCatalog,
  );
}

syncBundledPluginCatalog();
onDefaultDistroChanged(syncBundledPluginCatalog);

/**
 * Factory sandboxed Plugin V2 catalog entries derived directly from the active distro manifest.
 * Bundle payloads stay lazy inside each entry's `sandboxLoader`.
 */
export const factorySandboxedPluginCatalog: readonly PluginCatalogEntry[] = factorySandboxedCatalogMutable;

/** Combined bundled catalog derived from the distro manifest + declarative object plugins. */
export const bundledPluginCatalog: readonly PluginCatalogEntry[] = bundledPluginCatalogMutable;
