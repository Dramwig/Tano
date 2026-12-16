// SPDX-License-Identifier: Apache-2.0
import {
  packageBytes,
  parseSandboxPackage,
  type InstallResult,
  type ModuleApproval,
  type SandboxedModulePackage,
  type StageResult,
} from '@tano.page/kernel';
import {
  WORKSPACE_MODULE_POLICY_PATH,
  evaluateWorkspaceModuleAccess,
  mergeWorkspaceModulePolicies,
  parsePluginPolicy,
  parseWorkspaceModulePath,
  parseWorkspaceModulePolicy,
  serializeWorkspaceModulePolicy,
  summarizeTanoCapabilities,
  workspaceModulePackagePath,
  workspacePluginPath,
  type Workspace,
  type WorkspaceAdapter,
  type WorkspaceModulePolicy,
  type WorkspacePluginPolicy,
} from '@tano.page/protocol';
import { createWorkspaceModuleTrustStore, type WorkspaceModuleTrustStore } from './trust-store';

export type WorkspaceModuleStatus =
  | 'pending-approval'
  | 'active'
  | 'denied'
  | 'disabled'
  | 'invalid'
  | 'failed';

export interface WorkspaceModuleEntry {
  moduleId: string;
  path: string;
  version?: string;
  contentHash?: string;
  status: WorkspaceModuleStatus;
  error?: string;
  pkg?: SandboxedModulePackage;
  capabilities: readonly string[];
  capabilitySummaries: readonly string[];
  previousApprovedHash?: string;
  hashChanged?: boolean;
}

export interface WorkspaceModulesSnapshot {
  workspaceId: string | null;
  policy: WorkspaceModulePolicy | null;
  modules: readonly WorkspaceModuleEntry[];
  pendingApprovals: readonly WorkspaceModuleEntry[];
  hashInvalidatedIds: readonly string[];
}

export interface WorkspaceModulePendingEvent {
  workspaceId: string;
  modules: readonly WorkspaceModuleEntry[];
  hashInvalidatedIds: readonly string[];
}

export interface WorkspaceModuleRuntimeKernel {
  stage(input: unknown): Promise<StageResult>;
  install(draftId: string, signal?: AbortSignal): Promise<InstallResult>;
  unload(id: string): Promise<void>;
}

export interface CreateWorkspaceModuleRuntimeOptions {
  kernel: WorkspaceModuleRuntimeKernel;
  adapter: Pick<WorkspaceAdapter, 'read' | 'write' | 'create'>;
  trustStore?: WorkspaceModuleTrustStore;
  onPendingApproval?(event: WorkspaceModulePendingEvent): void;
  onStateChange?(snapshot: WorkspaceModulesSnapshot): void;
}

