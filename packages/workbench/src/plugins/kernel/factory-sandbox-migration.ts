// SPDX-License-Identifier: Apache-2.0
import { pluginRecord, type PluginManifest, type WorkspacePluginPolicy } from '@tano.page/protocol';
import {
  distroEntryEnabledByDefault,
  listDistroPluginV2Modules,
  type DistroManifest,
  type DistroModuleEntry,
} from '../../kernel-host/factory/distro-manifest-schema';
import type { PluginStorage } from '../runtime/cache-storage';
import type { PluginKernelTrustManager } from './authorization-migration';

const FACTORY_SANDBOX_STATE_PREFIX = 'tano.distro.sandbox-state.v1.';
const FACTORY_SANDBOX_MIGRATION_PREFIX = 'tano.distro.sandbox-migrated.v1.';

export interface FactorySandboxModuleState {
  enabled: boolean;
  /** True when this state was carried over from a pre-F0 installation or authorization. */
  migratedFromLegacy?: boolean;
  /** Preserved user/workspace plugin settings from a pre-F0 installation, if any. */
  settings?: Record<string, unknown>;
  /** Preserved legacy authorized digest (read-only audit trail; factory modules are inherently trusted). */
  legacyAuthorizedDigest?: string;
}

interface PersistedFactorySandboxStates {
  version: 1;
  modules: Record<string, FactorySandboxModuleState>;
}

interface PersistedFactoryMigrationMarker {
  version: 1;
  workspaces: Record<
    string,
    {
      migratedAt: string;
      migratedIds: string[];
    }
  >;
}

export interface FactorySandboxMigrationResult {
  alreadyMigrated: boolean;
  migratedIds: string[];
  states: Record<string, FactorySandboxModuleState>;
}

export function factorySandboxStateKey(principal: string, workspaceId: string): string {
  return `${FACTORY_SANDBOX_STATE_PREFIX}${encodeURIComponent(principal)}.${encodeURIComponent(workspaceId)}`;
}

export function factorySandboxMigrationMarkerKey(principal: string): string {
  return `${FACTORY_SANDBOX_MIGRATION_PREFIX}${encodeURIComponent(principal)}`;
}

