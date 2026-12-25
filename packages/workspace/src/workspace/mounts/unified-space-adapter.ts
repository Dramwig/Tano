// SPDX-License-Identifier: Apache-2.0
import {
  nativeListen as listen,
  nativeOpenDialog as chooseDirectory,
} from '@tano.page/workbench/platform/native-bridge';
import {
  isRemoteWorkspacePath,
  isWorkspaceInternalPath,
  type BatchReadItem,
  type CreateDocumentOptions,
  type FileChangeRequest,
  type FileEntry,
  type FileSnapshot,
  type RecentWorkspace,
  type SearchHit,
  type Workspace,
  type WorkspaceAdapter,
  type WorkspaceSession,
  type WriteResult,
} from '@tano.page/protocol';
import { mobile } from '@tano.page/workbench/platform';
import { workspaceInvoke as invoke } from '../distro/native';
import {
  ensureRootMounted,
  loadMountedSpacePreferences,
  saveMountedSpacePreferences,
  unmountRootFromSpace,
} from './mounted-roots';

export const PERSONAL_SPACE_ID = 'tano-personal-space';
export const MOUNT_ENTRY_ID_PREFIX = 'mount:';

export interface MountedFolderState {
  id: string;
  name: string;
  prefix: string;
  path: string;
  workspace: Workspace;
  mode: 'local' | 'ssh';
}

interface MountPathResolution {
  mount: MountedFolderState;
  relativePath: string;
  isRoot: boolean;
}

let activeUnifiedSpace: UnifiedSpaceAdapter | null = null;

export function getActiveUnifiedSpace(): UnifiedSpaceAdapter | null {
  return activeUnifiedSpace;
}

export function isMountRootEntryId(entryId: string): boolean {
  return entryId.startsWith(MOUNT_ENTRY_ID_PREFIX);
}

export function mountIdFromEntryId(entryId: string): string | null {
  return isMountRootEntryId(entryId) ? entryId.slice(MOUNT_ENTRY_ID_PREFIX.length) : null;
}

/**
 * Translates a unified-space `(workspaceId, virtualPath)` pair into the real
 * backing mount's `(mountId, relativePath)` for native attachment/file commands.
 */
export function resolveUnifiedMountPath(
  workspaceId: string,
  virtualPath: string,
): { workspaceId: string; path: string } {
  if (workspaceId !== PERSONAL_SPACE_ID || !activeUnifiedSpace) {
    return { workspaceId, path: virtualPath };
  }
  const resolved = activeUnifiedSpace.resolveMount(virtualPath);
  if (!resolved) return { workspaceId, path: virtualPath };
  return { workspaceId: resolved.mount.id, path: resolved.relativePath };
}

function isRemotePath(path: string): boolean {
  return Boolean(isRemoteWorkspacePath(path));
}