export interface WorkspaceModuleRuntime {
  readonly trustStore: WorkspaceModuleTrustStore;
  snapshot(): WorkspaceModulesSnapshot;
  shouldAutoApproveRequest(request: ModuleApproval): boolean;
  syncWorkspace(workspace: Workspace | null): Promise<WorkspaceModulesSnapshot>;
  approveModule(moduleId: string, signal?: AbortSignal): Promise<{ ok: boolean; error?: string }>;
  denyModule(moduleId: string): Promise<void>;
  revokeModule(moduleId: string): Promise<void>;
  writeModulePackage(
    workspace: Workspace,
    pkg: SandboxedModulePackage,
  ): Promise<{ path: string; contentHash: string }>;
  writeModulePolicy(workspace: Workspace, policy: WorkspaceModulePolicy): Promise<void>;
  dispose(): Promise<void>;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Manages portable `.tano/modules/<moduleId>/` packages for the active workspace:
 * - Default-deny on open, clone, or collaborator sync (zero code runs before explicit approval)
 * - Strictly enforces `origin: 'workspace'` and `domain: 'sandboxed'`
 * - Immediately unloads & revokes authorization whenever a module's `contentHash` changes
 * - Persists trust exclusively in device-local application storage, never in `.tano/`
 */
export function createWorkspaceModuleRuntime(
  options: CreateWorkspaceModuleRuntimeOptions,
): WorkspaceModuleRuntime {
  const { kernel, adapter, onPendingApproval, onStateChange } = options;
  const trustStore = options.trustStore ?? createWorkspaceModuleTrustStore();

  let currentWorkspaceId: string | null = null;
  let currentPolicy: WorkspaceModulePolicy | null = null;
  let currentEntries: WorkspaceModuleEntry[] = [];
  let lastHashInvalidatedIds: string[] = [];
  /** moduleId -> active contentHash currently running in the kernel for currentWorkspaceId */
  const activeHashes = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function buildSnapshot(): WorkspaceModulesSnapshot {
    const modules = currentEntries.map((entry) => ({ ...entry }));
    const pendingApprovals = modules.filter((entry) => entry.status === 'pending-approval');
    return {
      workspaceId: currentWorkspaceId,
      policy: currentPolicy,
      modules,
      pendingApprovals,
      hashInvalidatedIds: [...lastHashInvalidatedIds],
    };
  }

  function emitState(): WorkspaceModulesSnapshot {
    const snap = buildSnapshot();
    onStateChange?.(snap);
    return snap;
  }

  async function unloadModuleSafe(moduleId: string): Promise<void> {
    activeHashes.delete(moduleId);
    try {
      await kernel.unload(moduleId);
    } catch {
      // Module may already be unloaded or failed during activation.
    }
  }

  async function unloadAllActive(): Promise<void> {
    const ids = [...activeHashes.keys()];
    for (const moduleId of ids) {
      await unloadModuleSafe(moduleId);
    }
  }

  async function readWorkspacePolicies(workspace: Workspace): Promise<WorkspaceModulePolicy | null> {
    const hasPrimary = workspace.files.some(
      (entry) => entry.kind === 'file' && entry.path === WORKSPACE_MODULE_POLICY_PATH,
    );
    const hasLegacy = workspace.files.some(
      (entry) => entry.kind === 'file' && entry.path === workspacePluginPath,
    );
    let primary: WorkspaceModulePolicy | null = null;
    let legacy: WorkspacePluginPolicy | null = null;
    if (hasPrimary) {
      try {
        const snapshot = await adapter.read(WORKSPACE_MODULE_POLICY_PATH);
        primary = parseWorkspaceModulePolicy(snapshot.content);
      } catch {
        primary = null;
      }
    }
    if (hasLegacy) {
      try {
        const snapshot = await adapter.read(workspacePluginPath);
        legacy = parsePluginPolicy(snapshot.content);
      } catch {
        legacy = null;
      }
    }
    if (!primary && !legacy) return null;
    return mergeWorkspaceModulePolicies(primary, legacy);
  }

  async function activateVerifiedPackage(
    workspaceId: string,
    entry: WorkspaceModuleEntry,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; phase?: string; error?: string }> {
    if (!entry.pkg || !entry.contentHash) {
      return { ok: false, error: '工作区模块包无效' };
    }
    // Re-assert sandboxed workspace origin before staging (defense in depth).
    const verified = parseSandboxPackage(entry.pkg, 'workspace');
    const staged = await kernel.stage(verified);
    if (!staged.ok) {
      return { ok: false, phase: staged.phase, error: staged.error };
    }
    if (staged.hash !== entry.contentHash) {
      return { ok: false, phase: 'stage', error: '模块内容摘要校验不一致' };
    }
    const installed = await kernel.install(staged.draftId, signal);
    if (!installed.ok) {
      return { ok: false, phase: installed.phase, error: installed.error };
    }
    if (currentWorkspaceId === workspaceId) {
      activeHashes.set(entry.moduleId, entry.contentHash);
    } else {
      await unloadModuleSafe(entry.moduleId);
      return { ok: false, error: '工作区已切换' };
    }
    return { ok: true };
  }

  async function syncWorkspaceInternal(workspace: Workspace | null): Promise<WorkspaceModulesSnapshot> {
    if (!workspace) {
      await unloadAllActive();
      currentWorkspaceId = null;
      currentPolicy = null;
      currentEntries = [];
      lastHashInvalidatedIds = [];
      return emitState();
    }

    if (currentWorkspaceId !== workspace.id) {
      await unloadAllActive();
      currentWorkspaceId = workspace.id;
    }

    const policy = await readWorkspacePolicies(workspace);
    currentPolicy = policy;

    const packageFiles = workspace.files
      .filter((entry) => entry.kind === 'file')
      .map((entry) => ({ entry, parsed: parseWorkspaceModulePath(entry.path) }))
      .filter(
        (item): item is { entry: (typeof workspace.files)[number]; parsed: { moduleId: string; kind: 'package' } } =>
          item.parsed?.kind === 'package',
      )
      .sort((a, b) => a.parsed.moduleId.localeCompare(b.parsed.moduleId));

    const discoveredHashes = new Map<string, string>();
    const hashInvalidatedIds: string[] = [];
    const nextEntries: WorkspaceModuleEntry[] = [];

    for (const { entry: fileEntry, parsed } of packageFiles) {
      const moduleId = parsed.moduleId;
      try {
        const snapshot = await adapter.read(fileEntry.path);
        const rawJson: unknown = JSON.parse(snapshot.content);
        const pkg = parseSandboxPackage(rawJson, 'workspace');
        if (pkg.manifest.id !== moduleId) {
          throw new Error(`模块目录名「${moduleId}」与 manifest.id「${pkg.manifest.id}」不一致`);
        }
        const contentHash = await sha256Hex(packageBytes(pkg));
        discoveredHashes.set(moduleId, contentHash);

        const previousApprovedHash = trustStore.latestApprovedHash(workspace.id, moduleId);
        const runningHash = activeHashes.get(moduleId);
        const hashChanged =
          (previousApprovedHash !== undefined && previousApprovedHash !== contentHash) ||
          (runningHash !== undefined && runningHash !== contentHash);
        if (hashChanged) {
          hashInvalidatedIds.push(moduleId);
        }

        const capabilities = (pkg.manifest.requires ?? []).map((req) => req.name);
        const capabilitySummaries = summarizeTanoCapabilities(pkg.manifest.requires ?? []);

        const trustRecords = trustStore.listForWorkspace(workspace.id);
        const decision = evaluateWorkspaceModuleAccess({
          scope: 'workspace',
          moduleId,
          executable: true,
          contentHash,
          workspaceId: workspace.id,
          policy,
          trustRecords,
        });

        let status: WorkspaceModuleStatus;
        if (decision.reason === 'disabled-by-workspace') {
          status = 'disabled';
        } else if (decision.allowed) {
          status = 'active';
        } else {
          const explicitDecision = trustStore.decision({
            workspaceId: workspace.id,
            moduleId,
            contentHash,
          });
          status = explicitDecision === 'denied' ? 'denied' : 'pending-approval';
        }

        nextEntries.push({
          moduleId,
          path: fileEntry.path,
          version: pkg.manifest.version,
          contentHash,
          status,
          pkg,
          capabilities,
          capabilitySummaries,
          ...(previousApprovedHash ? { previousApprovedHash } : {}),
          ...(hashChanged ? { hashChanged: true } : {}),
        });
      } catch (error) {
        nextEntries.push({
          moduleId,
          path: fileEntry.path,
          status: 'invalid',
          error: error instanceof Error ? error.message : String(error),
          capabilities: [],
          capabilitySummaries: [],
        });
      }
    }

    // 1. Immediately unload any active module that disappeared, changed hash, became invalid/disabled/denied.
    const nextById = new Map(nextEntries.map((entry) => [entry.moduleId, entry]));
    for (const [runningId, runningHash] of [...activeHashes.entries()]) {
      const candidate = nextById.get(runningId);
      if (!candidate || candidate.status !== 'active' || candidate.contentHash !== runningHash) {
        await unloadModuleSafe(runningId);
      }
    }

    // 1.5 Read-only compatibility adapter for legacy `.tano/plugins.tano.json` executable rules (ADR 0002 D7):
    // Keep their current contentHash in `discoveredHashes` so Workspace Trust stays shared with
    // `WorkspacePluginHost` without being pruned, and immediately flag collaborator hash updates.
    for (const rule of policy?.modules ?? []) {
      if (rule.sourceKind !== 'legacy-plugin' || !rule.executable || !rule.contentHash) continue;
      if (discoveredHashes.has(rule.id)) continue;
      discoveredHashes.set(rule.id, rule.contentHash);
      const previousApprovedHash = trustStore.latestApprovedHash(workspace.id, rule.id);
      if (previousApprovedHash !== undefined && previousApprovedHash !== rule.contentHash) {
        hashInvalidatedIds.push(rule.id);
      }
    }

    // 2. Immediately prune stale trust records whose contentHash no longer matches the workspace files.
    trustStore.pruneStale(workspace.id, discoveredHashes);

    // 3. Only activate modules that are ALREADY explicitly approved for this exact (workspaceId, moduleId, contentHash).
    for (const entry of nextEntries) {
      if (entry.status !== 'active' || !entry.contentHash) continue;
      if (activeHashes.get(entry.moduleId) === entry.contentHash) continue;
      const result = await activateVerifiedPackage(workspace.id, entry);
      if (!result.ok) {
        entry.status = 'failed';
        entry.error = result.error ?? '工作区模块启动失败';
      }
    }

    currentEntries = nextEntries;
    lastHashInvalidatedIds = hashInvalidatedIds;
    const snap = emitState();

    if (snap.pendingApprovals.length > 0) {
      onPendingApproval?.({
        workspaceId: workspace.id,
        modules: snap.pendingApprovals,
        hashInvalidatedIds: snap.hashInvalidatedIds,
      });
    }

    return snap;
  }

  return {
    trustStore,

    snapshot() {
      return buildSnapshot();
    },

    shouldAutoApproveRequest(request) {
      if (!currentWorkspaceId || request.manifest.origin !== 'workspace') return false;
      return trustStore.isTrusted({
        workspaceId: currentWorkspaceId,
        moduleId: request.manifest.id,
        contentHash: request.hash,
      });
    },

    syncWorkspace(workspace) {
      return enqueue(() => syncWorkspaceInternal(workspace));
    },

    approveModule(moduleId, signal) {
      return enqueue(async () => {
        if (!currentWorkspaceId) return { ok: false, error: '当前未打开工作区' };
        const entry = currentEntries.find((candidate) => candidate.moduleId === moduleId);
        if (!entry || !entry.pkg || !entry.contentHash) {
          return { ok: false, error: `未找到有效的工作区模块：${moduleId}` };
        }
        if (entry.status === 'disabled') {
          return { ok: false, error: '此模块已被工作区策略禁用' };
        }
        const workspaceId = currentWorkspaceId;
        const result = await activateVerifiedPackage(workspaceId, entry, signal);
        if (!result.ok) {
          if (result.phase === 'approval') {
            trustStore.deny({ workspaceId, moduleId, contentHash: entry.contentHash });
            entry.status = 'denied';
          } else {
            entry.status = 'failed';
            entry.error = result.error;
          }
          emitState();
          return { ok: false, error: result.error };
        }
        trustStore.approve(
          { workspaceId, moduleId, contentHash: entry.contentHash },
          entry.capabilities,
        );
        entry.status = 'active';
        entry.error = undefined;
        entry.hashChanged = false;
        emitState();
        return { ok: true };
      });
    },

    denyModule(moduleId) {
      return enqueue(async () => {
        if (!currentWorkspaceId) return;
        const entry = currentEntries.find((candidate) => candidate.moduleId === moduleId);
        await unloadModuleSafe(moduleId);
        if (entry?.contentHash) {
          trustStore.deny({
            workspaceId: currentWorkspaceId,
            moduleId,
            contentHash: entry.contentHash,
          });
          entry.status = 'denied';
        }
        emitState();
      });
    },

    revokeModule(moduleId) {
      return enqueue(async () => {
        if (!currentWorkspaceId) return;
        await unloadModuleSafe(moduleId);
        trustStore.revoke(currentWorkspaceId, moduleId);
        const entry = currentEntries.find((candidate) => candidate.moduleId === moduleId);
        if (entry && entry.status !== 'invalid' && entry.status !== 'disabled') {
          entry.status = 'pending-approval';
        }
        emitState();
      });
    },

    async writeModulePackage(workspace, pkg) {
      const verified = parseSandboxPackage(pkg, 'workspace');
      const path = workspaceModulePackagePath(verified.manifest.id);
      const serialized = `${JSON.stringify(verified, null, 2)}\n`;
      const contentHash = await sha256Hex(packageBytes(verified));
      const exists = workspace.files.some((entry) => entry.kind === 'file' && entry.path === path);
      if (exists) {
        const base = await adapter.read(path);
        const writeResult = await adapter.write(path, serialized, base.hash);
        if (writeResult.status !== 'saved') {
          throw new Error('写入工作区模块包发生冲突，请刷新后重试');
        }
      } else {
        await adapter.create(path, serialized);
      }
      return { path, contentHash };
    },

    async writeModulePolicy(workspace, policy) {
      const serialized = serializeWorkspaceModulePolicy(policy);
      const exists = workspace.files.some(
        (entry) => entry.kind === 'file' && entry.path === WORKSPACE_MODULE_POLICY_PATH,
      );
      if (exists) {
        const base = await adapter.read(WORKSPACE_MODULE_POLICY_PATH);
        const writeResult = await adapter.write(WORKSPACE_MODULE_POLICY_PATH, serialized, base.hash);
        if (writeResult.status !== 'saved') {
          throw new Error('写入工作区模块策略发生冲突，请刷新后重试');
        }
      } else {
        await adapter.create(WORKSPACE_MODULE_POLICY_PATH, serialized);
      }
    },

    dispose() {
      return enqueue(async () => {
        await unloadAllActive();
        currentWorkspaceId = null;
        currentPolicy = null;
        currentEntries = [];
        lastHashInvalidatedIds = [];
      });
    },
  };
}
