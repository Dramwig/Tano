// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import { computed, shallowRef } from 'vue';

export type SyncBackendKind = 'git' | 'cloud' | (string & {});

export interface SyncBackendStatus {
  readonly backend: SyncBackendKind | null;
  readonly active: boolean;
  readonly busy: boolean;
  readonly lastSynced: number | null;
  readonly message: string;
  readonly error: string;
  readonly conflicts: readonly string[];
}

export interface SyncBackendEnableConfig {
  readonly remote?: string;
  readonly [key: string]: unknown;
}

/**
 * Capability contract for workspace synchronization backends (`sync.backend`).
 * Registered by trusted sync modules (e.g. `tano.git`, future cloud sync module)
 * and consumed optionally by the workbench shell through `WorkspaceSyncArbitrator`.
 * Never exposed to sandboxed modules.
 */
export interface SyncBackendCapability {
  readonly id: SyncBackendKind;
  readonly label: string;
  /** Returns whether this backend can operate on the given workspace right now. */
  isAvailable(workspaceId: string): boolean;
  /** Queries the current status snapshot for the workspace. */
  status(workspaceId: string): Promise<SyncBackendStatus>;
  /** Enables and configures this backend for the workspace. */
  enable(workspaceId: string, config?: SyncBackendEnableConfig): Promise<SyncBackendStatus>;
  /** Disables this backend for the workspace without deleting workspace files or repo history. */
  disable(workspaceId: string): Promise<SyncBackendStatus>;
  /** Runs an immediate synchronization cycle (flushing drafts before committing/pushing). */
  syncNow(workspaceId: string): Promise<SyncBackendStatus>;
  /** Returns unresolved conflict paths for the workspace. */
  conflicts(workspaceId: string): Promise<readonly string[]>;
  /** Optional UI entry to open this backend's management dialog/panel. */
  openPanel?(workspaceId?: string, tab?: 'git' | 'sync'): void;
}

export interface WorkspaceSyncArbitrator {
  readonly backends: { readonly value: readonly SyncBackendCapability[] };
  /** Registers a sync backend provider. The returned disposer withdraws it on module unload. */
  register(backend: SyncBackendCapability): () => void;
  /** Returns a registered backend by ID, if present. */
  get(id: SyncBackendKind): SyncBackendCapability | undefined;
  /** Returns all backends currently available for the given workspace. */
  availableBackends(workspaceId: string): readonly SyncBackendCapability[];
  /** Returns whether at least one sync backend is available for the workspace. */
  hasAvailableBackend(workspaceId: string): boolean;
  /** Returns the currently claimed active backend ID for a workspace (if known). */
  activeBackendId(workspaceId: string): SyncBackendKind | null;
  /** Records observed backend ownership (e.g. after reading durable native state on startup). */
  observeActive(workspaceId: string, backendId: SyncBackendKind | null): void;
  /** Configures a predicate indicating whether realtime collaboration is currently active. */
  setCollaborationChecker(checker?: () => boolean): () => void;
  /** Asserts that `backendId` is allowed to own synchronization for `workspaceId`. */
  assertExclusive(workspaceId: string, backendId: SyncBackendKind): void;
  /** Enables a backend after enforcing single-backend mutual exclusion. */
  enable(
    workspaceId: string,
    backendId: SyncBackendKind,
    config?: SyncBackendEnableConfig,
  ): Promise<SyncBackendStatus>;
  /** Disables a backend and releases workspace ownership. */
  disable(workspaceId: string, backendId: SyncBackendKind): Promise<SyncBackendStatus>;
  /** Triggers immediate sync after enforcing mutual exclusion. */
  syncNow(workspaceId: string, backendId: SyncBackendKind): Promise<SyncBackendStatus>;
  /** Reads status from the specified (or primary available) backend. */
  status(workspaceId: string, backendId?: SyncBackendKind): Promise<SyncBackendStatus | undefined>;
  /** Lists conflicts from the specified (or primary available) backend. */
  conflicts(workspaceId: string, backendId?: SyncBackendKind): Promise<readonly string[]>;
  /** Opens the management UI for the active or first available sync backend. */
  openPanel(workspaceId: string, backendId?: SyncBackendKind, tab?: 'git' | 'sync'): boolean;
}

