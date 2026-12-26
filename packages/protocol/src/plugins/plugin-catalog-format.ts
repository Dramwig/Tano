// SPDX-License-Identifier: Apache-2.0
import { checkPluginCompatibility, type PluginHostEnvironment } from './plugin-compat';
import { pluginRecord, pluginText } from './extensions';
import { parsePluginIconBackground } from './plugins';
import {
  comparePluginVersions, parsePluginCatalog as parseBaseCatalog, pluginCatalogHttps, pluginCatalogLimit,
  type PluginCatalogRelease as BaseRelease, type PluginReleaseCatalog as BaseCatalog,
} from './plugin-catalog';

export { assertPluginCatalogTransition, comparePluginVersions, pluginCatalogHttps, pluginCatalogLimit } from './plugin-catalog';
export type { PluginPublisher } from './plugin-catalog';

export interface PluginCatalogTaxonomyItem { id: string; label: string }
export interface PluginCatalogRelease extends BaseRelease {
  category?: string;
  tags?: string[];
  keywords?: string[];
  readme?: string;
  icon?: string;
  iconDark?: string;
  iconBackground?: string;
}
export interface PluginReleaseCatalog extends BaseCatalog {
  description?: string;
  categories?: PluginCatalogTaxonomyItem[];
  labels?: PluginCatalogTaxonomyItem[];
  releases: PluginCatalogRelease[];
}

const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value);
function taxonomy(value: unknown, limit: number): PluginCatalogTaxonomyItem[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error('插件目录分类或标签超出限制');
  const ids = new Set<string>();
  return value.map(item => {
    if (!pluginRecord(item) || Object.keys(item).some(key => key !== 'id' && key !== 'label') ||
      !identifier(item.id) || !pluginText(item.label, 60) || ids.has(item.id)) {
      throw new Error('插件目录分类或标签无效或重复');
    }
    ids.add(item.id);
    return { id: item.id, label: item.label };
  });
}

function searchTerms(value: unknown, limit: number, validate: (item: unknown) => item is string): string[] {
  if (!Array.isArray(value) || value.length > limit || !value.every(validate)) {
    throw new Error('插件目录标签或关键词无效');
  }
  return [...value];
}

export function resolvePluginCatalogIcon(icon: string, indexUrl: string): string {
  const index = new URL(pluginCatalogHttps(indexUrl));
  const path = validateCatalogIcon(icon);
  const resolved = new URL(path, index);
  if (!path.startsWith('https://') && resolved.origin !== index.origin) throw new Error('插件目录图标地址无效');
  return resolved.href;
}

function validateCatalogIcon(value: unknown): string {
  if (!pluginText(value, 2048) || /[\\#\s]/u.test(value)) throw new Error('插件目录图标地址无效');
  if (/^https:\/\//i.test(value)) return pluginCatalogHttps(value);
  if (!/^(?!\/\/)[^:?#]+$/.test(value)) throw new Error('插件目录图标地址无效');
  return value;
}

const standardCategories = new Set(['appearance', 'reading', 'research', 'tools']);

function parseReleaseMetadata(
  { category, readme, tags, keywords, icon, iconDark, iconBackground }: Record<string, unknown>,
  categories: ReadonlySet<string>,
) {
  if (category !== undefined && (!identifier(category) || !categories.has(category))) {
    throw new Error('插件发布版本分类无效');
  }
  if (readme !== undefined && (typeof readme !== 'string' || readme.length > 32768 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(readme))) throw new Error('插件目录 README 无效');
  return {
    ...(category !== undefined && { category }),
    ...(tags !== undefined && { tags: searchTerms(tags, 12, identifier) }),
    ...(keywords !== undefined && { keywords: searchTerms(keywords, 20, value => pluginText(value, 60)) }),
    ...(readme !== undefined && { readme }),
    ...(icon !== undefined && { icon: validateCatalogIcon(icon) }),
    ...(iconDark !== undefined && { iconDark: validateCatalogIcon(iconDark) }),
    ...(iconBackground !== undefined && { iconBackground: parsePluginIconBackground(iconBackground) }),
  };
}

/** Catalog clients add optional display metadata to the strict Format 1 release envelope. */
export function parsePluginCatalog(content: string): PluginReleaseCatalog {
  if (new TextEncoder().encode(content).length > pluginCatalogLimit) throw new Error('插件目录不能超过 4 MiB');
  const value: unknown = JSON.parse(content);
  if (!pluginRecord(value) || !Array.isArray(value.releases) || value.releases.length > 1000) {
    throw new Error('插件目录格式或容量无效');
  }
  const { description, categories: rawCategories, labels: rawLabels, releases, ...base } = value;
  if (description !== undefined && !pluginText(description, 300)) throw new Error('插件目录简介无效');
  const categories = rawCategories === undefined ? undefined : taxonomy(rawCategories, 50);
  const labels = rawLabels === undefined ? undefined : taxonomy(rawLabels, 100);
  const allowedCategories = new Set([...standardCategories, ...(categories ?? []).map(item => item.id)]);
  const entries = releases.map((item: unknown) => {
    if (!pluginRecord(item)) throw new Error('插件发布版本无效');
    const { category, tags, keywords, readme, icon, iconDark, iconBackground, ...release } = item;
    return { release, metadata: parseReleaseMetadata({ category, tags, keywords, readme, icon, iconDark, iconBackground }, allowedCategories) };
  });
  const parsed = parseBaseCatalog(JSON.stringify({ ...base, releases: entries.map(item => item.release) }));
  return {
    ...parsed,
    ...(description !== undefined && { description }),
    ...(categories !== undefined && { categories }),
    ...(labels !== undefined && { labels }),
    releases: parsed.releases.map((release, index) => ({ ...release, ...entries[index]!.metadata })),
  };
}

/** Selects an installable version from releases for a single plugin in one source. */
export function resolveRecommendedCatalogRelease(releases: readonly PluginCatalogRelease[], hostEnv: PluginHostEnvironment) {
  const allVersions = [...releases].sort((a, b) => comparePluginVersions(b.manifest.version, a.manifest.version));
  const published = allVersions.filter(release => release.status === 'published');
  const recommended = published.find(release => checkPluginCompatibility(release.manifest, hostEnv).compatible);
  return { recommended, latestPublished: published[0], compatible: recommended !== undefined, allVersions };
}
