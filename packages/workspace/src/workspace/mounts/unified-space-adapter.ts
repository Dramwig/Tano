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
import { shallowReactive } from 'vue';
import { openerKey, trackOpeners, workspaceOpener } from './openers';
import { mobile } from '@tano.page/workbench/platform';
import { workspaceInvoke as invoke } from '../distro/native';
import { importUnifiedSpacePreferences } from './space-preferences';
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

interface SpaceTarget {
  workspaceId: string;
  relativePath: string;
  isRoot: boolean;
}

/**
 * Single personal space backed by a concurrent multi-mount session pool.
 * Every bound local/remote folder is mounted as an equal top-level directory
 * inside one unified `Workspace`, with zero active-vs-inactive workspace split.
 */
export class UnifiedSpaceAdapter implements WorkspaceAdapter {
  readonly mode = 'desktop' as const;
  private readonly [openerKey] = {};
  private mounts = shallowReactive(new Map<string, MountedFolderState>());
  private savedRemotes = new Map<string, string>();
  private connecting = new Map<string, Promise<MountedFolderState | null>>();
  private generation = 0;
  private pendingNotification = false;
  private prefixToMountId = new Map<string, string>();
  private spaceFiles: FileEntry[] = [];
  private watchCallbacks = new Set<() => void>();

  constructor() {
    activeUnifiedSpace = this;
    trackOpeners(this, (scheme, available) => {
      if (scheme !== 'ssh') return;
      if (available) {
        this.restoreRemoteFolders();
        return;
      }
      this.generation++;
      this.connecting.clear();
      for (const mount of this.mounts.values()) {
        if (mount.mode !== 'ssh') continue;
        this.savedRemotes.set(mount.id, mount.path);
        this.mounts.delete(mount.id);
      }
      this.rebuildPrefixIndex();
      this.notifyWatchers();
    });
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
    const used = new Set<string>(['.tano']);
    for (const mount of this.listMounts()) {
      mount.prefix = uniquePrefix(mount.name, used);
      this.prefixToMountId.set(mount.prefix, mount.id);
    }
  }

  resolveMount(virtualPath: string): MountPathResolution | null {
    if (!virtualPath || isWorkspaceInternalPath(virtualPath)) return null;
    const normalized = virtualPath.replace(/^\/+/, '');
    const slash = normalized.indexOf('/');
    const head = slash === -1 ? normalized : normalized.slice(0, slash);
    const tail = slash === -1 ? '' : normalized.slice(slash + 1);
    const mountId = this.prefixToMountId.get(head);
    if (!mountId) return null;
    const mount = this.mounts.get(mountId);
    if (!mount) return null;
    if (isWorkspaceInternalPath(tail)) return null;
    return { mount, relativePath: tail, isRoot: slash === -1 };
  }

  private resolveTarget(path: string): SpaceTarget | null {
    if (isWorkspaceInternalPath(path)) {
      return { workspaceId: PERSONAL_SPACE_ID, relativePath: path, isRoot: false };
    }
    const target = this.resolveMount(path);
    return target && {
      workspaceId: target.mount.id,
      relativePath: target.relativePath,
      isRoot: target.isRoot,
    };
  }

  private requireTarget(virtualPath: string, allowRoot = false): SpaceTarget {
    const resolved = this.resolveTarget(virtualPath);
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
    const ordered = this.listMounts();
    const files = [...this.spaceFiles];

    for (const mount of ordered) {
      const rootId = `${MOUNT_ENTRY_ID_PREFIX}${mount.id}`;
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
        if (isWorkspaceInternalPath(entry.path)) continue;
        files.push({
          ...entry,
          id: entry.kind === 'directory' ? `folder:${mount.id}/${entry.path}` : entry.id,
          path: `${mount.prefix}/${entry.path}`,
        });
      }
    }

