// SPDX-License-Identifier: Apache-2.0
import { bundledObjectPlugins, type PluginManifest, type PluginPackage } from '@tano.page/protocol';
import { listDistroPluginV2Modules, onDefaultDistroChanged } from '../../kernel-host/factory/distro-manifest-schema';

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

function buildFactorySandboxedPluginCatalog(): PluginCatalogEntry[] {
  return listDistroPluginV2Modules()
    .filter((entry) => Boolean(entry.sandboxLoader?.pluginManifest))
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
