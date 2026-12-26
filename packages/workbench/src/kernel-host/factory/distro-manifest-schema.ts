// SPDX-License-Identifier: Apache-2.0
import { buildDependencyGraph, type ExecutionDomain, type ModuleOrigin } from '@tano.page/kernel';
import {
  INTENT_CONTRIBUTION_CAPABILITIES,
  SHELL_WORKBENCH_REGIONS_CAPABILITY,
} from '@tano.page/protocol/contributions';
import {
  WORKBENCH_API_VERSION,
  isCompatibleWorkbenchApi,
  type DistroDefaultLayout,
  type DistroActivationHints,
  type DistroSuite,
  type DistroFeatureDeclaration,
  type DistroManifestMetadata,
  type DistroNativeRequirements,
  type DistroProductIdentity,
} from '@tano.page/protocol/distro';
import { version } from '../../../package.json';
import { MODULE_ID_RE, PLATFORMS, validateActivationHints, validateCompositionMetadata } from './composition-schema';

export {
  INTENT_CONTRIBUTION_CAPABILITIES,
  SHELL_WORKBENCH_REGIONS_CAPABILITY,
  WORKBENCH_API_VERSION,
  isCompatibleWorkbenchApi,
  type DistroDefaultLayout,
  type DistroActivationHints,
  type DistroSuite,
  type DistroFeatureDeclaration,
  type DistroManifestMetadata,
  type DistroNativeRequirements,
  type DistroProductIdentity,
};
import type { FactoryContributionDefinition, WorkbenchContributions } from '../../shell/contributions/types';
import type { Component } from 'vue';
import {
  isValidDistroDigest,
  type DistroSandboxPackageFormat,
  type DistroSandboxPackageLoader,
} from './sandbox-loader';

export type {
  DistroSandboxPackageFormat,
  DistroSandboxPackageLoader,
  LoadedDistroSandboxPackage,
} from './sandbox-loader';

export const DISTRO_MANIFEST_VERSION = 1 as const;

export type DistroModuleExposure = 'marketplace' | 'builtin' | 'companion' | 'experimental';

const MODULE_EXPOSURES = new Set<DistroModuleExposure>(['marketplace', 'builtin', 'companion', 'experimental']);

export type DistroPlatform = 'desktop' | 'web' | 'mobile';

export type DistroCapabilityRequirement =
  | string
  | {
      readonly name: string;
      readonly optional?: boolean;
    };

export interface DistroModuleEntry {
  /** Kernel module ID, e.g. 'tano.plans', 'word-preview', or 'agent.chat'. */
  readonly id: string;
  /** Optional contribution group ID (defaults to id without leading 'tano.' prefix). */
  readonly groupId?: string;
  /** Optional human-readable module display name (defaults to Simplified Chinese). */
  readonly name?: string;
  /** Optional concise module description shown in Settings or Marketplace. */
  readonly description?: string;
  /** Optional version override; defaults to manifest.version. */
  readonly version?: string;
  /** Module origin; defaults to 'factory'. */
  readonly origin?: ModuleOrigin;
  /** Execution domain; defaults to 'trusted'. */
  readonly domain?: ExecutionDomain;
  /** Product visibility, independent of the execution domain. */
  readonly exposure?: DistroModuleExposure;
  /** Product host on whose settings page the module can be managed. */
  readonly hostModule?: string;
  /** Explicit numeric load order; defaults to declaration index. */
  readonly order?: number;
  /** Omitted entries follow the original critical startup path. */
  readonly activation?: 'critical' | 'after-first-paint' | 'on-demand';
  readonly activationHints?: DistroActivationHints;
  /** Factory-owned, static discovery data. Does not grant any capabilities. */
  readonly preview?:
    | {
        readonly tabId: string;
        readonly commandId: string;
        readonly headerId: string;
        readonly header: Component;
        readonly toolbar: Component;
      }
    | { readonly handlerId: string; readonly tabPrefix: string; readonly renderWhileLoading?: boolean };
  /** Restricts loading to matching platforms when provided. */
  readonly platforms?: readonly DistroPlatform[];
  /** When true, skips loading in online/cloud workspaces (`adapter.mode === 'web'`). */
  readonly localWorkspaceOnly?: boolean;
  /** Optional host feature-flag gate. */
  readonly feature?: string;
  /** Capability names required by this module (enforced by kernel requires). */
  readonly requires?: readonly DistroCapabilityRequirement[];
  /** Capability names provided by this module (enforced by kernel provides). */
  readonly provides?: readonly string[];
  /** Whether the module is enabled by default for fresh profiles; defaults to true. */
  readonly enabledByDefault?: boolean;
  /** Whether a load failure is tolerated without aborting boot (defaults to true). */
  readonly optional?: boolean;
  /** Lazy sandbox package loader (required when `domain === 'sandboxed'`, forbidden for `'trusted'`). */
  readonly sandboxLoader?: DistroSandboxPackageLoader;
}

