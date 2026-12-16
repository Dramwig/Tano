// SPDX-License-Identifier: Apache-2.0
import {
  TANO_PERMISSION_TO_CAPABILITY,
  isValidContentHash,
  isValidWorkspaceModuleId,
  pluginRecord,
  type ExecutablePluginManifest,
  type PluginManifest,
  type PluginPackage,
  type PluginPermission,
  type TanoPermissionCapabilityName,
  type WorkspacePluginPolicy,
} from '@tano.page/protocol';
import type { ApprovalPresenter } from '@tano.page/kernel';
import {
  WORKSPACE_MODULE_TRUST_STORAGE_KEY,
  createWorkspaceModuleTrustStore,
  type WorkspaceModuleTrustStore,
} from '../../kernel-host/workspace-modules/trust-store';
import type { PluginStorage } from '../runtime/cache-storage';
import { requestKernelPluginApproval } from '../runtime/kernel-plugin-bridge';

const USER_GRANTS_KEY_PREFIX = 'tano.kernel.plugin-grants.v1.';
const MIGRATION_MARKER_KEY_PREFIX = 'tano.kernel.plugin-auth-migrated.v1.';

export interface PluginKernelGrantRecord {
  scope: 'workspace' | 'user';
  /** Concrete workspace ID, or `'*'` for user-scope grants approved across owned workspaces. */
  workspaceId: string;
  moduleId: string;
  contentHash: string;
  approvedCapabilities: string[];
  approvedOrigins?: string[];
  approvedCommands?: string[];
  decidedAt: string;
  migratedFromLegacy?: boolean;
}

interface PersistedUserGrants {
  version: 1;
  records: PluginKernelGrantRecord[];
}

interface PersistedMigrationMarker {
  version: 1;
  workspaces: Record<
    string,
    {
      migratedAt: string;
      workspaceGrants: number;
      userGrants: number;
    }
  >;
}

export interface LegacyMigrationResult {
  alreadyMigrated: boolean;
  migratedWorkspaceGrants: number;
  migratedUserGrants: number;
  skippedUncertain: string[];
}

export type PluginApprovalDecisionReason =
  | 'exact-hash-approved'
  | 'capabilities-unchanged'
  | 'new-install'
  | 'capabilities-widened'
  | 'workspace-hash-changed'
  | 'uncertain-permissions';

export interface PluginApprovalDecision {
  requiresApproval: boolean;
  operation: 'install' | 'replace';
  reason: PluginApprovalDecisionReason;
  widenedCapabilities: string[];
  widenedOrigins: string[];
  widenedCommands: string[];
  requiredCapabilities: string[];
}

/**
 * Computes the exact storage key for `WorkspaceModuleTrustStore` so default `'device'` shares the
 * canonical `tano.kernel.workspace-trust.v1` ledger with `.tano/modules/`, while multi-account
 * sessions isolate trust per principal.
 */
export function workspaceTrustStorageKeyForPrincipal(principal: string): string {
  return principal === 'device'
    ? WORKSPACE_MODULE_TRUST_STORAGE_KEY
    : `${WORKSPACE_MODULE_TRUST_STORAGE_KEY}.${encodeURIComponent(principal)}`;
}

export function userGrantsStorageKeyForPrincipal(principal: string): string {
  return `${USER_GRANTS_KEY_PREFIX}${encodeURIComponent(principal)}`;
}

export function migrationMarkerStorageKeyForPrincipal(principal: string): string {
  return `${MIGRATION_MARKER_KEY_PREFIX}${encodeURIComponent(principal)}`;
}

/**
 * Strictly maps legacy `manifest.permissions` to canonical `@tano.page/kernel` `tano.*` capabilities.
 * Returns `null` if ANY entry is unknown or malformed — uncertain authorizations are NEVER
 * migrated and NEVER silently widened; they default to unapproved until explicit kernel approval.
 */
export function mapLegacyPermissionsToCapabilities(
  permissions: readonly unknown[] | undefined,
): TanoPermissionCapabilityName[] | null {
  if (!Array.isArray(permissions)) return null;
  const seen = new Set<TanoPermissionCapabilityName>();
  for (const raw of permissions) {
    if (typeof raw !== 'string' || !Object.hasOwn(TANO_PERMISSION_TO_CAPABILITY, raw)) {
      return null;
    }
    seen.add(TANO_PERMISSION_TO_CAPABILITY[raw as PluginPermission]);
  }
  return [...seen].sort();
}