export function readFactorySandboxStates(
  storage: PluginStorage,
  principal: string,
  workspaceId: string,
): Record<string, FactorySandboxModuleState> {
  try {
    const raw = storage.getItem(factorySandboxStateKey(principal, workspaceId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<PersistedFactorySandboxStates>;
    if (parsed?.version !== 1 || !pluginRecord(parsed.modules)) return {};
    const result: Record<string, FactorySandboxModuleState> = {};
    for (const [id, entry] of Object.entries(parsed.modules)) {
      if (pluginRecord(entry) && typeof entry.enabled === 'boolean') {
        result[id] = {
          enabled: entry.enabled,
          ...(entry.migratedFromLegacy ? { migratedFromLegacy: true } : {}),
          ...(pluginRecord(entry.settings) ? { settings: { ...entry.settings } } : {}),
          ...(typeof entry.legacyAuthorizedDigest === 'string'
            ? { legacyAuthorizedDigest: entry.legacyAuthorizedDigest }
            : {}),
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function writeFactorySandboxStates(
  storage: PluginStorage,
  principal: string,
  workspaceId: string,
  modules: Record<string, FactorySandboxModuleState>,
): void {
  const payload: PersistedFactorySandboxStates = { version: 1, modules };
  storage.setItem(factorySandboxStateKey(principal, workspaceId), JSON.stringify(payload));
}

export function setFactorySandboxModuleEnabled(
  storage: PluginStorage,
  principal: string,
  workspaceId: string,
  moduleId: string,
  enabled: boolean,
): FactorySandboxModuleState {
  const states = readFactorySandboxStates(storage, principal, workspaceId);
  const next: FactorySandboxModuleState = {
    ...(states[moduleId] ?? {}),
    enabled,
  };
  states[moduleId] = next;
  writeFactorySandboxStates(storage, principal, workspaceId, states);
  return next;
}

function readLegacyPreferences(
  storage: PluginStorage,
  principal: string,
  workspaceId: string,
): Record<string, { enabled?: boolean; integrity?: string }> {
  try {
    const key = `tano.plugin-preferences.v1.${encodeURIComponent(principal)}.${encodeURIComponent(workspaceId)}`;
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return pluginRecord(parsed)
      ? (parsed as Record<string, { enabled?: boolean; integrity?: string }>)
      : {};
  } catch {
    return {};
  }
}

function readMigrationMarker(storage: PluginStorage, principal: string): PersistedFactoryMigrationMarker {
  try {
    const raw = storage.getItem(factorySandboxMigrationMarkerKey(principal));
    if (!raw) return { version: 1, workspaces: {} };
    const parsed = JSON.parse(raw) as Partial<PersistedFactoryMigrationMarker>;
    if (parsed?.version !== 1 || !pluginRecord(parsed.workspaces)) {
      return { version: 1, workspaces: {} };
    }
    return {
      version: 1,
      workspaces: { ...(parsed.workspaces as PersistedFactoryMigrationMarker['workspaces']) },
    };
  } catch {
    return { version: 1, workspaces: {} };
  }
}

function writeMigrationMarker(
  storage: PluginStorage,
  principal: string,
  marker: PersistedFactoryMigrationMarker,
): void {
  storage.setItem(factorySandboxMigrationMarkerKey(principal), JSON.stringify(marker));
}

/**
 * One-time, strictly idempotent upgrade migration for factory sandboxed modules
 * (`word-preview`, `presentation-preview`, `excalidraw`, etc.) moving into
 * `tanoWorkbenchDistroManifest`.
 *
 * Preserves:
 * - Legacy enable/disable preferences for system plugins (`word-preview`, `presentation-preview`).
 * - Legacy workspace or user installations, enable states, settings, and authorizations for
 *   on-demand factory plugins (`excalidraw`) without re-prompting approval or mutating workspace files.
 *
 * Legacy storage keys remain untouched (read-only).
 */
export function migrateFactorySandboxModulesForWorkspace(input: {
  storage: PluginStorage;
  principal: string;
  workspaceId: string;
  policy: WorkspacePluginPolicy | null;
  userPlugins: ReadonlyArray<{
    id: string;
    enabled: boolean;
    integrity: string;
    authorizedIntegrity?: string;
    settings?: Record<string, unknown>;
    manifest: PluginManifest;
  }>;
  trustManager?: PluginKernelTrustManager;
  manifest?: DistroManifest;
}): FactorySandboxMigrationResult {
  const { storage, principal, workspaceId, policy, userPlugins, trustManager, manifest } = input;
  const marker = readMigrationMarker(storage, principal);
  const existingStates = readFactorySandboxStates(storage, principal, workspaceId);

  if (marker.workspaces[workspaceId]) {
    return {
      alreadyMigrated: true,
      migratedIds: [],
      states: existingStates,
    };
  }

  const legacyPrefs = readLegacyPreferences(storage, principal, workspaceId);
  const distroEntries: readonly DistroModuleEntry[] = listDistroPluginV2Modules(manifest);
  const nextStates: Record<string, FactorySandboxModuleState> = { ...existingStates };
  const migratedIds: string[] = [];

  for (const entry of distroEntries) {
    const id = entry.id;
    // Never overwrite an explicitly recorded post-migration state.
    if (nextStates[id]) continue;

    const isSystem = Boolean(entry.sandboxLoader?.system);
    const defaultEnabled = distroEntryEnabledByDefault(entry);
    const legacyPref = legacyPrefs[id];

    if (isSystem) {
      if (typeof legacyPref?.enabled === 'boolean') {
        nextStates[id] = {
          enabled: legacyPref.enabled,
          migratedFromLegacy: true,
        };
        migratedIds.push(id);
      }
      continue;
    }

    // On-demand factory sandboxed plugin (e.g. excalidraw): check legacy workspace rule or user plugin.
    const wsRule = policy?.plugins.find((rule) => rule.manifest.id === id);
    const userRecord = userPlugins.find((item) => item.id === id);

    if (wsRule) {
      const enabled =
        wsRule.mode === 'required' ||
        (wsRule.mode !== 'disabled' && (legacyPref?.enabled ?? wsRule.mode === 'recommended'));
      const legacyDigest =
        legacyPref?.integrity ??
        (wsRule.integrity &&
        wsRule.manifest.manifestVersion === 2 &&
        trustManager?.isApproved('workspace', workspaceId, wsRule.manifest, wsRule.integrity).approved
          ? wsRule.integrity
          : undefined);
      nextStates[id] = {
        enabled,
        migratedFromLegacy: true,
        ...(pluginRecord(wsRule.settings) && Object.keys(wsRule.settings).length
          ? { settings: { ...wsRule.settings } }
          : {}),
        ...(legacyDigest ? { legacyAuthorizedDigest: legacyDigest } : {}),
      };
      migratedIds.push(id);
      continue;
    }

    if (userRecord) {
      const legacyDigest =
        legacyPref?.integrity ??
        userRecord.authorizedIntegrity ??
        (userRecord.manifest.manifestVersion === 2 &&
        trustManager?.isApproved('user', workspaceId, userRecord.manifest, userRecord.integrity, {
          allowGlobalUserGrant: true,
        }).approved
          ? userRecord.integrity
          : undefined);
      nextStates[id] = {
        enabled: userRecord.enabled,
        migratedFromLegacy: true,
        ...(pluginRecord(userRecord.settings) && Object.keys(userRecord.settings).length
          ? { settings: { ...userRecord.settings } }
          : {}),
        ...(legacyDigest ? { legacyAuthorizedDigest: legacyDigest } : {}),
      };
      migratedIds.push(id);
      continue;
    }

    if (typeof legacyPref?.enabled === 'boolean' && legacyPref.enabled !== defaultEnabled) {
      nextStates[id] = {
        enabled: legacyPref.enabled,
        migratedFromLegacy: true,
        ...(legacyPref.integrity ? { legacyAuthorizedDigest: legacyPref.integrity } : {}),
      };
      migratedIds.push(id);
    }
  }

  if (migratedIds.length > 0) {
    writeFactorySandboxStates(storage, principal, workspaceId, nextStates);
  }
  marker.workspaces[workspaceId] = {
    migratedAt: new Date().toISOString(),
    migratedIds,
  };
  writeMigrationMarker(storage, principal, marker);

  return {
    alreadyMigrated: false,
    migratedIds,
    states: nextStates,
  };
}