export interface DistroManifest extends DistroManifestMetadata {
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
  /** True when the active workspace adapter is an online/cloud workspace (`adapter.mode === 'web'`). */
  readonly onlineWorkspace?: boolean;
  isFeatureEnabled?(feature: string): boolean;
}

/** Standard capability name (`<domain>.<noun>` or `tano.service.<moduleId>.<serviceName>`). */
export const CAPABILITY_NAME_RE = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/;
const ORIGINS = new Set<ModuleOrigin>(['factory', 'user', 'workspace', 'community']);
const DOMAINS = new Set<ExecutionDomain>(['trusted', 'sandboxed']);
const SANDBOX_FORMATS = new Set<DistroSandboxPackageFormat>(['plugin-v2', 'kernel-sandbox']);

export function normalizeDistroRequirement(
  req: DistroCapabilityRequirement,
): { readonly name: string; readonly optional?: boolean } {
  if (typeof req === 'string') return { name: req };
  return req.optional !== undefined ? { name: req.name, optional: req.optional } : { name: req.name };
}

export function distroEntryDomain(entry: Pick<DistroModuleEntry, 'domain'>): ExecutionDomain {
  return entry.domain ?? 'trusted';
}

export function distroEntryExposure(
  entry: Pick<DistroModuleEntry, 'domain' | 'exposure' | 'sandboxLoader'>,
): DistroModuleExposure {
  if (entry.exposure !== undefined) return entry.exposure;
  return distroEntryDomain(entry) === 'sandboxed' &&
    entry.sandboxLoader?.format === 'plugin-v2' && !entry.sandboxLoader.system
    ? 'marketplace'
    : 'builtin';
}