function normalizeStringSet(values: readonly string[] | undefined): string[] {
  if (!values?.length) return [];
  return [...new Set(values)].sort();
}

function isValidGrantRecord(value: unknown): value is PluginKernelGrantRecord {
  if (!pluginRecord(value)) return false;
  return (
    (value.scope === 'workspace' || value.scope === 'user') &&
    typeof value.workspaceId === 'string' &&
    value.workspaceId.length > 0 &&
    isValidWorkspaceModuleId(value.moduleId) &&
    isValidContentHash(value.contentHash) &&
    Array.isArray(value.approvedCapabilities) &&
    value.approvedCapabilities.every((item) => typeof item === 'string' && item.length > 0) &&
    typeof value.decidedAt === 'string' &&
    value.decidedAt.length > 0
  );
}

/**
 * Evaluates whether installing or upgrading a Plugin V2 module requires showing the unified
 * `@tano.page/kernel` approval UI (`requestKernelPluginApproval`):
 *
 * - Exact `(scope, moduleId, contentHash)` already approved with `required ⊆ approved` -> no prompt.
 * - Collaborator-updated workspace plugin (`scope === 'workspace'` and `allowSelfUpgradeCarryover !== true`
 *   with changed `contentHash`) -> ALWAYS invalidates trust & requires approval.
 * - Upgrade with changed `contentHash` (`scope === 'user'` or explicit self-upgrade):
 *   - Widened capabilities, new network origins, or new native commands -> MUST prompt.
 *   - Capability/origin/command set unchanged or narrowed (`next ⊆ previous`) -> NO prompt.
 */
export function evaluatePluginApprovalDecision(options: {
  scope: 'workspace' | 'user';
  manifest: ExecutablePluginManifest;
  contentHash: string;
  previousGrant?: PluginKernelGrantRecord;
  /** True for user-scope upgrades or explicit local owner upgrades; false for collaborator workspace syncs. */
  allowNonWideningCarryover: boolean;
}): PluginApprovalDecision {
  const { scope, manifest, contentHash, previousGrant, allowNonWideningCarryover } = options;
  const requiredCapabilities = mapLegacyPermissionsToCapabilities(manifest.permissions);
  if (!requiredCapabilities) {
    return {
      requiresApproval: true,
      operation: previousGrant ? 'replace' : 'install',
      reason: 'uncertain-permissions',
      widenedCapabilities: [],
      widenedOrigins: [],
      widenedCommands: [],
      requiredCapabilities: [],
    };
  }

  const nextOrigins = normalizeStringSet(manifest.networkOrigins);
  const nextCommands = normalizeStringSet(manifest.nativeCommands);

  if (!previousGrant) {
    return {
      requiresApproval: true,
      operation: 'install',
      reason: 'new-install',
      widenedCapabilities: requiredCapabilities,
      widenedOrigins: nextOrigins,
      widenedCommands: nextCommands,
      requiredCapabilities,
    };
  }

  const prevCaps = new Set(previousGrant.approvedCapabilities);
  const prevOrigins = new Set(previousGrant.approvedOrigins ?? []);
  const prevCommands = new Set(previousGrant.approvedCommands ?? []);

  const widenedCapabilities = requiredCapabilities.filter((cap) => !prevCaps.has(cap));
  const widenedOrigins = nextOrigins.filter((origin) => !prevOrigins.has(origin));
  const widenedCommands = nextCommands.filter((cmd) => !prevCommands.has(cmd));
  const isWidened = widenedCapabilities.length > 0 || widenedOrigins.length > 0 || widenedCommands.length > 0;

  if (previousGrant.contentHash === contentHash) {
    if (!isWidened) {
      return {
        requiresApproval: false,
        operation: 'replace',
        reason: 'exact-hash-approved',
        widenedCapabilities: [],
        widenedOrigins: [],
        widenedCommands: [],
        requiredCapabilities,
      };
    }
    return {
      requiresApproval: true,
      operation: 'replace',
      reason: 'capabilities-widened',
      widenedCapabilities,
      widenedOrigins,
      widenedCommands,
      requiredCapabilities,
    };
  }

  // Content hash changed: without explicit non-widening self-upgrade carryover, hash changes
  // always invalidate prior authorization (including collaborator workspace updates).
  if (!allowNonWideningCarryover) {
    return {
      requiresApproval: true,
      operation: 'replace',
      reason: scope === 'workspace' ? 'workspace-hash-changed' : 'capabilities-widened',
      widenedCapabilities,
      widenedOrigins,
      widenedCommands,
      requiredCapabilities,
    };
  }

  if (isWidened) {
    return {
      requiresApproval: true,
      operation: 'replace',
      reason: 'capabilities-widened',
      widenedCapabilities,
      widenedOrigins,
      widenedCommands,
      requiredCapabilities,
    };
  }

  return {
    requiresApproval: false,
    operation: 'replace',
    reason: 'capabilities-unchanged',
    widenedCapabilities: [],
    widenedOrigins: [],
    widenedCommands: [],
    requiredCapabilities,
  };
}