export function createWorkspaceSyncArbitrator(): WorkspaceSyncArbitrator {
  const registered = shallowRef<readonly SyncBackendCapability[]>([]);
  const activeByWorkspace = shallowRef<ReadonlyMap<string, SyncBackendKind>>(new Map());
  let isCollaborationActive: (() => boolean) | undefined;

  function get(id: SyncBackendKind): SyncBackendCapability | undefined {
    return registered.value.find((item) => item.id === id);
  }

  function availableBackends(workspaceId: string): readonly SyncBackendCapability[] {
    if (!workspaceId) return [];
    return registered.value.filter((item) => item.isAvailable(workspaceId));
  }

  function activeBackendId(workspaceId: string): SyncBackendKind | null {
    return activeByWorkspace.value.get(workspaceId) ?? null;
  }

  function observeActive(workspaceId: string, backendId: SyncBackendKind | null): void {
    if (!workspaceId) return;
    const current = activeByWorkspace.value.get(workspaceId) ?? null;
    if (current === backendId) return;
    const next = new Map(activeByWorkspace.value);
    if (backendId === null) next.delete(workspaceId);
    else next.set(workspaceId, backendId);
    activeByWorkspace.value = next;
  }

  function assertExclusive(workspaceId: string, backendId: SyncBackendKind): void {
    if (backendId !== 'cloud' && isCollaborationActive?.()) {
      throw new Error('请先断开云端文件同步与实时协作，再启用 Git 同步');
    }
    const owner = activeByWorkspace.value.get(workspaceId);
    if (owner && owner !== backendId) {
      if (owner === 'cloud') {
        throw new Error('请先断开 Tano 云端文件同步');
      }
      if (owner === 'git') {
        throw new Error('请先在工作区同步中停用 Git 后端');
      }
      throw new Error(`同一工作区只允许启用一个同步后端，请先停用 ${owner}`);
    }
  }

  // A provider object can be re-used across activations. Capture the registration
  // itself before dispatch so a retired result cannot claim a new session.
  const registrations = new Map<SyncBackendKind, symbol>();
  function guardRegistration(backend: SyncBackendCapability, id: string) {
    const registration = registrations.get(backend.id);
    return () => {
      if (!registration || !backend.isAvailable(id) || registration !== registrations.get(backend.id)) {
        throw new Error('同步后端或工作区已切换');
      }
    };
  }

  function updateOwner(id: string, backend: SyncBackendCapability, result: SyncBackendStatus) {
    const owner = activeBackendId(id);
    if (!result.error && !result.busy && (!owner || owner === backend.id)) observeActive(id, result.backend);
  }

  function pickBackend(
    workspaceId: string,
    backendId?: SyncBackendKind,
  ): SyncBackendCapability | undefined {
    if (backendId) {
      const candidate = get(backendId);
      return candidate?.isAvailable(workspaceId) ? candidate : undefined;
    }
    const activeId = activeBackendId(workspaceId);
    if (activeId) {
      const active = get(activeId);
      if (active?.isAvailable(workspaceId)) return active;
    }
    return availableBackends(workspaceId)[0];
  }

  return {
    backends: computed(() => registered.value),
    register(backend) {
      const registration = Symbol(backend.id);
      registrations.set(backend.id, registration);
      const next = [...registered.value.filter((item) => item.id !== backend.id), backend];
      registered.value = next;
      return () => {
        if (registrations.get(backend.id) === registration) {
          registrations.delete(backend.id);
          registered.value = registered.value.filter((item) => item !== backend);
        }
      };
    },
    get,
    availableBackends,
    hasAvailableBackend(workspaceId) {
      return availableBackends(workspaceId).length > 0;
    },
    activeBackendId,
    observeActive,
    setCollaborationChecker(checker) {
      isCollaborationActive = checker;
      return () => {
        if (isCollaborationActive === checker) isCollaborationActive = undefined;
      };
    },
    assertExclusive,
    async enable(workspaceId, backendId, config) {
      const backend = get(backendId);
      if (!backend || !backend.isAvailable(workspaceId)) {
        throw new Error(`同步后端 ${backendId} 当前不可用`);
      }
      assertExclusive(workspaceId, backendId);
      const guard = guardRegistration(backend, workspaceId);
      const result = await backend.enable(workspaceId, config);
      guard();
      updateOwner(workspaceId, backend, result);
      return result;
    },
    async disable(workspaceId, backendId) {
      const backend = get(backendId);
      if (!backend || !backend.isAvailable(workspaceId)) {
        throw new Error(`同步后端 ${backendId} 当前不可用`);
      }
      const guard = guardRegistration(backend, workspaceId);
      const result = await backend.disable(workspaceId);
      guard();
      updateOwner(workspaceId, backend, result);
      return result;
    },
    async syncNow(workspaceId, backendId) {
      const backend = get(backendId);
      if (!backend || !backend.isAvailable(workspaceId)) {
        throw new Error(`同步后端 ${backendId} 当前不可用`);
      }
      assertExclusive(workspaceId, backendId);
      const guard = guardRegistration(backend, workspaceId);
      const result = await backend.syncNow(workspaceId);
      guard();
      updateOwner(workspaceId, backend, result);
      return result;
    },
    async status(workspaceId, backendId) {
      const backend = pickBackend(workspaceId, backendId);
      if (!backend) return undefined;
      const guard = guardRegistration(backend, workspaceId);
      const result = await backend.status(workspaceId);
      guard();
      updateOwner(workspaceId, backend, result);
      return result;
    },
    async conflicts(workspaceId, backendId) {
      const backend = pickBackend(workspaceId, backendId);
      if (!backend) return [];
      const guard = guardRegistration(backend, workspaceId);
      const conflicts = await backend.conflicts(workspaceId);
      guard();
      return conflicts;
    },
    openPanel(workspaceId, backendId, tab) {
      const backend = pickBackend(workspaceId, backendId);
      if (!backend?.openPanel) return false;
      backend.openPanel(workspaceId, tab);
      return true;
    },
  };
}

const arbitrators = new WeakMap<Pinia, WorkspaceSyncArbitrator>();

export function useWorkspaceSyncArbitrator(
  explicitPinia?: Pinia | null,
): WorkspaceSyncArbitrator {
  const pinia = explicitPinia ?? getActivePinia();
  if (!pinia) {
    throw new Error('工作区同步仲裁器需要 Pinia 实例');
  }
  let arbitrator = arbitrators.get(pinia);
  if (!arbitrator) {
    arbitrator = createWorkspaceSyncArbitrator();
    arbitrators.set(pinia, arbitrator);
  }
  return arbitrator;
}