export function distroEntryEnabledByDefault(entry: Pick<DistroModuleEntry, 'enabledByDefault'>): boolean {
  return entry.enabledByDefault ?? true;
}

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

    if (entry.name !== undefined && (typeof entry.name !== 'string' || !entry.name.trim())) {
      throw new Error(`Invalid name for module ${entry.id}`);
    }
    if (entry.description !== undefined && (typeof entry.description !== 'string' || !entry.description.trim())) {
      throw new Error(`Invalid description for module ${entry.id}`);
    }
    if (entry.origin !== undefined && !ORIGINS.has(entry.origin)) {
      throw new Error(`Invalid origin for module ${entry.id}: ${String(entry.origin)}`);
    }
    if (entry.domain !== undefined && !DOMAINS.has(entry.domain)) {
      throw new Error(`Invalid domain for module ${entry.id}: ${String(entry.domain)}`);
    }
    const effectiveDomain: ExecutionDomain = entry.domain ?? 'trusted';
    if (entry.exposure !== undefined && !MODULE_EXPOSURES.has(entry.exposure)) {
      throw new Error('Invalid exposure for module ' + entry.id + ': ' + String(entry.exposure));
    }
    if (
      entry.hostModule !== undefined &&
      (typeof entry.hostModule !== 'string' || !MODULE_ID_RE.test(entry.hostModule) || entry.hostModule === entry.id)
    ) {
      throw new Error('Invalid hostModule for module ' + entry.id + ': ' + String(entry.hostModule));
    }

    if (entry.version !== undefined && (typeof entry.version !== 'string' || !entry.version.trim())) {
      throw new Error(`Invalid version for module ${entry.id}`);
    }
    if (entry.order !== undefined && (typeof entry.order !== 'number' || !Number.isFinite(entry.order))) {
      throw new Error(`Invalid order for module ${entry.id}`);
    }
    if (entry.activation !== undefined && !['critical', 'after-first-paint', 'on-demand'].includes(entry.activation)) {
      throw new Error('Invalid activation phase for ' + entry.id);
    }
    if (entry.preview !== undefined) {
      const preview = entry.preview;
      if (!preview || typeof preview !== 'object' ||
          ('tabId' in preview ? [preview.tabId, preview.commandId, preview.headerId]
            : [preview.handlerId, preview.tabPrefix]).some(value => typeof value !== 'string' || !value.trim())) {
        throw new Error('Invalid activation preview for ' + entry.id);
      }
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
    if (entry.localWorkspaceOnly !== undefined && typeof entry.localWorkspaceOnly !== 'boolean') {
      throw new Error(`Invalid localWorkspaceOnly for module ${entry.id}`);
    }
    if (entry.feature !== undefined && (typeof entry.feature !== 'string' || !entry.feature.trim())) {
      throw new Error(`Invalid feature flag for module ${entry.id}`);
    }
    if (entry.enabledByDefault !== undefined && typeof entry.enabledByDefault !== 'boolean') {
      throw new Error(`Invalid enabledByDefault for module ${entry.id}`);
    }

    let normalizedRequires: readonly DistroCapabilityRequirement[] | undefined;
    if (entry.requires !== undefined) {
      if (!Array.isArray(entry.requires)) {
        throw new Error(`Invalid requires for module ${entry.id}`);
      }
      const seenReq = new Set<string>();
      const list: DistroCapabilityRequirement[] = [];
      for (const raw of entry.requires) {
        if (typeof raw === 'string') {
          if (!raw.trim() || seenReq.has(raw)) {
            throw new Error(`Invalid requires for module ${entry.id}`);
          }
          seenReq.add(raw);
          list.push(raw);
        } else if (raw && typeof raw === 'object' && typeof raw.name === 'string' && raw.name.trim()) {
          if (raw.optional !== undefined && typeof raw.optional !== 'boolean') {
            throw new Error(`Invalid requires for module ${entry.id}`);
          }
          if (seenReq.has(raw.name)) {
            throw new Error(`Invalid requires for module ${entry.id}`);
          }
          seenReq.add(raw.name);
          list.push(
            Object.freeze(
              raw.optional !== undefined ? { name: raw.name, optional: raw.optional } : { name: raw.name },
            ),
          );
        } else {
          throw new Error(`Invalid requires for module ${entry.id}`);
        }
      }
      normalizedRequires = Object.freeze(list);
    }

    let normalizedProvides: readonly string[] | undefined;
    if (entry.provides !== undefined) {
      if (
        !Array.isArray(entry.provides) ||
        entry.provides.some(
          (name: unknown) => typeof name !== 'string' || !CAPABILITY_NAME_RE.test(name),
        ) ||
        new Set(entry.provides).size !== entry.provides.length
      ) {
        throw new Error(`Invalid provides for module ${entry.id}`);
      }
      normalizedProvides = Object.freeze([...entry.provides]);
    }

    if (effectiveDomain === 'trusted' && entry.sandboxLoader !== undefined) {
      throw new Error(`Trusted module ${entry.id} cannot declare sandboxLoader`);
    }
    if (effectiveDomain === 'sandboxed') {
      const loader = entry.sandboxLoader;
      if (
        !loader ||
        typeof loader !== 'object' ||
        !SANDBOX_FORMATS.has(loader.format) ||
        typeof loader.load !== 'function' ||
        typeof loader.lockedDigest !== 'function'
      ) {
        throw new Error(`Sandboxed module ${entry.id} must declare a valid sandboxLoader`);
      }
      if (loader.expectedDigest !== undefined && !isValidDistroDigest(loader.expectedDigest)) {
        throw new Error(`Invalid expectedDigest in sandboxLoader for module ${entry.id}`);
      }
    }

    const preview = entry.sandboxLoader?.pluginManifest;
    const hints = entry.activationHints !== undefined ? entry.activationHints :
      preview?.manifestVersion === 2 ? preview.activationHints : undefined;
    normalizedModules.push(
      Object.freeze({
        id: entry.id,
        ...(entry.groupId !== undefined && { groupId: entry.groupId }),
        ...(entry.name !== undefined && { name: entry.name }),
        ...(entry.description !== undefined && { description: entry.description }),
        ...(entry.version !== undefined && { version: entry.version }),
        ...(entry.origin !== undefined && { origin: entry.origin }),
        ...(entry.domain !== undefined && { domain: entry.domain }),
        ...(entry.exposure !== undefined && { exposure: entry.exposure }),
        ...(entry.hostModule !== undefined && { hostModule: entry.hostModule }),
        ...(entry.preview && { preview: Object.freeze({ ...entry.preview }) }),
        ...(entry.activation !== undefined && { activation: entry.activation }),
        ...(hints !== undefined && { activationHints: validateActivationHints(hints, entry.id) }),
        ...(entry.order !== undefined && { order: entry.order }),
        ...(entry.platforms !== undefined && { platforms: Object.freeze([...entry.platforms]) }),
        ...(entry.localWorkspaceOnly !== undefined && { localWorkspaceOnly: entry.localWorkspaceOnly }),
        ...(entry.feature !== undefined && { feature: entry.feature }),
        ...(normalizedRequires !== undefined && { requires: normalizedRequires }),
        ...(normalizedProvides !== undefined && { provides: normalizedProvides }),
        ...(entry.enabledByDefault !== undefined && { enabledByDefault: entry.enabledByDefault }),
        ...(entry.optional !== undefined && { optional: entry.optional }),
        ...(entry.sandboxLoader !== undefined && { sandboxLoader: entry.sandboxLoader }),
      }),
    );
  }

  for (const { id, hostModule } of normalizedModules) {
    if (hostModule !== undefined && !seenModules.has(hostModule) && !shellIds.has(hostModule)) {
      throw new Error('Unknown hostModule for module ' + id + ': ' + hostModule);
    }
  }

  const graph = buildDependencyGraph(
    normalizedModules.map((entry) => ({
      id: entry.id,
      domain: entry.domain ?? 'trusted',
      requires: (entry.requires ?? []).map(normalizeDistroRequirement),
      provides: entry.provides,
    })),
  );
  if (graph.duplicateProviders.length > 0) {
    const conflict = graph.duplicateProviders[0];
    throw new Error(
      `Duplicate capability provider in distribution ${manifest.id}: "${conflict.capability}" provided by ${conflict.providers.join(', ')}`,
    );
  }
  if (graph.cycles.length > 0) {
    const cycle = graph.cycles[0];
    throw new Error(
      `Blocking dependency cycle in distribution ${manifest.id}: ${cycle.path}`,
    );
  }

  if (manifest.workbenchApi !== undefined && !isCompatibleWorkbenchApi(manifest.workbenchApi)) {
    throw new Error(
      `Incompatible workbenchApi "${manifest.workbenchApi}" in distribution ${manifest.id} (host provides ${WORKBENCH_API_VERSION})`,
    );
  }

  return Object.freeze({
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    shell: Object.freeze([...manifest.shell]),
    modules: Object.freeze(normalizedModules),
    ...validateCompositionMetadata(manifest, normalizedModules),
    ...(manifest.product !== undefined && { product: Object.freeze({ ...manifest.product }) }),
    ...(manifest.workbenchApi !== undefined && { workbenchApi: manifest.workbenchApi }),
    ...(manifest.rootView !== undefined && { rootView: manifest.rootView }),
    ...(manifest.defaultLayout !== undefined && {
      defaultLayout: Object.freeze({ ...manifest.defaultLayout }),
    }),
    ...(manifest.features !== undefined && { features: Object.freeze({ ...manifest.features }) }),
    ...(manifest.native !== undefined && { native: Object.freeze({ ...manifest.native }) }),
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
      if (entry.localWorkspaceOnly && env.onlineWorkspace) return false;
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

export const FACTORY_CAPABILITY_NAMES = {
  views: INTENT_CONTRIBUTION_CAPABILITIES.views,
  navigation: INTENT_CONTRIBUTION_CAPABILITIES.navigation,
  status: INTENT_CONTRIBUTION_CAPABILITIES.status,
  fileHandlers: 'workbench.factory.file-handlers',
  resources: 'workbench.resources',
  buffers: 'workbench.buffers',
  viewStatusItems: 'workbench.view-status',
  viewActionItems: 'workbench.view-actions',
  agentTools: 'workbench.agent-tools',
  commands: 'workbench.factory.commands',
  commandSources: 'workbench.factory.command-sources',
  settingsPages: 'workbench.factory.settings-pages',
  settingSections: 'workbench.factory.setting-sections',
  settings: 'workbench.factory.settings',
  regions: 'workbench.factory.regions',
  services: 'workbench.factory.services',
  uiTreeProviders: 'workbench.factory.ui-tree',
} as const satisfies Record<keyof WorkbenchContributions, string>;

export function resolveDistroPlatform(native: boolean, mobile: boolean): DistroPlatform {
  if (mobile) return 'mobile';
  return native ? 'desktop' : 'web';
}

/**
 * Workspace-less base distribution manifest (L0 + L1 only, ADR 0003 D1/W3/D11):
 * root manifest with zero file-workspace or document modules.
 */
export const tanoBaseDistroManifest: DistroManifest = validateDistroManifest({
  manifestVersion: DISTRO_MANIFEST_VERSION,
  id: 'tano.base-workbench',
  name: 'Tano Base Workbench (Workspace-less)',
  version,
  shell: ['tano.workbench'],
  modules: [],
});

export type FactoryModuleLoaders = Readonly<
  Record<string, () => Promise<FactoryContributionDefinition>>
>;

export interface RegisteredDefaultDistro {
  manifest: DistroManifest;
  moduleLoaders: FactoryModuleLoaders;
  resolveManifest?: () => DistroManifest;
}

let registeredDefaultDistro: RegisteredDefaultDistro | undefined;
const defaultDistroListeners = new Set<() => void>();

export function onDefaultDistroChanged(listener: () => void): () => void {
  defaultDistroListeners.add(listener);
  return () => {
    defaultDistroListeners.delete(listener);
  };
}

export function registerDefaultDistro(distro: RegisteredDefaultDistro): void {
  registeredDefaultDistro = distro;
  for (const listener of defaultDistroListeners) {
    listener();
  }
}

export function getDefaultDistroManifest(): DistroManifest {
  return registeredDefaultDistro?.manifest ?? tanoBaseDistroManifest;
}

export function getDefaultFactoryModuleLoaders(): FactoryModuleLoaders {
  return registeredDefaultDistro?.moduleLoaders ?? {};
}

export function resolveDefaultDistroManifest(): DistroManifest {
  return registeredDefaultDistro?.resolveManifest
    ? registeredDefaultDistro.resolveManifest()
    : getDefaultDistroManifest();
}

/** Returns all factory sandboxed entries declared in the distribution manifest. */
export function listDistroSandboxModules(
  manifest: DistroManifest = getDefaultDistroManifest(),
  env?: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  const entries = env
    ? manifest.modules.filter((entry) => {
        if (entry.platforms && !entry.platforms.includes(env.platform)) return false;
        if (entry.localWorkspaceOnly && env.onlineWorkspace) return false;
        if (entry.feature && env.isFeatureEnabled && !env.isFeatureEnabled(entry.feature)) return false;
        return true;
      })
    : manifest.modules;
  return entries.filter((entry) => distroEntryDomain(entry) === 'sandboxed');
}

export function listDistroMarketplaceModules(
  manifest?: DistroManifest,
  env?: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  return listDistroSandboxModules(manifest, env).filter(
    (entry) => distroEntryExposure(entry) === 'marketplace',
  );
}

export function listDistroBuiltinSandboxModules(
  manifest?: DistroManifest,
  env?: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  return listDistroSandboxModules(manifest, env).filter(
    (entry) => distroEntryExposure(entry) === 'builtin',
  );
}

export function listDistroCompanionModules(
  manifest?: DistroManifest,
  hostModuleId?: string,
  env?: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  return listDistroSandboxModules(manifest, env).filter(
    (entry) => distroEntryExposure(entry) === 'companion' &&
      (hostModuleId === undefined || entry.hostModule === hostModuleId),
  );
}

export function listDistroExperimentalModules(
  manifest?: DistroManifest,
  env?: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  return listDistroSandboxModules(manifest, env).filter(
    (entry) => distroEntryExposure(entry) === 'experimental',
  );
}

/** Returns all factory trusted entries declared in the distribution manifest. */
export function listDistroTrustedModules(
  manifest: DistroManifest = getDefaultDistroManifest(),
  env?: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  const entries = env
    ? manifest.modules.filter((entry) => {
        if (entry.platforms && !entry.platforms.includes(env.platform)) return false;
        if (entry.localWorkspaceOnly && env.onlineWorkspace) return false;
        if (entry.feature && env.isFeatureEnabled && !env.isFeatureEnabled(entry.feature)) return false;
        return true;
      })
    : manifest.modules;
  return entries.filter((entry) => distroEntryDomain(entry) === 'trusted');
}

/** Returns factory sandboxed Plugin V2 entries (e.g. word-preview, presentation-preview, excalidraw). */
export function listDistroPluginV2Modules(
  manifest: DistroManifest = getDefaultDistroManifest(),
  env?: DistroResolutionEnv,
): readonly DistroModuleEntry[] {
  return listDistroSandboxModules(manifest, env).filter(
    (entry) => entry.sandboxLoader?.format === 'plugin-v2',
  );
}

/** Returns IDs of system factory sandboxed plugins (default enabled, toggleable, cannot uninstall). */
export function listDistroSystemPluginIds(
  manifest: DistroManifest = getDefaultDistroManifest(),
): readonly string[] {
  return listDistroPluginV2Modules(manifest)
    .filter((entry) => Boolean(entry.sandboxLoader?.system))
    .map((entry) => entry.id);
}

/** Finds a factory sandboxed entry by module ID. */
export function findDistroSandboxModule(
  id: string,
  manifest: DistroManifest = getDefaultDistroManifest(),
): DistroModuleEntry | undefined {
  return manifest.modules.find(
    (entry) => entry.id === id && distroEntryDomain(entry) === 'sandboxed',
  );
}