export interface PluginKernelTrustManager {
  readonly workspaceTrust: WorkspaceModuleTrustStore;
  listUserGrants(): PluginKernelGrantRecord[];
  /** Returns the latest approved grant for `(scope, workspaceId, moduleId)`, if any. */
  latestApprovedGrant(
    scope: 'workspace' | 'user',
    workspaceId: string,
    moduleId: string,
    options?: { allowGlobalUserGrant?: boolean },
  ): PluginKernelGrantRecord | undefined;
  /** Checks whether an exact `(scope, workspaceId, moduleId, contentHash)` is approved and covers `manifest`. */
  isApproved(
    scope: 'workspace' | 'user',
    workspaceId: string,
    manifest: ExecutablePluginManifest,
    contentHash: string,
    options?: { allowGlobalUserGrant?: boolean; allowNonWideningCarryover?: boolean },
  ): { approved: boolean; approvedCapabilities?: readonly string[]; globalGrant?: boolean };
  /** Records explicit approval into `WorkspaceModuleTrustStore` (workspace) or user grant ledger (user). */
  recordApproval(options: {
    scope: 'workspace' | 'user';
    workspaceId: string;
    manifest: ExecutablePluginManifest;
    contentHash: string;
    allWorkspaces?: boolean;
    migratedFromLegacy?: boolean;
  }): PluginKernelGrantRecord;
  /** Revokes all trust grants for `(scope, workspaceId, moduleId)`. */
  revoke(scope: 'workspace' | 'user', workspaceId: string, moduleId: string): void;
  /**
   * Idempotent one-time migration from legacy `tano.plugin-preferences.v1.*` + `tano.user-plugins.v1.*`
   * + `WorkspacePluginPolicy` into unified kernel grants (`WorkspaceModuleTrustStore` + user grant store).
   * Preserves all legacy keys read-only (never deletes or modifies them).
   */
  migrateLegacyForWorkspace(input: {
    workspaceId: string;
    policy: WorkspacePluginPolicy | null;
    userPlugins: ReadonlyArray<{
      id: string;
      integrity: string;
      authorizedIntegrity?: string;
      manifest: PluginManifest;
    }>;
  }): LegacyMigrationResult;
  /** Checks whether the idempotent migration marker is already recorded for `workspaceId`. */
  isWorkspaceMigrated(workspaceId: string): boolean;
  /**
   * Evaluates upgrade/install approval and invokes `requestKernelPluginApproval` (kernel approval UI)
   * when required (new install, widened capability set, or collaborator workspace hash change).
   * Skips prompting for non-widening self-upgrades and automatically records the new hash grant.
   */
  ensureApprovedWithKernelUi(options: {
    scope: 'workspace' | 'user';
    workspaceId: string;
    pkg: PluginPackage;
    contentHash: string;
    pathScopes?: readonly string[];
    allowNonWideningCarryover?: boolean;
    allWorkspaces?: boolean;
    presenter?: ApprovalPresenter;
    signal?: AbortSignal;
  }): Promise<{ approved: boolean; prompted: boolean; decision: PluginApprovalDecision }>;
}

