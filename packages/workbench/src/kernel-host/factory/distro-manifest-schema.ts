// SPDX-License-Identifier: Apache-2.0
import type { ModuleOrigin } from '@tano/kernel';

export const DISTRO_MANIFEST_VERSION = 1 as const;

export type DistroPlatform = 'desktop' | 'web' | 'mobile';

export interface DistroModuleEntry {
  /** Kernel module ID, e.g. 'tano.plans' or 'hello.toolbar'. */
  readonly id: string;
  /** Optional contribution group ID (defaults to id without leading 'tano.' prefix). */
  readonly groupId?: string;
  /** Optional version override; defaults to manifest.version. */
  readonly version?: string;
  /** Module origin; defaults to 'factory'. */
  readonly origin?: ModuleOrigin;
  /** Explicit numeric load order; defaults to declaration index. */
  readonly order?: number;
  /** Restricts loading to matching platforms when provided. */
  readonly platforms?: readonly DistroPlatform[];
  /** Optional host feature-flag gate. */
  readonly feature?: string;
  /** Capability names required by this module (enforced by kernel requires). */
  readonly requires?: readonly string[];
  /** Whether a load failure is tolerated without aborting boot (defaults to true). */
  readonly optional?: boolean;
}

export interface DistroManifest {
  readonly manifestVersion: typeof DISTRO_MANIFEST_VERSION;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  /** Protected host/shell module IDs that cannot be unloaded. */
  readonly shell: readonly string[];
  /** Ordered factory modules delivered by this distribution. */
  readonly modules: readonly DistroModuleEntry[];
}

export interface DistroResolutionEnv {
  readonly platform: DistroPlatform;
  isFeatureEnabled?(feature: string): boolean;
}

const MODULE_ID_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const PLATFORMS = new Set<DistroPlatform>(['desktop', 'web', 'mobile']);
const ORIGINS = new Set<ModuleOrigin>(['factory', 'user', 'workspace', 'community']);

export function validateDistroManifest(manifest: DistroManifest): DistroManifest {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Missing distribution manifest');
  }
  if (manifest.manifestVersion !== DISTRO_MANIFEST_VERSION) {
    throw new Error(`Unsupported distribution manifestVersion: ${String(manifest.manifestVersion)}`);
  }
  if (typeof manifest.id !== 'string' || !MODULE_ID_RE.test(manifest.id)) {
    throw new Error(`Invalid distribution id: ${String(manifest.id)}`);
  }
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new Error(`Missing distribution name for ${manifest.id}`);
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error(`Missing distribution version for ${manifest.id}`);
  }
  if (!Array.isArray(manifest.shell) || manifest.shell.length === 0) {
    throw new Error(`Distribution ${manifest.id} must declare at least one shell module`);
  }
  const shellIds = new Set<string>();
  for (const shellId of manifest.shell) {
    if (typeof shellId !== 'string' || !MODULE_ID_RE.test(shellId) || shellIds.has(shellId)) {
      throw new Error(`Invalid or duplicate shell module id: ${String(shellId)}`);
    }
    shellIds.add(shellId);
  }
  if (!Array.isArray(manifest.modules)) {
    throw new Error(`Distribution ${manifest.id} must declare a modules array`);
  }

  const seenModules = new Set<string>();
  const normalizedModules: DistroModuleEntry[] = [];
  for (const entry of manifest.modules) {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Invalid module entry in distribution ${manifest.id}`);
    }
    if (typeof entry.id !== 'string' || !MODULE_ID_RE.test(entry.id)) {
      throw new Error(`Invalid module id in distribution ${manifest.id}: ${String(entry.id)}`);
    }
    if (shellIds.has(entry.id)) {
      throw new Error(`Module ${entry.id} cannot appear in both shell and modules`);
    }
    if (seenModules.has(entry.id)) {
      throw new Error(`Duplicate module id in distribution ${manifest.id}: ${entry.id}`);
    }
    seenModules.add(entry.id);

    if (entry.origin !== undefined && !ORIGINS.has(entry.origin)) {
      throw new Error(`Invalid origin for module ${entry.id}: ${String(entry.origin)}`);
    }
    if (entry.version !== undefined && (typeof entry.version !== 'string' || !entry.version.trim())) {
      throw new Error(`Invalid version for module ${entry.id}`);
    }
    if (entry.order !== undefined && (typeof entry.order !== 'number' || !Number.isFinite(entry.order))) {
      throw new Error(`Invalid order for module ${entry.id}`);
    }
    if (entry.platforms !== undefined) {
      if (!Array.isArray(entry.platforms) || entry.platforms.length === 0) {
        throw new Error(`Invalid platforms for module ${entry.id}`);
      }
      for (const platform of entry.platforms) {
        if (!PLATFORMS.has(platform)) {
          throw new Error(`Invalid platform "${String(platform)}" for module ${entry.id}`);
        }
      }
    }
    if (entry.feature !== undefined && (typeof entry.feature !== 'string' || !entry.feature.trim())) {
      throw new Error(`Invalid feature flag for module ${entry.id}`);
    }
    if (entry.requires !== undefined) {
      if (
        !Array.isArray(entry.requires) ||
        entry.requires.some((name: unknown) => typeof name !== 'string' || !name.trim()) ||
        new Set(entry.requires).size !== entry.requires.length
      ) {
        throw new Error(`Invalid requires for module ${entry.id}`);
      }
    }

    normalizedModules.push(
      Object.freeze({
        id: entry.id,
        ...(entry.groupId !== undefined && { groupId: entry.groupId }),
        ...(entry.version !== undefined && { version: entry.version }),
        ...(entry.origin !== undefined && { origin: entry.origin }),
        ...(entry.order !== undefined && { order: entry.order }),
        ...(entry.platforms !== undefined && { platforms: Object.freeze([...entry.platforms]) }),
        ...(entry.feature !== undefined && { feature: entry.feature }),
        ...(entry.requires !== undefined && { requires: Object.freeze([...entry.requires]) }),
        ...(entry.optional !== undefined && { optional: entry.optional }),
      }),
    );
  }

  return Object.freeze({
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    shell: Object.freeze([...manifest.shell]),
    modules: Object.freeze(normalizedModules),
  });
}

export function resolveDistroModules(
  manifest: DistroManifest,
  env: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  const validated = validateDistroManifest(manifest);
  return validated.modules
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      if (entry.platforms && !entry.platforms.includes(env.platform)) return false;
      if (entry.feature && env.isFeatureEnabled && !env.isFeatureEnabled(entry.feature)) return false;
      return true;
    })
    .sort((left, right) => {
      const leftOrder = left.entry.order ?? left.index;
      const rightOrder = right.entry.order ?? right.index;
      return leftOrder !== rightOrder ? leftOrder - rightOrder : left.index - right.index;
    })
    .map(({ entry }) => entry);
}
