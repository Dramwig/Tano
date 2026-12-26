// SPDX-License-Identifier: Apache-2.0
import type { CompositionSelection } from '@tano.page/protocol/distro';
import { assertFields, MODULE_ID_RE, validateIds } from './composition-schema';
import {
  distroEntryEnabledByDefault, normalizeDistroRequirement, resolveDistroModules, validateDistroManifest,
  type DistroManifest, type DistroResolutionEnv,
} from './distro-manifest-schema';
import type { DistroOverlay } from './distro-overlay';

export type { CompositionSelection };

export function parseCompositionSelection(input: unknown, distroId: string): CompositionSelection {
  const raw = (typeof input === 'string' ? JSON.parse(input) : input) as CompositionSelection;
  assertFields(raw, ['version', 'distroId', 'suites', 'modules', 'home'], 'composition');
  if (raw.version !== 1 || raw.distroId !== distroId || !MODULE_ID_RE.test(distroId)) {
    throw new Error('Unsupported composition version or distribution');
  }
  // A portable home is a route identifier, never a URL, path, query or session payload.
  if (raw.home !== undefined && (typeof raw.home !== 'string' ||
      !/^(?:view:)?[a-z][a-z0-9.-]*$/.test(raw.home))) throw new Error('Invalid composition home');
  const suites = validateIds(raw.suites, 'composition suites');
  if (!raw.modules || typeof raw.modules !== 'object' || Array.isArray(raw.modules) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(raw.modules))) {
    throw new Error('Invalid module selections');
  }
  const entries = Object.entries(raw.modules);
  for (const [id, value] of entries) {
    if (!MODULE_ID_RE.test(id) || typeof value !== 'boolean') throw new Error(`Invalid selection for ${id}`);
  }
  return Object.freeze({
    version: 1, distroId, suites, modules: Object.freeze(Object.fromEntries(entries)),
    ...(raw.home !== undefined && { home: raw.home }),
  });
}

export function exportCompositionSelection({ version, distroId, suites, modules, home }: CompositionSelection): string {
  return JSON.stringify(parseCompositionSelection({ version, distroId, suites, modules, home }, distroId));
}

export interface ApprovedInstallationReference {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
  readonly enabled: boolean;
}

export interface InstalledModuleChoice extends ApprovedInstallationReference {
  /** A portable preference only. Never proof of activation, trust or ownership. */
  readonly preference?: boolean;
  readonly previousPreference?: boolean;
}

export interface CompositionContext extends DistroResolutionEnv {
  /** Trusted host metadata, never part of a portable profile. */
  readonly installations?: readonly ApprovedInstallationReference[];
  readonly previousSelection?: CompositionSelection;
  /** Mandatory host mechanisms, distinct from stoppable seed instances. */
  readonly baseModules?: readonly string[];
  /** Effective pre-migration state. Never supplied by a portable selection. */
  readonly upgradeSnapshot?: Readonly<Record<string, boolean>>;
  /** Current intent is distinct from actual state (e.g. waiting, deferred, inactive). */
  readonly currentEnabled?: readonly string[];
  readonly runtime?: Readonly<Record<string, string>>;
  readonly hostCapabilities?: readonly string[];
  readonly sessions?: Readonly<Record<string, readonly string[]>>;
  readonly permissions?: Readonly<Record<string, readonly string[]>>;
  /** Host policy holds remain effective even for a manually enabled module. */
  readonly denied?: readonly string[];
}

export type CompositionSource =
  | { readonly kind: 'base' | 'seed' | 'upgrade' | 'manual'; readonly enabled: boolean }
  | { readonly kind: 'generated'; readonly digest: string; readonly version: string; readonly enabled: boolean }
  | { readonly kind: 'suite'; readonly id: string };

export interface CompositionModulePreview {
  readonly id: string;
  readonly sources: readonly CompositionSource[];
  readonly desired: boolean;
  readonly available: boolean;
  readonly denied: boolean;
  readonly actual?: string;
  readonly missing: readonly string[];
  readonly degraded: readonly string[];
  readonly possibleProviders: Readonly<Record<string, readonly string[]>>;
  readonly affectedSessions: readonly string[];
  readonly permissions: readonly string[];
}

export interface CompositionPreview {
  readonly selection: CompositionSelection;
  readonly installations: readonly InstalledModuleChoice[];
  readonly absentSuites: readonly string[];
  readonly absentModules: readonly string[];
  readonly modules: readonly CompositionModulePreview[];
  readonly enable: readonly string[];
  readonly disable: readonly string[];
  readonly resolved: readonly string[];
  /** Input for composeDistro after trusted approval. No executable or grant data. */
  readonly overlay: DistroOverlay;
}