/**
 * Unified trust & approval manager for Plugin V2 modules:
 * - Workspace-scoped plugins share the exact same `WorkspaceModuleTrustStore` as `.tano/modules/`.
 * - User-scoped plugins store capability-scoped grants alongside boot guard in application storage.
 * - One-time idempotent migration converts legacy authorizations without re-prompting or widening.
 */
export function createPluginKernelTrustManager(
  storage: PluginStorage,
  principal = 'device',
): PluginKernelTrustManager {
  const workspaceTrust = createWorkspaceModuleTrustStore(
    storage,
    workspaceTrustStorageKeyForPrincipal(principal),
  );
  const userGrantsKey = userGrantsStorageKeyForPrincipal(principal);
  const markerKey = migrationMarkerStorageKeyForPrincipal(principal);

  // Additional metadata (approvedOrigins / approvedCommands) for workspace grants so widening checks
  // remain exact across upgrades while primary trust lives in `WorkspaceModuleTrustStore`.
  const workspaceMetaKey = `${USER_GRANTS_KEY_PREFIX}ws-meta.${encodeURIComponent(principal)}`;

  function readGrants(key: string): PluginKernelGrantRecord[] {
    try {
      const raw = storage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Partial<PersistedUserGrants>;
      if (parsed?.version !== 1 || !Array.isArray(parsed.records)) return [];
      return parsed.records.filter(isValidGrantRecord);
    } catch {
      return [];
    }
  }

  function writeGrants(key: string, records: PluginKernelGrantRecord[]): void {
    const payload: PersistedUserGrants = { version: 1, records };
    storage.setItem(key, JSON.stringify(payload));
  }

  function upsertGrant(key: string, record: PluginKernelGrantRecord): PluginKernelGrantRecord {
    const existing = readGrants(key).filter(
      (row) =>
        !(
          row.scope === record.scope &&
          row.workspaceId === record.workspaceId &&
          row.moduleId === record.moduleId
        ),
    );
    existing.push(record);
    writeGrants(key, existing);
    return record;
  }

  function readMarker(): PersistedMigrationMarker {
    try {
      const raw = storage.getItem(markerKey);
      if (!raw) return { version: 1, workspaces: {} };
      const parsed = JSON.parse(raw) as Partial<PersistedMigrationMarker>;
      if (parsed?.version !== 1 || !pluginRecord(parsed.workspaces)) {
        return { version: 1, workspaces: {} };
      }
      return {
        version: 1,
        workspaces: { ...(parsed.workspaces as PersistedMigrationMarker['workspaces']) },
      };
    } catch {
      return { version: 1, workspaces: {} };
    }
  }

  function writeMarker(marker: PersistedMigrationMarker): void {
    storage.setItem(markerKey, JSON.stringify(marker));
  }

  function readLegacyPreferences(workspaceId: string): Record<string, { enabled?: boolean; integrity?: string }> | null {
    const key = `tano.plugin-preferences.v1.${encodeURIComponent(principal)}.${encodeURIComponent(workspaceId)}`;
    const raw = storage.getItem(key);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw);
      if (!pluginRecord(parsed)) return null;
      return parsed as Record<string, { enabled?: boolean; integrity?: string }>;
    } catch {
      return null;
    }
  }

  function workspaceGrantRecord(workspaceId: string, moduleId: string): PluginKernelGrantRecord | undefined {
    const trustRecords = workspaceTrust
      .listForWorkspace(workspaceId)
      .filter((row) => row.moduleId === moduleId && row.decision === 'approved');
    const latest = trustRecords.at(-1);
    if (!latest) return undefined;
    const meta = readGrants(workspaceMetaKey).find(
      (row) =>
        row.scope === 'workspace' &&
        row.workspaceId === workspaceId &&
        row.moduleId === moduleId &&
        row.contentHash === latest.contentHash,
    );
    return {
      scope: 'workspace',
      workspaceId,
      moduleId,
      contentHash: latest.contentHash,
      approvedCapabilities: [...(latest.approvedCapabilities ?? meta?.approvedCapabilities ?? [])],
      ...(meta?.approvedOrigins ? { approvedOrigins: [...meta.approvedOrigins] } : {}),
      ...(meta?.approvedCommands ? { approvedCommands: [...meta.approvedCommands] } : {}),
      decidedAt: latest.decidedAt,
      ...(meta?.migratedFromLegacy ? { migratedFromLegacy: true } : {}),
    };
  }

  const manager: PluginKernelTrustManager = {
    workspaceTrust,

    listUserGrants() {
      return readGrants(userGrantsKey);
    },

    latestApprovedGrant(scope, workspaceId, moduleId, options) {
      if (scope === 'workspace') {
        const active = workspaceGrantRecord(workspaceId, moduleId);
        if (active) return active;
        // If `WorkspaceModuleRuntime.pruneStale` already invalidated the previous hash from
        // `workspaceTrust` after the workspace rule moved to a new digest (e.g. dev-mode reload
        // or upgrade), fall back to the unrevoked metadata record for CAS / capability diffing.
        // Note: `isApproved()` strictly checks `workspaceTrust.isTrusted(...)` and never trusts
        // pruned hashes, while explicit `revoke()` clears both stores.
        return readGrants(workspaceMetaKey).find(
          (row) => row.scope === 'workspace' && row.workspaceId === workspaceId && row.moduleId === moduleId,
        );
      }
      const grants = readGrants(userGrantsKey).filter((row) => row.scope === 'user' && row.moduleId === moduleId);
      const local = grants.find((row) => row.workspaceId === workspaceId);
      if (local) return local;
      if (options?.allowGlobalUserGrant) {
        return grants.find((row) => row.workspaceId === '*');
      }
      return undefined;
    },

    isApproved(scope, workspaceId, manifest, contentHash, options) {
      if (!isValidContentHash(contentHash)) return { approved: false };
      if (scope === 'workspace') {
        const trusted = workspaceTrust.isTrusted({ workspaceId, moduleId: manifest.id, contentHash });
        if (!trusted) return { approved: false };
        const grant = workspaceGrantRecord(workspaceId, manifest.id);
        if (!grant) return { approved: false };
        const decision = evaluatePluginApprovalDecision({
          scope: 'workspace',
          manifest,
          contentHash,
          previousGrant: grant,
          allowNonWideningCarryover: false,
        });
        return decision.requiresApproval
          ? { approved: false }
          : { approved: true, approvedCapabilities: grant.approvedCapabilities };
      }

      const grants = readGrants(userGrantsKey).filter((row) => row.scope === 'user' && row.moduleId === manifest.id);
      const localGrant = grants.find((row) => row.workspaceId === workspaceId);
      const globalGrant = grants.find((row) => row.workspaceId === '*');
      const candidates: Array<{ grant: PluginKernelGrantRecord; isGlobal: boolean }> = [];
      if (localGrant) candidates.push({ grant: localGrant, isGlobal: false });
      if (options?.allowGlobalUserGrant && globalGrant) candidates.push({ grant: globalGrant, isGlobal: true });

      for (const { grant, isGlobal } of candidates) {
        const decision = evaluatePluginApprovalDecision({
          scope: 'user',
          manifest,
          contentHash,
          previousGrant: grant,
          allowNonWideningCarryover: Boolean(options?.allowNonWideningCarryover),
        });
        if (!decision.requiresApproval) {
          // If non-widening upgrade carried over to a new hash, persist the updated hash grant
          // with narrowed/equal capability set (never silently widening).
          if (decision.reason === 'capabilities-unchanged' && grant.contentHash !== contentHash) {
            manager.recordApproval({
              scope: 'user',
              workspaceId: isGlobal ? '*' : workspaceId,
              manifest,
              contentHash,
              allWorkspaces: isGlobal,
            });
          }
          return {
            approved: true,
            approvedCapabilities: decision.requiredCapabilities,
            globalGrant: isGlobal,
          };
        }
      }
      return { approved: false };
    },

    recordApproval({ scope, workspaceId, manifest, contentHash, allWorkspaces, migratedFromLegacy }) {
      const capabilities = mapLegacyPermissionsToCapabilities(manifest.permissions);
      if (!capabilities) throw new Error('插件权限清单无效，无法授予内核能力');
      if (!isValidContentHash(contentHash)) throw new Error('插件内容摘要无效');
      const approvedOrigins = normalizeStringSet(manifest.networkOrigins);
      const approvedCommands = normalizeStringSet(manifest.nativeCommands);
      const decidedAt = new Date().toISOString();

      if (scope === 'workspace') {
        // Revoke any previous hash for this (workspaceId, moduleId) so only the approved hash is trusted.
        workspaceTrust.revoke(workspaceId, manifest.id);
        workspaceTrust.approve({ workspaceId, moduleId: manifest.id, contentHash }, capabilities);
        return upsertGrant(workspaceMetaKey, {
          scope: 'workspace',
          workspaceId,
          moduleId: manifest.id,
          contentHash,
          approvedCapabilities: capabilities,
          approvedOrigins,
          approvedCommands,
          decidedAt,
          ...(migratedFromLegacy ? { migratedFromLegacy: true } : {}),
        });
      }

      const targetWorkspace = allWorkspaces ? '*' : workspaceId;
      const record: PluginKernelGrantRecord = {
        scope: 'user',
        workspaceId: targetWorkspace,
        moduleId: manifest.id,
        contentHash,
        approvedCapabilities: capabilities,
        approvedOrigins,
        approvedCommands,
        decidedAt,
        ...(migratedFromLegacy ? { migratedFromLegacy: true } : {}),
      };
      upsertGrant(userGrantsKey, record);
      if (allWorkspaces && workspaceId !== '*') {
        upsertGrant(userGrantsKey, { ...record, workspaceId });
      }
      return record;
    },

    revoke(scope, workspaceId, moduleId) {
      if (scope === 'workspace') {
        workspaceTrust.revoke(workspaceId, moduleId);
        const remaining = readGrants(workspaceMetaKey).filter(
          (row) => !(row.scope === 'workspace' && row.workspaceId === workspaceId && row.moduleId === moduleId),
        );
        writeGrants(workspaceMetaKey, remaining);
        return;
      }
      const remaining = readGrants(userGrantsKey).filter(
        (row) =>
          !(
            row.scope === 'user' &&
            row.moduleId === moduleId &&
            (row.workspaceId === workspaceId || row.workspaceId === '*')
          ),
      );
      writeGrants(userGrantsKey, remaining);
    },

    isWorkspaceMigrated(workspaceId) {
      return Boolean(readMarker().workspaces[workspaceId]);
    },

    migrateLegacyForWorkspace({ workspaceId, policy, userPlugins }) {
      const marker = readMarker();
      if (marker.workspaces[workspaceId]) {
        return {
          alreadyMigrated: true,
          migratedWorkspaceGrants: 0,
          migratedUserGrants: 0,
          skippedUncertain: [],
        };
      }

      const preferences = readLegacyPreferences(workspaceId);
      const skippedUncertain: string[] = [];
      let migratedWorkspaceGrants = 0;
      let migratedUserGrants = 0;

      // Corrupt legacy preferences: treat all legacy entries as uncertain/unapproved (never fail open).
      if (preferences === null) {
        skippedUncertain.push(`preferences:${workspaceId}`);
      } else {
        // 1. Migrate workspace-scoped V2 rules into WorkspaceModuleTrustStore
        for (const rule of policy?.plugins ?? []) {
          if (rule.manifest.manifestVersion !== 2) continue;
          const id = rule.manifest.id;
          const legacyIntegrity = preferences[id]?.integrity;
          if (!legacyIntegrity) continue;
          if (!isValidContentHash(rule.integrity) || legacyIntegrity !== rule.integrity) {
            skippedUncertain.push(`workspace:${id}`);
            continue;
          }
          const mapped = mapLegacyPermissionsToCapabilities(rule.manifest.permissions);
          if (!mapped) {
            skippedUncertain.push(`workspace:${id}`);
            continue;
          }
          // Do not overwrite an existing kernel trust decision for this workspace module.
          if (workspaceTrust.decision({ workspaceId, moduleId: id, contentHash: rule.integrity }) === undefined) {
            manager.recordApproval({
              scope: 'workspace',
              workspaceId,
              manifest: rule.manifest,
              contentHash: rule.integrity,
              migratedFromLegacy: true,
            });
            migratedWorkspaceGrants++;
          }
        }

        // 2. Migrate user-scoped V2 authorizations into user grant ledger
        for (const item of userPlugins) {
          if (item.manifest.manifestVersion !== 2) continue;
          if (!isValidContentHash(item.integrity) || item.manifest.id !== item.id) {
            skippedUncertain.push(`user:${item.id}`);
            continue;
          }
          const localMatch = preferences[item.id]?.integrity === item.integrity;
          const globalMatch =
            typeof item.authorizedIntegrity === 'string' &&
            isValidContentHash(item.authorizedIntegrity) &&
            item.authorizedIntegrity === item.integrity;
          if (!localMatch && !globalMatch) continue;
          const mapped = mapLegacyPermissionsToCapabilities(item.manifest.permissions);
          if (!mapped) {
            skippedUncertain.push(`user:${item.id}`);
            continue;
          }
          const existingLocal = manager.latestApprovedGrant('user', workspaceId, item.id, {
            allowGlobalUserGrant: false,
          });
          if (localMatch && !existingLocal) {
            manager.recordApproval({
              scope: 'user',
              workspaceId,
              manifest: item.manifest,
              contentHash: item.integrity,
              allWorkspaces: false,
              migratedFromLegacy: true,
            });
            migratedUserGrants++;
          }
          const existingGlobal = readGrants(userGrantsKey).find(
            (row) => row.scope === 'user' && row.workspaceId === '*' && row.moduleId === item.id,
          );
          if (globalMatch && !existingGlobal) {
            manager.recordApproval({
              scope: 'user',
              workspaceId: '*',
              manifest: item.manifest,
              contentHash: item.integrity,
              allWorkspaces: true,
              migratedFromLegacy: true,
            });
            migratedUserGrants++;
          }
        }
      }

      marker.workspaces[workspaceId] = {
        migratedAt: new Date().toISOString(),
        workspaceGrants: migratedWorkspaceGrants,
        userGrants: migratedUserGrants,
      };
      writeMarker(marker);

      return {
        alreadyMigrated: false,
        migratedWorkspaceGrants,
        migratedUserGrants,
        skippedUncertain,
      };
    },

    async ensureApprovedWithKernelUi({
      scope,
      workspaceId,
      pkg,
      contentHash,
      pathScopes,
      allowNonWideningCarryover = scope === 'user',
      allWorkspaces = false,
      presenter,
      signal,
    }) {
      if (pkg.manifest.manifestVersion !== 2) {
        return {
          approved: true,
          prompted: false,
          decision: {
            requiresApproval: false,
            operation: 'install',
            reason: 'exact-hash-approved',
            widenedCapabilities: [],
            widenedOrigins: [],
            widenedCommands: [],
            requiredCapabilities: [],
          },
        };
      }

      const previousGrant = manager.latestApprovedGrant(scope, workspaceId, pkg.manifest.id, {
        allowGlobalUserGrant: scope === 'user',
      });
      const decision = evaluatePluginApprovalDecision({
        scope,
        manifest: pkg.manifest,
        contentHash,
        previousGrant,
        allowNonWideningCarryover,
      });

      if (!decision.requiresApproval) {
        if (decision.reason === 'capabilities-unchanged') {
          manager.recordApproval({
            scope,
            workspaceId,
            manifest: pkg.manifest,
            contentHash,
            allWorkspaces: scope === 'user' && (allWorkspaces || previousGrant?.workspaceId === '*'),
          });
        }
        return { approved: true, prompted: false, decision };
      }

      const approved = await requestKernelPluginApproval(pkg, {
        operation: decision.operation,
        origin: scope === 'workspace' ? 'workspace' : 'user',
        pathScopes,
        presenter,
        signal,
      });

      if (approved) {
        manager.recordApproval({
          scope,
          workspaceId,
          manifest: pkg.manifest,
          contentHash,
          allWorkspaces: scope === 'user' && allWorkspaces,
        });
      }

      return { approved, prompted: true, decision };
    },
  };

  return manager;
}
