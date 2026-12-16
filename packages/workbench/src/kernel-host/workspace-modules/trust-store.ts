// SPDX-License-Identifier: Apache-2.0
import {
  isValidContentHash,
  isValidWorkspaceModuleId,
  isWorkspaceModuleTrusted,
  pruneStaleWorkspaceModuleTrust,
  type WorkspaceModuleTrustKey,
  type WorkspaceModuleTrustRecord,
} from '@tano.page/protocol';
import { createApplicationStorage } from '../../platform/application-storage';

export const WORKSPACE_MODULE_TRUST_STORAGE_KEY = 'tano.kernel.workspace-trust.v1';

interface PersistedTrustPayload {
  version: 1;
  records: WorkspaceModuleTrustRecord[];
}

export interface WorkspaceModuleTrustStore {
  list(): WorkspaceModuleTrustRecord[];
  listForWorkspace(workspaceId: string): WorkspaceModuleTrustRecord[];
  isTrusted(key: WorkspaceModuleTrustKey): boolean;
  decision(key: WorkspaceModuleTrustKey): 'approved' | 'denied' | undefined;
  latestApprovedHash(workspaceId: string, moduleId: string): string | undefined;
  approve(key: WorkspaceModuleTrustKey, approvedCapabilities?: readonly string[]): WorkspaceModuleTrustRecord;
  deny(key: WorkspaceModuleTrustKey): WorkspaceModuleTrustRecord;
  revoke(workspaceId: string, moduleId: string): void;
  pruneStale(workspaceId: string, activeHashes: ReadonlyMap<string, string>): number;
}

function isValidRecord(value: unknown): value is WorkspaceModuleTrustRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.workspaceId === 'string' &&
    row.workspaceId.length > 0 &&
    row.workspaceId.length <= 128 &&
    isValidWorkspaceModuleId(row.moduleId) &&
    isValidContentHash(row.contentHash) &&
    (row.decision === 'approved' || row.decision === 'denied') &&
    typeof row.decidedAt === 'string' &&
    row.decidedAt.length > 0
  );
}

/**
 * Device-local Workspace Trust store persisted exclusively in application data storage
 * (never written into `.tano/`). Authorizations are strictly bound to
 * `(workspaceId, moduleId, contentHash)`.
 */
export function createWorkspaceModuleTrustStore(
  storage: Pick<Storage, 'getItem' | 'setItem'> = createApplicationStorage(),
  storageKey = WORKSPACE_MODULE_TRUST_STORAGE_KEY,
): WorkspaceModuleTrustStore {
  function read(): WorkspaceModuleTrustRecord[] {
    try {
      const raw = storage.getItem(storageKey);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as Partial<PersistedTrustPayload>;
      if (parsed?.version !== 1 || !Array.isArray(parsed.records)) return [];
      return parsed.records.filter(isValidRecord);
    } catch {
      return [];
    }
  }

  function write(records: WorkspaceModuleTrustRecord[]): void {
    const payload: PersistedTrustPayload = { version: 1, records };
    storage.setItem(storageKey, JSON.stringify(payload));
  }

  function upsert(record: WorkspaceModuleTrustRecord): WorkspaceModuleTrustRecord {
    const next = read().filter(
      (existing) =>
        !(
          existing.workspaceId === record.workspaceId &&
          existing.moduleId === record.moduleId &&
          existing.contentHash === record.contentHash
        ),
    );
    next.push(record);
    write(next);
    return record;
  }

  return {
    list() {
      return read();
    },
    listForWorkspace(workspaceId) {
      return read().filter((record) => record.workspaceId === workspaceId);
    },
    isTrusted(key) {
      return isWorkspaceModuleTrusted(read(), key);
    },
    decision(key) {
      const matched = read().find(
        (record) =>
          record.workspaceId === key.workspaceId &&
          record.moduleId === key.moduleId &&
          record.contentHash === key.contentHash,
      );
      return matched?.decision;
    },
    latestApprovedHash(workspaceId, moduleId) {
      const records = read().filter(
        (record) =>
          record.workspaceId === workspaceId &&
          record.moduleId === moduleId &&
          record.decision === 'approved',
      );
      return records.at(-1)?.contentHash;
    },
    approve(key, approvedCapabilities) {
      if (!key.workspaceId || !isValidWorkspaceModuleId(key.moduleId) || !isValidContentHash(key.contentHash)) {
        throw new Error('工作区模块信任键无效');
      }
      return upsert({
        workspaceId: key.workspaceId,
        moduleId: key.moduleId,
        contentHash: key.contentHash,
        decision: 'approved',
        decidedAt: new Date().toISOString(),
        ...(approvedCapabilities?.length ? { approvedCapabilities: [...approvedCapabilities] } : {}),
      });
    },
    deny(key) {
      if (!key.workspaceId || !isValidWorkspaceModuleId(key.moduleId) || !isValidContentHash(key.contentHash)) {
        throw new Error('工作区模块信任键无效');
      }
      return upsert({
        workspaceId: key.workspaceId,
        moduleId: key.moduleId,
        contentHash: key.contentHash,
        decision: 'denied',
        decidedAt: new Date().toISOString(),
      });
    },
    revoke(workspaceId, moduleId) {
      const current = read();
      const filtered = current.filter(
        (record) => !(record.workspaceId === workspaceId && record.moduleId === moduleId),
      );
      if (filtered.length !== current.length) write(filtered);
    },
    pruneStale(workspaceId, activeHashes) {
      const current = read();
      const pruned = pruneStaleWorkspaceModuleTrust(current, workspaceId, activeHashes);
      const removed = current.length - pruned.length;
      if (removed > 0) write(pruned);
      return removed;
    },
  };
}
