// SPDX-License-Identifier: Apache-2.0
import type {
  DistroManifestMetadata, DistroPlatform, DistroSuite,
} from '@tano.page/protocol/distro';
import { features, isFeatureEnabled } from '../../features';
import type { DistroModuleEntry } from './distro-manifest-schema';

export const MODULE_ID_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
export const PLATFORMS = new Set<DistroPlatform>(['desktop', 'web', 'mobile']);

export function assertFields(value: unknown, keys: readonly string[], label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error(`Invalid fields for ${label}`);
  }
}

function uniqueList<T extends string>(
  value: readonly T[], label: string, valid: (item: T) => boolean,
): readonly T[] {
  if (!Array.isArray(value) || new Set(value).size !== value.length ||
      [...value].some(item => typeof item !== 'string' || !valid(item as T))) {
    throw new Error(`Invalid or duplicate value in ${label}`);
  }
  return Object.freeze([...value]);
}

export function validateIds(value: readonly string[], label: string) {
  return uniqueList(value, label, item => MODULE_ID_RE.test(item));
}

export { validateActivationHints } from '@tano.page/protocol/distro';

export function validateCompositionMetadata(
  manifest: DistroManifestMetadata, entries: readonly DistroModuleEntry[],
): Pick<DistroManifestMetadata, 'seedModules' | 'suites'> {
  const modules = new Map(entries.map(entry => [entry.id, entry]));
  const seed = validateIds(manifest.seedModules === undefined ? [] : manifest.seedModules, 'seedModules');
  for (const id of seed) if (!modules.has(id)) throw new Error(`Unknown seed module ${id}`);
  const metadata = manifest.seedModules === undefined ? {} : { seedModules: seed };
  if (manifest.suites === undefined) return metadata;
  if (!Array.isArray(manifest.suites)) throw new Error('Expected an array of suites');
  const seen = new Set<string>();
  const suites = manifest.suites.map((suite: DistroSuite) => {
    const label = `suite ${suite?.id}`;
    assertFields(suite, ['id', 'name', 'description', 'icon', 'modules', 'platformModules', 'platforms', 'recommended'], label);
    if (typeof suite.id !== 'string' || !MODULE_ID_RE.test(suite.id) || seen.has(suite.id) ||
        typeof suite.name !== 'string' || !suite.name.trim() ||
        typeof suite.description !== 'string' || !suite.description.trim() ||
        (suite.icon !== undefined && (typeof suite.icon !== 'string' || !suite.icon.trim())) ||
        (suite.recommended !== undefined && typeof suite.recommended !== 'boolean')) {
      throw new Error(`Invalid or duplicate ${label}`);
    }
    seen.add(suite.id);
    const common = validateIds(suite.modules, label);
    const platforms = suite.platforms === undefined ? [...PLATFORMS] :
      uniqueList(suite.platforms, label, platform => PLATFORMS.has(platform));
    if (!platforms.length) throw new Error(`Empty platforms for ${label}`);
    const extra: Partial<Record<DistroPlatform, readonly string[]>> = {};
    if (suite.platformModules !== undefined) {
      assertFields(suite.platformModules, platforms, label);
    }
    for (const platform of platforms) {
      const group = suite.platformModules?.[platform];
      if (group !== undefined) extra[platform] = validateIds(group, label);
      const ids = validateIds([...common, ...(extra[platform] ?? [])], label);
      for (const id of ids) {
        const entry = modules.get(id);
        if (!entry || seed.includes(id) || (entry.platforms && !entry.platforms.includes(platform))) {
          throw new Error(`Unknown, seed or incompatible module ${id} in ${label} on ${platform}`);
        }
        const gate = entry.feature;
        if (gate && (manifest.features?.[gate]?.enabled === false ||
            !(Object.hasOwn(features, gate) ? isFeatureEnabled(gate as keyof typeof features)
              : manifest.features?.[gate]?.enabled === true))) {
          throw new Error(`Unavailable feature ${gate} for ${id} in ${label}`);
        }
      }
    }
    return Object.freeze({
      ...suite, modules: common,
      ...(suite.platforms && { platforms }),
      ...(suite.platformModules && { platformModules: Object.freeze(extra) }),
    });
  });
  return { ...metadata, suites: Object.freeze(suites) };
}
