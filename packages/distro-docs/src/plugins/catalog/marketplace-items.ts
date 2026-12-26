// SPDX-License-Identifier: Apache-2.0
import {
  canonicalPluginJson, checkPluginCompatibility, type PluginHostEnvironment, type PluginManifest,
} from '@tano.page/protocol';
import {
  comparePluginVersions, resolveRecommendedCatalogRelease, resolvePluginCatalogIcon, type PluginCatalogRelease, type PluginPublisher,
} from '@tano.page/protocol/plugin-catalog';
import type { LoadedPluginCatalogSource, PluginCatalogSource } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import type { PluginCatalogEntry } from '@tano.page/workbench/plugins/catalog/plugin-catalog';
import { factorySandboxPluginIds } from '@tano.page/workbench/plugins/system';
import { retiredSystemPlugin, type InstalledObjectPlugin } from '@tano.page/workbench/plugins/workspace-plugins';

interface MarketplaceRemote {
  source: PluginCatalogSource;
  release: PluginCatalogRelease;
  recommended?: PluginCatalogRelease;
  versions: readonly PluginCatalogRelease[];
  publisher?: PluginPublisher;
}

export interface MarketplaceItem {
  key: string;
  manifest: PluginManifest;
  category: PluginCatalogEntry['category'];
  tags: PluginCatalogEntry['category'][];
  keywords: readonly string[];
  installed?: InstalledObjectPlugin;
  enabled: boolean;
  installedVersion?: string;
  updateAvailable?: string;
  compatible: boolean;
  withdrawn: boolean;
  updatedAt?: string;
  icon?: string;
  iconDark?: string;
  iconBackground?: string;
  factory?: boolean;
  remote?: MarketplaceRemote;
}

export const marketplaceCategories: Readonly<Record<string, string>> = {
  tools: '其他工具', reading: '阅读写作', research: '学术研究', appearance: '外观',
};

export function sameCatalogRelease(item: InstalledObjectPlugin | undefined, release: PluginCatalogRelease): boolean {
  if (!item) return false;
  if (item.rule?.integrity) return item.rule.integrity === release.integrity;
  return release.manifest.manifestVersion === 1 && canonicalPluginJson(item.manifest) === canonicalPluginJson(release.manifest);
}

export function buildMarketplaceItems(
  bundled: readonly PluginCatalogEntry[],
  catalogs: readonly LoadedPluginCatalogSource[],
  installed: readonly InstalledObjectPlugin[],
  env: PluginHostEnvironment,
): MarketplaceItem[] {
  const installedById = new Map(installed.map(item => [item.manifest.id, item]));
  const items: MarketplaceItem[] = bundled
    .filter(entry => !retiredSystemPlugin(entry.manifest.id))
    .map(entry => {
      const existing = installedById.get(entry.manifest.id);
      const local = existing?.factory && !existing.enabled ? undefined : existing;
      return {
        key: 'bundled:' + entry.manifest.id, manifest: entry.manifest, category: entry.category,
        tags: [], keywords: [], installed: local, enabled: Boolean(local?.enabled),
        installedVersion: local?.manifest.version, factory: entry.factorySandboxed,
        iconBackground: entry.manifest.iconBackground,
        compatible: checkPluginCompatibility(entry.manifest, env).compatible, withdrawn: false,
      };
    });

  for (const { source, catalog } of catalogs) {
    if (!source.enabled || !catalog) continue;
    const groups = new Map<string, PluginCatalogRelease[]>();
    for (const release of catalog.releases) {
      const id = release.manifest.id;
      if (retiredSystemPlugin(id) || factorySandboxPluginIds.includes(id)) continue;
      const versions = groups.get(id) ?? [];
      versions.push(release);
      groups.set(id, versions);
    }
    const categoryLabels = new Map(catalog.categories?.map(entry => [entry.id, entry.label]));
    const tagLabels = new Map(catalog.labels?.map(entry => [entry.id, entry.label]));
    const publishers = new Map(catalog.publishers.map(entry => [entry.id, entry]));
    for (const [id, releases] of groups) {
      const { recommended, latestPublished, allVersions } = resolveRecommendedCatalogRelease(releases, env);
      const release = recommended ?? latestPublished ?? allVersions[0]!;
      const category = release.category ?? 'tools';
      const local = installedById.get(id);
      // Pin the local version to this source by digest (or by declarative manifest).
      const fromSource = allVersions.some(version => sameCatalogRelease(local, version)) ? local : undefined;
      const version = fromSource?.manifest.version;
      let icon: string | undefined;
      let iconDark: string | undefined;
      if (release.icon) {
        try { icon = resolvePluginCatalogIcon(release.icon, source.url); } catch { /* Optional metadata. */ }
      }
      if (release.iconDark) {
        try { iconDark = resolvePluginCatalogIcon(release.iconDark, source.url); } catch { /* Optional metadata. */ }
      }
      items.push({
        key: source.id + ':' + id, manifest: release.manifest, icon, iconDark,
        iconBackground: release.iconBackground ?? release.manifest.iconBackground,
        category: { id: category, label: categoryLabels.get(category) ?? marketplaceCategories[category] ?? category },
        tags: release.tags?.map(tag => ({ id: tag, label: tagLabels.get(tag) ?? tag })) ?? [],
        keywords: release.keywords ?? [],
        installed: fromSource, enabled: Boolean(fromSource?.enabled), installedVersion: version,
        updateAvailable: version && recommended && comparePluginVersions(recommended.manifest.version, version) > 0
          ? recommended.manifest.version : undefined,
        compatible: checkPluginCompatibility(release.manifest, env).compatible,
        withdrawn: release.status === 'withdrawn', updatedAt: latestPublished?.publishedAt ?? release.publishedAt,
        remote: { source, release, recommended, versions: allVersions, publisher: publishers.get(release.publisher) },
      });
    }
  }
  return items;
}

function searchable(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

export function matchesMarketplaceItem(item: MarketplaceItem, query: string): boolean {
  const manifest = item.manifest;
  const fields = searchable([
    manifest.name, manifest.id, manifest.description, item.category.id, item.category.label,
    item.remote?.publisher?.name, item.remote?.source.label, ...item.keywords,
    ...item.tags.flatMap(tag => [tag.id, tag.label]),
    ...manifest.objectTypes.flatMap(type => [type.label, type.type]),
    ...manifest.relationTypes.flatMap(type => [type.label, type.type]),
  ].join(' '));
  return searchable(query.trim()).split(/\s+/u).every(term => fields.includes(term));
}

export type MarketplaceSort = 'recommended' | 'recent' | 'name';
export function sortMarketplaceItems(items: MarketplaceItem[], order: MarketplaceSort, locale: string): MarketplaceItem[] {
  if (order === 'name') return items.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, locale));
  if (order === 'recent') return items.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  return items.sort((a, b) => Number(a.withdrawn || !a.compatible) - Number(b.withdrawn || !b.compatible));
}
