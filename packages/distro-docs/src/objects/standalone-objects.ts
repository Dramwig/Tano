// SPDX-License-Identifier: Apache-2.0
import {
  isObjectPath,
  newShortId,
  objectDirectory,
  parseObject,
  parseRelations,
  relationPath,
  validateObjectProperties,
} from '@tano.page/protocol';
import type {
  BatchReadItem,
  FileSnapshot,
  ReferenceIdentity,
  RelationFile,
  Workspace,
  WorkspaceObject,
  WorkspaceRelation,
  WriteResult,
} from '@tano.page/protocol';
import { sha256 } from '@tano.page/workspace/workspace/adapter';
import {
  loadObjects,
  saveObject,
  type ObjectRecord,
  type ObjectStorage,
} from './workspace-objects';
import { loadRelations, saveRelationChange, type RelationChange } from './workspace-relations';

export const STANDALONE_OBJECTS_KEY_PREFIX = 'tano.standalone-objects.v1';

export interface StandaloneObjectBacking {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface StandaloneObjectStorageOptions {
  /** Logical namespace isolating independent workspace-less distros or scopes. */
  namespace?: string;
  /** Display name exposed on the synthetic Workspace descriptor. */
  name?: string;
  /** Key-value backing store (defaults to `localStorage` when available, otherwise in-memory). */
  backing?: StandaloneObjectBacking;
}

interface StoredFileEntry {
  content: string;
  modified: number;
}

interface StandaloneStorePayload {
  version: 1;
  namespace: string;
  files: Record<string, StoredFileEntry>;
  reserved: string[];
}

export function createMemoryObjectBacking(): StandaloneObjectBacking {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function normalizeNamespace(raw: string | undefined): string {
  const value = (raw ?? 'default').trim();
  if (!value || !/^[a-zA-Z0-9._-]{1,64}$/.test(value)) {
    throw new Error('无效的独立对象存储命名空间');
  }
  return value;
}

function checkStandalonePath(path: string): 'object' | 'relations' | 'conflict' {
  if (path === relationPath) return 'relations';
  if (isObjectPath(path)) return 'object';
  if (/^\.tano\/conflicts\/object-[0-9a-f]{6}-[a-zA-Z0-9-]+\.tano\.json$/.test(path)) return 'conflict';
  throw new Error(`独立对象存储仅允许 .tano/objects/*.tano.json 与 ${relationPath}`);
}

function validateStandaloneContent(path: string, content: string): void {
  const kind = checkStandalonePath(path);
  if (kind === 'relations') {
    parseRelations(content);
    return;
  }
  const object = parseObject(content);
  if (kind === 'object' && path !== `${objectDirectory}/${object.id}.tano.json`) {
    throw new Error('对象文件路径必须与对象 ID 一致');
  }
  validateObjectProperties(object.type, object.properties);
}

/**
 * Workspace-independent ObjectStorage for `.tano/objects/` and `.tano/relations.json` (ADR 0003 Q3).
 * Follows the same compare-and-swap and corruption-preservation invariants as personal plans,
 * allowing workspace-less distros to use objects and relations natively.
 */
export class StandaloneObjectStorage implements ObjectStorage {
  readonly namespace: string;
  readonly storageKey: string;
  private readonly label: string;
  private readonly backing: StandaloneObjectBacking;
  private localQueue: Promise<unknown> = Promise.resolve();

  constructor(options: StandaloneObjectStorageOptions = {}) {
    this.namespace = normalizeNamespace(options.namespace);
    this.storageKey = `${STANDALONE_OBJECTS_KEY_PREFIX}:${this.namespace}`;
    this.label = options.name?.trim() || `standalone:${this.namespace}`;
    this.backing =
      options.backing ??
      (typeof localStorage !== 'undefined' ? localStorage : createMemoryObjectBacking());
  }

  private loadRaw(): StandaloneStorePayload {
    const text = this.backing.getItem(this.storageKey);
    if (!text) {
      return { version: 1, namespace: this.namespace, files: {}, reserved: [] };
    }
    try {
      const data = JSON.parse(text) as StandaloneStorePayload;
      if (
        data.version !== 1 ||
        data.namespace !== this.namespace ||
        !data.files ||
        typeof data.files !== 'object' ||
        Array.isArray(data.files) ||
        !Array.isArray(data.reserved) ||
        !data.reserved.every((id) => typeof id === 'string' && /^[0-9a-f]{6}$/.test(id))
      ) {
        throw new Error();
      }
      for (const [path, file] of Object.entries(data.files)) {
        checkStandalonePath(path);
        if (!file || typeof file.content !== 'string' || !Number.isFinite(file.modified)) {
          throw new Error();
        }
      }
      return data;
    } catch {
      throw new Error('独立对象存储损坏，原数据已保留，请先恢复数据');
    }
  }

  private async mutate<T>(operation: () => Promise<T> | T): Promise<T> {
    const run = async () => {
      if (typeof navigator !== 'undefined' && navigator.locks) {
        return navigator.locks.request(this.storageKey, () => operation());
      }
      return operation();
    };
    const next = this.localQueue.then(run, run);
    this.localQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async refresh(): Promise<Workspace> {
    const data = this.loadRaw();
    const files = await Promise.all(
      Object.entries(data.files).map(async ([path, file]) => ({
        id: path === relationPath ? 'relations' : path.split('/').at(-1)!.slice(0, 6),
        path,
        name: path.split('/').at(-1)!,
        kind: 'file' as const,
        modified: file.modified,
        size: new TextEncoder().encode(file.content).length,
        contentHash: await sha256(file.content),
      })),
    );
    return {
      id: `standalone:${this.namespace}`,
      name: this.label,
      path: `app-data://tano/objects/${this.namespace}`,
      files,
    };
  }

  async read(path: string): Promise<FileSnapshot> {
    checkStandalonePath(path);
    const file = this.loadRaw().files[path];
    if (!file) throw new Error('独立对象记录不存在');
    return { ...file, hash: await sha256(file.content) };
  }

  async readBatch(paths: string[]): Promise<Record<string, BatchReadItem>> {
    if (!paths.length) return {};
    const data = this.loadRaw();
    const entries = await Promise.all(
      paths.map(async (path): Promise<[string, BatchReadItem]> => {
        try {
          checkStandalonePath(path);
          const file = data.files[path];
          if (!file) return [path, { ok: false, error: '独立对象记录不存在' }];
          return [path, { ok: true, snapshot: { ...file, hash: await sha256(file.content) } }];
        } catch (error) {
          return [path, { ok: false, error: error instanceof Error ? error.message : String(error) }];
        }
      }),
    );
    return Object.fromEntries(entries);
  }

  async reserveObjectId(occupied: string[] = []): Promise<string> {
    return this.mutate(() => {
      const data = this.loadRaw();
      const used = new Set([
        ...occupied,
        ...data.reserved,
        ...Object.keys(data.files)
          .filter((path) => isObjectPath(path))
          .map((path) => path.split('/').at(-1)!.slice(0, 6)),
      ]);
      const id = newShortId(used);
      data.reserved.push(id);
      this.backing.setItem(this.storageKey, JSON.stringify(data));
      return id;
    });
  }

  async create(path: string, content: string): Promise<void> {
    validateStandaloneContent(path, content);
    await this.mutate(() => {
      const data = this.loadRaw();
      if (data.files[path]) throw new Error('对象或关系文件已存在');
      data.files[path] = { content, modified: Date.now() };
      this.backing.setItem(this.storageKey, JSON.stringify(data));
    });
  }

  async write(path: string, content: string, baseHash: string): Promise<WriteResult> {
    validateStandaloneContent(path, content);
    return this.mutate(async (): Promise<WriteResult> => {
      const data = this.loadRaw();
      const current = data.files[path];
      if (!current) return { status: 'missing' };
      const currentHash = await sha256(current.content);
      if (currentHash !== baseHash) {
        return { status: 'conflict', snapshot: { ...current, hash: currentHash } };
      }
      const next = { content, modified: Date.now() };
      data.files[path] = next;
      this.backing.setItem(this.storageKey, JSON.stringify(data));
      return { status: 'saved', snapshot: { ...next, hash: await sha256(content) } };
    });
  }
}

export function createStandaloneObjectStorage(
  options: StandaloneObjectStorageOptions = {},
): StandaloneObjectStorage {
  return new StandaloneObjectStorage(options);
}

export interface StandaloneObjectsState {
  readonly workspace: Workspace;
  readonly objects: readonly ObjectRecord[];
  readonly errors: readonly string[];
  readonly relations: RelationFile;
  readonly relationsSnapshot: FileSnapshot | null;
}

export interface StandaloneObjectsClient {
  readonly storage: ObjectStorage;
  load(previous?: readonly ObjectRecord[]): Promise<StandaloneObjectsState>;
  createObject(
    draft: Pick<WorkspaceObject, 'type' | 'name' | 'description' | 'properties' | 'archived'>,
  ): Promise<ObjectRecord>;
  updateObject(record: ObjectRecord, next: WorkspaceObject): Promise<ObjectRecord>;
  applyRelationChange(
    base: FileSnapshot | null,
    change: RelationChange,
  ): Promise<{ file: RelationFile; snapshot: FileSnapshot }>;
  addRelation(
    base: FileSnapshot | null,
    relation: WorkspaceRelation,
  ): Promise<{ file: RelationFile; snapshot: FileSnapshot }>;
  removeRelation(
    base: FileSnapshot | null,
    relation: WorkspaceRelation,
  ): Promise<{ file: RelationFile; snapshot: FileSnapshot }>;
  replaceRelations(
    base: FileSnapshot | null,
    replace: {
      type: string;
      target: ReferenceIdentity;
      previous: WorkspaceRelation[];
      next: WorkspaceRelation[];
    },
  ): Promise<{ file: RelationFile; snapshot: FileSnapshot }>;
}

/** High-level client for workspace-less distros to manage objects and relations natively. */
export function createStandaloneObjectsClient(storage: ObjectStorage): StandaloneObjectsClient {
  return {
    storage,
    async load(previous) {
      const workspace = await storage.refresh();
      const [{ records, errors }, { file, snapshot }] = await Promise.all([
        loadObjects(storage, workspace, { previous }),
        loadRelations(storage, workspace),
      ]);
      return {
        workspace,
        objects: records,
        errors,
        relations: file,
        relationsSnapshot: snapshot,
      };
    },
    async createObject(draft) {
      const workspace = await storage.refresh();
      const occupied = workspace.files
        .filter((file) => isObjectPath(file.path))
        .map((file) => file.path.split('/').at(-1)!.slice(0, 6));
      const id = storage.reserveObjectId
        ? await storage.reserveObjectId(occupied)
        : newShortId(new Set(occupied));
      const now = new Date().toISOString();
      const object = parseObject(
        JSON.stringify({
          version: 1,
          id,
          type: draft.type,
          name: draft.name,
          description: draft.description,
          archived: draft.archived,
          createdAt: now,
          updatedAt: now,
          properties: draft.properties,
        }),
      );
      validateObjectProperties(object.type, object.properties);
      const path = `${objectDirectory}/${id}.tano.json`;
      const content = JSON.stringify(object, null, 2) + '\n';
      await storage.create(path, content);
      const snapshot = await storage.read(path);
      return { object, path, snapshot };
    },
    async updateObject(record, next) {
      return saveObject(storage, record, next);
    },
    applyRelationChange: (base, change) => saveRelationChange(storage, base, change),
    addRelation: (base, relation) => saveRelationChange(storage, base, { add: relation }),
    removeRelation: (base, relation) => saveRelationChange(storage, base, { remove: relation }),
    replaceRelations: (base, replace) => saveRelationChange(storage, base, { replace }),
  };
}