/** Resolves from the product manifest, not a previously expanded user overlay. No loaders run. */
export function previewComposition(
  product: DistroManifest, input: CompositionSelection, context: CompositionContext,
): CompositionPreview {
  const manifest = validateDistroManifest(product);
  const selection = parseCompositionSelection(input, manifest.id);
  const entries = new Map(manifest.modules.map(entry => [entry.id, entry]));
  const available = new Set(resolveDistroModules(manifest, context).map(entry => entry.id));
  const base = new Set(context.baseModules);
  const seed = new Set(manifest.seedModules);
  const denied = new Set(context.denied);
  const current = new Set(context.currentEnabled ?? manifest.modules.filter(distroEntryEnabledByDefault).map(e => e.id));
  const absentSuites: string[] = [];
  const sources = new Map<string, CompositionSource[]>();
  for (const suiteId of selection.suites) {
    const suite = manifest.suites?.find(item => item.id === suiteId);
    if (!suite || (suite.platforms && !suite.platforms.includes(context.platform))) {
      absentSuites.push(suiteId);
      continue;
    }
    for (const id of [...suite.modules, ...(suite.platformModules?.[context.platform] ?? [])]) {
      if (!sources.has(id)) sources.set(id, []);
      sources.get(id)!.push({ kind: 'suite', id: suiteId });
    }
  }

  const intent = manifest.modules.map(entry => {
    const id = entry.id;
    const reasons = sources.get(id) ?? [];
    let desired = reasons.length > 0;
    if (seed.has(id)) {
      desired = distroEntryEnabledByDefault(entry);
      reasons.push({ kind: 'seed', enabled: desired });
    }
    if (context.upgradeSnapshot && Object.hasOwn(context.upgradeSnapshot, id)) {
      desired = context.upgradeSnapshot[id];
      reasons.push({ kind: 'upgrade', enabled: desired });
    }
    if (Object.hasOwn(selection.modules, id)) {
      desired = selection.modules[id];
      reasons.push({ kind: 'manual', enabled: desired });
    }
    if (base.has(id)) {
      if (selection.modules[id] === false) throw new Error(`Cannot disable required base module ${id}`);
      // An explicit pre-upgrade opt-out survives until the user adopts a suite.
      // Portable imports still cannot disable required host mechanisms.
      if (context.upgradeSnapshot?.[id] !== false || selection.modules[id] === true) {
        desired = true;
        reasons.push({ kind: 'base', enabled: true });
      }
    }
    return { id, sources: reasons, desired, available: available.has(id), denied: denied.has(id) };
  });

  // A disabled or waiting provider cannot satisfy another module transitively.
  const providers = new Map<string, string[]>();
  for (const entry of manifest.modules) {
    if (!available.has(entry.id)) continue;
    for (const capability of entry.provides ?? []) {
      if (!providers.has(capability)) providers.set(capability, []);
      providers.get(capability)!.push(entry.id);
    }
  }
  const host = new Set(context.hostCapabilities);
  const resolved = new Set(intent.filter(m => m.desired && m.available && !m.denied).map(m => m.id));
  const unmet = (id: string) => (entries.get(id)?.requires ?? []).map(normalizeDistroRequirement)
    .filter(req => !host.has(req.name) && !providers.get(req.name)?.some(provider => resolved.has(provider)));
  let previousSize;
  do {
    previousSize = resolved.size;
    for (const id of resolved) if (unmet(id).some(req => !req.optional)) resolved.delete(id);
  } while (resolved.size !== previousSize);

  const enable: string[] = [];
  const disable: string[] = [];
  const modules = intent.map(item => {
    const { id, desired } = item;
    const change = item.available && desired !== current.has(id);
    if (change) (desired ? enable : disable).push(id);
    const missing = item.available && desired ? unmet(id) : [];
    return {
      ...item,
      ...(context.runtime && Object.hasOwn(context.runtime, id) && { actual: context.runtime[id] }),
      missing: missing.filter(req => !req.optional).map(req => req.name),
      degraded: missing.filter(req => req.optional).map(req => req.name),
      possibleProviders: Object.fromEntries(missing.map(req => [req.name, providers.get(req.name) ?? []])),
      affectedSessions: change && !desired ? context.sessions?.[id] ?? [] : [],
      permissions: change && desired ? context.permissions?.[id] ?? [] : [],
    };
  });
  const installations: InstalledModuleChoice[] = [];
  const known = new Set<string>(entries.keys());
  for (const record of context.installations ?? []) {
    const { id, version, digest, enabled } = record;
    if (known.has(id) || manifest.shell.includes(id) || !MODULE_ID_RE.test(id) ||
        !/^[a-f0-9]{64}$/.test(digest) || typeof enabled !== 'boolean' ||
        typeof version !== 'string' || !version.trim()) continue;
    known.add(id);
    const previous = context.previousSelection?.modules;
    installations.push({
      id, version, digest, enabled,
      ...(Object.hasOwn(selection.modules, id) && { preference: selection.modules[id] }),
      ...(previous && Object.hasOwn(previous, id) && { previousPreference: previous[id] }),
    });
  }
  const referenced = new Set([...Object.keys(selection.modules), ...sources.keys()]);
  return {
    selection, installations, absentSuites,
    absentModules: [...referenced].filter(id => !available.has(id) && !installations.some(m => m.id === id)),
    modules, enable, disable, resolved: [...resolved],
    overlay: {
      overlayVersion: 1, id: 'profile', layer: 'user', extends: manifest.id,
      operations: modules.filter(m => m.available && m.desired !== distroEntryEnabledByDefault(entries.get(m.id)!))
        .map(m => ({ op: 'set', id: m.id, patch: { enabledByDefault: m.desired } })),
    },
  };
}

export type ActivationQuery =
  | { readonly resource: string }
  | { readonly commandSearch: string };

/** Called only after unresolved navigation or an explicit command search. */
export function resolveActivationHints(
  manifest: DistroManifest, env: DistroResolutionEnv, enabled: readonly string[], query: ActivationQuery,
): readonly string[] {
  const active = new Set(enabled);
  const resource = 'resource' in query ? query.resource.split(/[?#]/)[0].toLowerCase() : '';
  const scheme = /^([a-z][a-z0-9+.-]*):/.exec(resource)?.[1];
  const command = 'commandSearch' in query ? query.commandSearch.trim().toLowerCase() : '';
  return resolveDistroModules(manifest, env).filter(entry => {
    const hints = entry.activationHints;
    if (!hints || active.has(entry.id)) return false;
    return (scheme && hints.schemes?.includes(scheme)) ||
      hints.extensions?.some(ext => resource.endsWith(ext)) ||
      (command && hints.commands?.length && (
        hints.commands.some(id => id.toLowerCase().includes(command)) || entry.name?.toLowerCase().includes(command)
      ));
  }).map(entry => entry.id);
}