function uniquePrefix(baseName: string, used: Set<string>): string {
  const clean = baseName.replace(/[\\/]+/g, ' ').trim() || '文件夹';
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  for (let i = 2; ; i += 1) {
    const candidate = `${clean} (${i})`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

function allocateSpaceEntryId(rawId: string, used: Set<string>): string {
  if (!used.has(rawId)) {
    used.add(rawId);
    return rawId;
  }
  // Keep 6-char hex document IDs valid for protocol consumers (suggestions/comments/layout).
  const isHex6 = /^[0-9a-f]{6}$/i.test(rawId);
  if (isHex6) {
    let seed = Number.parseInt(rawId, 16);
    for (let attempt = 1; attempt <= 4096; attempt += 1) {
      seed = (seed + 0x9e3779) & 0xffffff;
      const candidate = seed.toString(16).padStart(6, '0');
      if (!used.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
  }
  for (let i = 2; ; i += 1) {
    const candidate = `${rawId}-${i}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

/**
 * Single personal space backed by a concurrent multi-mount session pool.
 * Every bound local/remote folder is mounted as an equal top-level directory
 * inside one unified `Workspace`, with zero active-vs-inactive workspace split.
 */
export class UnifiedSpaceAdapter implements WorkspaceAdapter {
  readonly mode = 'desktop' as const;
  private mounts = new Map<string, MountedFolderState>();
  private prefixToMountId = new Map<string, string>();
  private fileIdToMountId = new Map<string, string>();
  private watchCallbacks = new Set<() => void>();

  constructor() {
    activeUnifiedSpace = this;
  }

  private get storage(): Storage | null {
    return typeof window !== 'undefined' ? window.localStorage : null;
  }

  selectWorkspacePath = mobile
    ? undefined
    : async (): Promise<string | null> => {
        const path = await chooseDirectory({
          directory: true,
          multiple: false,
          title: '选择要添加到空间的文件夹',
        });
        return typeof path === 'string' ? path : null;
      };

  listMounts(): MountedFolderState[] {
    const prefs = loadMountedSpacePreferences(this.storage);
    const ordered: MountedFolderState[] = [];
    const seen = new Set<string>();
    for (const id of prefs.order) {
      const mount = this.mounts.get(id);
      if (mount && !seen.has(id)) {
        ordered.push(mount);
        seen.add(id);
      }
    }
    for (const mount of this.mounts.values()) {
      if (!seen.has(mount.id)) {
        ordered.push(mount);
        seen.add(mount.id);
      }
    }
    return ordered;
  }

  getMount(mountId: string): MountedFolderState | undefined {
    return this.mounts.get(mountId);
  }

  async revealMount(mountId: string): Promise<void> {
    if (!this.mounts.has(mountId)) return;
    await invoke<void>('reveal_workspace', { workspaceId: mountId });
  }

  createMountArchiveAdapter(mountId: string): WorkspaceAdapter | null {
    if (!this.mounts.has(mountId)) return null;
    return {
      mode: 'desktop',
      open: async () => this.mounts.get(mountId)?.workspace ?? null,
      refresh: async () => invoke<Workspace>('refresh_workspace', { workspaceId: mountId }),
      read: async (path: string) =>
        invoke<FileSnapshot>('read_document', { workspaceId: mountId, path }),
      write: async () => {
        throw new Error('归档适配器为只读');
      },
      create: async () => {
        throw new Error('归档适配器为只读');
      },
      createFolder: async () => {
        throw new Error('归档适配器为只读');
      },
      rename: async () => {
        throw new Error('归档适配器为只读');
      },
      move: async () => {
        throw new Error('归档适配器为只读');
      },
      remove: async () => {
        throw new Error('归档适配器为只读');
      },
      reveal: async () => this.revealMount(mountId),
      watch: async () => () => {},
    };
  }

  private rebuildPrefixIndex() {
    this.prefixToMountId.clear();
    const used = new Set<string>();
    for (const mount of this.listMounts()) {
      mount.prefix = uniquePrefix(mount.name, used);
      this.prefixToMountId.set(mount.prefix, mount.id);
    }
  }

  private primaryMount(): MountedFolderState | undefined {
    return this.listMounts()[0];
  }

  resolveMount(virtualPath: string): MountPathResolution | null {
    if (!virtualPath || isWorkspaceInternalPath(virtualPath)) {
      if (virtualPath) {
        const docIdMatch = /(?:^|\/)([0-9a-f]{6})\.(?:json|md)$/i.exec(virtualPath);
        if (docIdMatch) {
          const ownerId = this.fileIdToMountId.get(docIdMatch[1].toLowerCase());
          const owner = ownerId ? this.mounts.get(ownerId) : undefined;
          if (owner) return { mount: owner, relativePath: virtualPath, isRoot: false };
        }
      }
      const primary = this.primaryMount();
      return primary ? { mount: primary, relativePath: virtualPath, isRoot: false } : null;
    }
    const normalized = virtualPath.replace(/^\/+/, '');
    const slash = normalized.indexOf('/');
    const head = slash === -1 ? normalized : normalized.slice(0, slash);
    const tail = slash === -1 ? '' : normalized.slice(slash + 1);
    const mountId = this.prefixToMountId.get(head);
    if (!mountId) return null;
    const mount = this.mounts.get(mountId);
    if (!mount) return null;
    return { mount, relativePath: tail, isRoot: slash === -1 };
  }

  private requireMount(virtualPath: string, allowRoot = false): MountPathResolution {
    const resolved = this.resolveMount(virtualPath);
    if (!resolved) {
      throw new Error(`未找到所属目录：${virtualPath}`);
    }
    if (resolved.isRoot && !allowRoot) {
      throw new Error('请先选择该文件夹内部的路径');
    }
    return resolved;
  }

  private buildUnifiedWorkspace(): Workspace {
    this.rebuildPrefixIndex();
    this.fileIdToMountId.clear();
    const ordered = this.listMounts();
    const files: FileEntry[] = [];
    const usedIds = new Set<string>();
    const primary = ordered[0];

    for (const mount of ordered) {
      const rootId = `${MOUNT_ENTRY_ID_PREFIX}${mount.id}`;
      usedIds.add(rootId);
      files.push({
        id: rootId,
        path: mount.prefix,
        name: mount.prefix,
        kind: 'directory',
        size: 0,
        modified: 0,
        readOnly: mount.workspace.readOnly,
      });

      for (const entry of mount.workspace.files) {
        if (isWorkspaceInternalPath(entry.path)) {
          // Expose primary mount's `.tano/` files at space root so settings/objects continue working.
          if (mount === primary) {
            files.push(entry);
          }
          continue;
        }
        const entryId = allocateSpaceEntryId(entry.id, usedIds);
        this.fileIdToMountId.set(entryId.toLowerCase(), mount.id);
        files.push({
          ...entry,
          id: entryId,
          path: `${mount.prefix}/${entry.path}`,
        });
      }
    }

    return {
      id: PERSONAL_SPACE_ID,
      name: '我的空间',
      path: primary?.path ?? '',
      files,
      canDelete: false,
    };
  }

  private async mountSingleLocal(path: string): Promise<MountedFolderState> {
    const ws = await invoke<Workspace>('mount_workspace', { path });
    const existing = this.mounts.get(ws.id);
    const state: MountedFolderState = {
      id: ws.id,
      name: ws.name,
      prefix: existing?.prefix ?? ws.name,
      path: ws.path,
      workspace: ws,
      mode: 'local',
    };
    this.mounts.set(ws.id, state);
    const prefs = ensureRootMounted(loadMountedSpacePreferences(this.storage), ws.id);
    saveMountedSpacePreferences(prefs, this.storage);
    return state;
  }

  async mountFolder(path?: string): Promise<MountedFolderState | null> {
    const targetPath = path ?? (await this.selectWorkspacePath?.());
    if (typeof targetPath !== 'string' || !targetPath) return null;
    const mounted = await this.mountSingleLocal(targetPath);
    this.rebuildPrefixIndex();
    this.notifyWatchers();
    return mounted;
  }

  async unmountFolder(mountId: string): Promise<void> {
    if (!this.mounts.has(mountId)) return;
    await invoke<void>('unmount_workspace', { workspaceId: mountId });
    this.mounts.delete(mountId);
    const prefs = unmountRootFromSpace(loadMountedSpacePreferences(this.storage), mountId);
    saveMountedSpacePreferences(prefs, this.storage);
    this.rebuildPrefixIndex();
    this.notifyWatchers();
  }

  private notifyWatchers() {
    for (const cb of this.watchCallbacks) cb();
  }

  async open(savedPath?: string): Promise<Workspace | null> {
    // When already initialized in unified mode and user explicitly picks a folder,
    // mount it into the same space instead of replacing existing folders.
    if (savedPath && this.mounts.size > 0) {
      if (!isRemotePath(savedPath)) {
        await this.mountSingleLocal(savedPath);
      }
      return this.buildUnifiedWorkspace();
    }

    const prefs = loadMountedSpacePreferences(this.storage);
    const unmountedSet = new Set(prefs.unmounted);
    const pathsToMount: string[] = [];
    const seenPaths = new Set<string>();

    if (savedPath && !isRemotePath(savedPath)) {
      pathsToMount.push(savedPath);
      seenPaths.add(savedPath.toLowerCase());
    }

    try {
      const recent = await invoke<RecentWorkspace[]>('recent_workspaces');
      for (const item of recent) {
        if (unmountedSet.has(item.id)) continue;
        if (item.remote?.kind === 'ssh' || isRemotePath(item.path)) continue;
        const key = item.path.toLowerCase();
        if (seenPaths.has(key)) continue;
        seenPaths.add(key);
        pathsToMount.push(item.path);
      }
    } catch {
      /* Continue mounting any explicitly requested folder even if recent history is unavailable. */
    }

    if (pathsToMount.length > 0) {
      await Promise.allSettled(pathsToMount.map((p) => this.mountSingleLocal(p)));
    }

    return this.buildUnifiedWorkspace();
  }

  async close(): Promise<void> {
    const ids = [...this.mounts.keys()];
    await Promise.allSettled(ids.map((workspaceId) => invoke<void>('unmount_workspace', { workspaceId })));
    this.mounts.clear();
    this.prefixToMountId.clear();
  }

  recent = () => invoke<RecentWorkspace[]>('recent_workspaces');

  loadSession = (workspaceId: string) =>
    invoke<WorkspaceSession | null>('load_session', { workspaceId });

  saveSession = (workspaceId: string, session: WorkspaceSession) =>
    invoke<void>('save_session', { workspaceId, session });

  async refresh(): Promise<Workspace> {
    const current = this.listMounts();
    await Promise.allSettled(
      current.map(async (mount) => {
        try {
          const fresh = await invoke<Workspace>('refresh_workspace', { workspaceId: mount.id });
          mount.workspace = fresh;
          mount.name = fresh.name;
        } catch {
          /* Keep previous snapshot if a mount is temporarily unavailable. */
        }
      }),
    );
    return this.buildUnifiedWorkspace();
  }

  async search(_workspaceId: string, query: string): Promise<SearchHit[]> {
    const mounts = this.listMounts();
    const groups = await Promise.allSettled(
      mounts.map(async (mount) => {
        const hits = await invoke<SearchHit[]>('search_documents', {
          workspaceId: mount.id,
          query,
        });
        return hits.map((hit) => ({
          ...hit,
          path: `${mount.prefix}/${hit.path}`,
        }));
      }),
    );
    const merged: SearchHit[] = [];
    for (const res of groups) {
      if (res.status === 'fulfilled') merged.push(...res.value);
    }
    return merged.slice(0, 120);
  }

  read = async (path: string): Promise<FileSnapshot> => {
    const { mount, relativePath } = this.requireMount(path);
    return invoke<FileSnapshot>('read_document', {
      workspaceId: mount.id,
      path: relativePath,
    });
  };

  readBatch = async (paths: string[]): Promise<Record<string, BatchReadItem>> => {
    if (!paths.length) return {};
    const byMount = new Map<string, { vpath: string; rel: string }[]>();
    for (const vpath of paths) {
      const resolved = this.resolveMount(vpath);
      if (!resolved || resolved.isRoot) continue;
      const list = byMount.get(resolved.mount.id) ?? [];
      list.push({ vpath, rel: resolved.relativePath });
      byMount.set(resolved.mount.id, list);
    }
    const merged: Record<string, BatchReadItem> = {};
    await Promise.all(
      [...byMount.entries()].map(async ([workspaceId, items]) => {
        const res = await invoke<Record<string, BatchReadItem>>('read_documents_batch', {
          workspaceId,
          paths: items.map((i) => i.rel),
        });
        for (const item of items) {
          const hit = res[item.rel];
          if (hit) merged[item.vpath] = hit;
        }
      }),
    );
    return merged;
  };

  write = async (path: string, content: string, expectedHash: string): Promise<WriteResult> => {
    const { mount, relativePath } = this.requireMount(path);
    return invoke<WriteResult>('write_document', {
      workspaceId: mount.id,
      path: relativePath,
      content,
      expectedHash,
    });
  };

  create = async (
    path: string,
    content: string,
    options?: CreateDocumentOptions,
  ): Promise<void> => {
    const resolved = this.resolveMount(path);
    const target = resolved && !resolved.isRoot
      ? resolved
      : this.primaryMount()
        ? { mount: this.primaryMount()!, relativePath: path }
        : null;
    if (!target) throw new Error('请先添加一个本地文件夹');
    await invoke<void>('create_document', {
      workspaceId: target.mount.id,
      path: target.relativePath,
      content,
      ...(options?.createParents ? { createParents: true } : {}),
    });
  };

  createFolder = async (path: string): Promise<void> => {
    const resolved = this.resolveMount(path);
    const target = resolved && !resolved.isRoot
      ? resolved
      : this.primaryMount()
        ? { mount: this.primaryMount()!, relativePath: path }
        : null;
    if (!target) throw new Error('请先添加一个本地文件夹');
    await invoke<void>('create_folder', {
      workspaceId: target.mount.id,
      path: target.relativePath,
    });
  };

  removeEmptyFolder = async (_workspaceId: string, path: string): Promise<void> => {
    const { mount, relativePath } = this.requireMount(path);
    await invoke<void>('remove_empty_folder', {
      workspaceId: mount.id,
      path: relativePath,
    });
  };

  rename = async (from: string, to: string): Promise<void> => {
    const src = this.requireMount(from, true);
    if (src.isRoot) {
      throw new Error('顶层绑定目录不支持直接重命名，请在系统文件夹中操作');
    }
    const dst = this.requireMount(to);
    if (src.mount.id !== dst.mount.id) {
      throw new Error('重命名必须在同一目录下完成');
    }
    await invoke<void>('rename_document', {
      workspaceId: src.mount.id,
      from: src.relativePath,
      to: dst.relativePath,
    });
  };

  move = async (from: string, to: string, kind: FileEntry['kind']): Promise<void> => {
    const src = this.requireMount(from, true);
    if (src.isRoot) {
      throw new Error('顶层绑定目录不能被移动到其他目录内部');
    }
    const dst = this.requireMount(to);
    if (src.mount.id === dst.mount.id) {
      await invoke<void>('move_entry', {
        workspaceId: src.mount.id,
        from: src.relativePath,
        to: dst.relativePath,
      });
      return;
    }
    if (kind === 'directory') {
      throw new Error('暂不支持跨本地磁盘目录直接拖移整个文件夹');
    }
    // Cross-mount file move: read from source mount, create in destination mount, then remove source.
    const snapshot = await invoke<FileSnapshot>('read_document', {
      workspaceId: src.mount.id,
      path: src.relativePath,
    });
    await invoke<void>('create_document', {
      workspaceId: dst.mount.id,
      path: dst.relativePath,
      content: snapshot.content,
      createParents: true,
    });
    await invoke<void>('remove_document', {
      workspaceId: src.mount.id,
      path: src.relativePath,
    });
  };

  duplicate = async (_workspaceId: string, path: string): Promise<string> => {
    const { mount, relativePath } = this.requireMount(path);
    const duplicatedRel = await invoke<string>('duplicate_workspace_entry', {
      workspaceId: mount.id,
      path: relativePath,
    });
    return `${mount.prefix}/${duplicatedRel}`;
  };

  remove = async (path: string): Promise<void> => {
    const resolved = this.requireMount(path, true);
    if (resolved.isRoot) {
      // Safety invariant: removing a mounted root only unbinds it from the space; NEVER trash OS directory!
      await this.unmountFolder(resolved.mount.id);
      return;
    }
    await invoke<void>('remove_document', {
      workspaceId: resolved.mount.id,
      path: resolved.relativePath,
    });
  };

  reserveObjectId = (occupied: string[]) => {
    const primary = this.primaryMount();
    return invoke<string>('reserve_reference_id', {
      occupied,
      ...(primary ? { workspaceId: primary.id } : {}),
    });
  };

  createAgentRecord = (path: string, content: string) => {
    const { mount, relativePath } = this.requireMount(path);
    return invoke<void>('create_agent_record', {
      workspaceId: mount.id,
      path: relativePath,
      content,
    });
  };

  changeFile = (request: FileChangeRequest) => {
    const resolved = this.resolveMount(request.path);
    if (!resolved) {
      return invoke<WriteResult>('change_assistant_file', { request });
    }
    return invoke<WriteResult>('change_assistant_file', {
      request: {
        ...request,
        workspaceId: resolved.mount.id,
        path: resolved.relativePath,
      },
    });
  };

  removeObjectFile = (request: FileChangeRequest) => {
    const resolved = this.resolveMount(request.path);
    if (!resolved) {
      return invoke<WriteResult>('delete_workspace_object', { request });
    }
    return invoke<WriteResult>('delete_workspace_object', {
      request: {
        ...request,
        workspaceId: resolved.mount.id,
        path: resolved.relativePath,
      },
    });
  };

  reveal = async () => {
    const primary = this.primaryMount();
    if (!primary) return;
    await invoke<void>('reveal_workspace', { workspaceId: primary.id });
  };

  async watch(callback: () => void) {
    this.watchCallbacks.add(callback);
    const unlisten = await listen('workspace-changed', callback);
    return () => {
      this.watchCallbacks.delete(callback);
      unlisten();
    };
  }
}