    return {
      id: PERSONAL_SPACE_ID,
      name: '我的空间',
      path: ordered[0]?.path ?? '',
      files,
      canDelete: false,
    };
  }

  private async mountSingleLocal(path: string): Promise<MountedFolderState> {
    return this.addMount(await invoke<Workspace>('mount_workspace', { path }), 'local');
  }

  private addMount(ws: Workspace, mode: MountedFolderState['mode']): MountedFolderState {
    const existing = this.mounts.get(ws.id);
    const state: MountedFolderState = {
      id: ws.id,
      name: ws.name,
      prefix: existing?.prefix ?? ws.name,
      path: ws.path,
      workspace: ws,
      mode,
    };
    this.mounts.set(ws.id, state);
    const prefs = ensureRootMounted(loadMountedSpacePreferences(this.storage), ws.id);
    saveMountedSpacePreferences(prefs, this.storage);
    return state;
  }

  async mountFolder(path?: string): Promise<MountedFolderState | null> {
    const targetPath = path ?? (await this.selectWorkspacePath?.());
    if (typeof targetPath !== 'string' || !targetPath) return null;
    if (isRemotePath(targetPath)) return this.mountRemoteFolder(targetPath);
    const mounted = await this.mountSingleLocal(targetPath);
    this.rebuildPrefixIndex();
    this.notifyWatchers();
    return mounted;
  }

  async mountRemoteFolder(uri: string): Promise<MountedFolderState | null> {
    if (!isRemotePath(uri)) throw new Error('无效的 SSH 目录地址');
    const opener = workspaceOpener(this, 'ssh');
    if (!opener) throw new Error('请先启用 SSH 模块');
    const pending = this.connecting.get(uri);
    if (pending) return pending;
    const generation = this.generation;
    const task = opener(uri, 'mount').then((workspace) => {
      if (generation !== this.generation) return null;
      const mounted = this.addMount(workspace, 'ssh');
      this.savedRemotes.delete(mounted.id);
      this.rebuildPrefixIndex();
      this.pendingNotification = !this.watchCallbacks.size;
      this.notifyWatchers();
      return mounted;
    });
    this.connecting.set(uri, task);
    try {
      return await task;
    } finally {
      if (this.connecting.get(uri) === task) this.connecting.delete(uri);
    }
  }

  private restoreRemoteFolders() {
    if (!workspaceOpener(this, 'ssh')) return;
    for (const uri of this.savedRemotes.values()) {
      // An offline host must not delay the local tree or remove its saved binding.
      void this.mountRemoteFolder(uri).catch(() => {});
    }
  }

  async unmountFolder(mountId: string): Promise<void> {
    if (!this.mounts.has(mountId)) return;
    await invoke<void>('unmount_workspace', { workspaceId: mountId });
    this.mounts.delete(mountId);
    this.savedRemotes.delete(mountId);
    const prefs = unmountRootFromSpace(loadMountedSpacePreferences(this.storage), mountId);
    saveMountedSpacePreferences(prefs, this.storage);
    this.rebuildPrefixIndex();
    this.notifyWatchers();
  }

  private notifyWatchers() {
    for (const cb of this.watchCallbacks) cb();
  }

  async open(savedPath?: string): Promise<Workspace | null> {
    const space = await invoke<Workspace>('init_unified_space');
    const imported = await importUnifiedSpacePreferences(this, space, this.storage);
    this.spaceFiles = imported
      ? (await invoke<Workspace>('refresh_workspace', { workspaceId: PERSONAL_SPACE_ID })).files
      : space.files;
    // When already initialized in unified mode and user explicitly picks a folder,
    // mount it into the same space instead of replacing existing folders.
    if (savedPath && this.mounts.size > 0) {
      if (isRemotePath(savedPath)) await this.mountRemoteFolder(savedPath);
      else await this.mountSingleLocal(savedPath);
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
        if (item.remote?.kind === 'ssh' || isRemotePath(item.path)) {
          if (item.path !== savedPath) this.savedRemotes.set(item.id, item.path);
          continue;
        }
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

    this.restoreRemoteFolders();
    if (savedPath && isRemotePath(savedPath)) await this.mountRemoteFolder(savedPath);
    return this.buildUnifiedWorkspace();
  }

  async close(): Promise<void> {
    this.generation++;
    this.pendingNotification = false;
    this.connecting.clear();
    this.savedRemotes.clear();
    const ids = [...this.mounts.keys()];
    await Promise.allSettled(ids.map((workspaceId) => invoke<void>('unmount_workspace', { workspaceId })));
    await invoke<void>('close_workspace', { workspaceId: PERSONAL_SPACE_ID });
    this.spaceFiles = [];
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
    const [space] = await Promise.all([
      invoke<Workspace>('refresh_workspace', { workspaceId: PERSONAL_SPACE_ID }),
      ...current.map(async (mount) => {
        try {
          const fresh = await invoke<Workspace>('refresh_workspace', { workspaceId: mount.id });
          mount.workspace = fresh;
          mount.name = fresh.name;
        } catch {
          /* Keep the previous snapshot of temporarily unavailable folders. */
        }
      }),
    ]);
    this.spaceFiles = space.files;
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
    const { workspaceId, relativePath } = this.requireTarget(path);
    return invoke<FileSnapshot>('read_document', {
      workspaceId,
      path: relativePath,
    });
  };

  readBatch = async (paths: string[]): Promise<Record<string, BatchReadItem>> => {
    if (!paths.length) return {};
    const byMount = new Map<string, { vpath: string; rel: string }[]>();
    for (const vpath of paths) {
      const resolved = this.resolveTarget(vpath);
      if (!resolved || resolved.isRoot) continue;
      const list = byMount.get(resolved.workspaceId) ?? [];
      list.push({ vpath, rel: resolved.relativePath });
      byMount.set(resolved.workspaceId, list);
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
    const { workspaceId, relativePath } = this.requireTarget(path);
    return invoke<WriteResult>('write_document', {
      workspaceId,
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
    const target = this.requireTarget(path);
    await invoke<void>('create_document', {
      workspaceId: target.workspaceId,
      path: target.relativePath,
      content,
      ...(options?.createParents ? { createParents: true } : {}),
    });
  };

  createFolder = async (path: string): Promise<void> => {
    const target = this.requireTarget(path);
    await invoke<void>('create_folder', {
      workspaceId: target.workspaceId,
      path: target.relativePath,
    });
  };

  removeEmptyFolder = async (_workspaceId: string, path: string): Promise<void> => {
    const { workspaceId, relativePath } = this.requireTarget(path);
    await invoke<void>('remove_empty_folder', {
      workspaceId,
      path: relativePath,
    });
  };

  rename = async (from: string, to: string): Promise<void> => {
    const src = this.requireTarget(from, true);
    if (src.isRoot) {
      throw new Error('顶层绑定目录不支持直接重命名，请在系统文件夹中操作');
    }
    const dst = this.requireTarget(to);
    if (src.workspaceId !== dst.workspaceId) {
      throw new Error('重命名必须在同一目录下完成');
    }
    await invoke<void>('rename_document', {
      workspaceId: src.workspaceId,
      from: src.relativePath,
      to: dst.relativePath,
    });
  };

  move = async (from: string, to: string, kind: FileEntry['kind']): Promise<void> => {
    const src = this.requireTarget(from, true);
    if (src.isRoot) {
      throw new Error('顶层绑定目录不能被移动到其他目录内部');
    }
    const dst = this.requireTarget(to);
    if (src.workspaceId === dst.workspaceId) {
      await invoke<void>('move_entry', {
        workspaceId: src.workspaceId,
        from: src.relativePath,
        to: dst.relativePath,
      });
      return;
    }
    if (src.workspaceId === PERSONAL_SPACE_ID || dst.workspaceId === PERSONAL_SPACE_ID) {
      throw new Error('不能在空间数据和挂载目录之间移动文件');
    }
    if (this.mounts.get(src.workspaceId)?.mode === 'ssh' || this.mounts.get(dst.workspaceId)?.mode === 'ssh') {
      throw new Error('暂不支持在 SSH 目录与其他挂载目录之间直接拖移');
    }
    if (kind === 'directory') {
      throw new Error('暂不支持跨本地磁盘目录直接拖移整个文件夹');
    }
    await invoke<void>('move_entry', {
      workspaceId: src.workspaceId,
      destinationWorkspaceId: dst.workspaceId,
      from: src.relativePath,
      to: dst.relativePath,
    });
  };

  duplicate = async (_workspaceId: string, path: string): Promise<string> => {
    const { workspaceId, relativePath } = this.requireTarget(path);
    const mount = this.mounts.get(workspaceId);
    if (!mount) throw new Error('只能复制挂载目录内的文件');
    const duplicatedRel = await invoke<string>('duplicate_workspace_entry', {
      workspaceId,
      path: relativePath,
    });
    return `${mount.prefix}/${duplicatedRel}`;
  };

  remove = async (path: string): Promise<void> => {
    const resolved = this.requireTarget(path, true);
    if (resolved.isRoot) {
      // Safety invariant: removing a mounted root only unbinds it from the space; NEVER trash OS directory!
      await this.unmountFolder(resolved.workspaceId);
      return;
    }
    await invoke<void>('remove_document', {
      workspaceId: resolved.workspaceId,
      path: resolved.relativePath,
    });
  };

  reserveObjectId = (occupied: string[]) => {
    return invoke<string>('reserve_reference_id', {
      occupied,
      workspaceId: PERSONAL_SPACE_ID,
    });
  };

  createAgentRecord = (path: string, content: string) => {
    const { workspaceId, relativePath } = this.requireTarget(path);
    return invoke<void>('create_agent_record', {
      workspaceId,
      path: relativePath,
      content,
    });
  };

  private targetRequest(request: FileChangeRequest): FileChangeRequest {
    const { workspaceId, relativePath } = this.requireTarget(request.path);
    const result = { ...request, workspaceId, path: relativePath };
    if (request.destination !== undefined) {
      const destination = this.requireTarget(request.destination);
      if (workspaceId !== destination.workspaceId) throw new Error('助手只能在同一目录内移动文件');
      result.destination = destination.relativePath;
    }
    return result;
  }

  changeFile = async (request: FileChangeRequest) =>
    invoke<WriteResult>('change_assistant_file', { request: this.targetRequest(request) });

  removeObjectFile = async (request: FileChangeRequest) =>
    invoke<WriteResult>('delete_workspace_object', { request: this.targetRequest(request) });

  reveal = async () => {
    const primary = this.listMounts()[0];
    if (!primary) return;
    await invoke<void>('reveal_workspace', { workspaceId: primary.id });
  };

  async watch(callback: () => void) {
    this.watchCallbacks.add(callback);
    const unlisten = await listen('workspace-changed', callback);
    if (this.pendingNotification) {
      this.pendingNotification = false;
      callback();
    }
    return () => {
      this.watchCallbacks.delete(callback);
      unlisten();
    };
  }
}
