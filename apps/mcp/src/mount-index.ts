import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, toNamespacedPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const spaceId = 'tano-personal-space';
const normalized = (path: string) =>
  process.platform === 'win32' ? toNamespacedPath(path).toLowerCase() : path;

export function plainDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory()))
    throw new Error('工作区数据目录不能是符号链接或非目录');
  return !!stat;
}

function plainFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !stat.isFile()))
    throw new Error('工作区数据必须是普通文件');
  return !!stat;
}

function withIndex<T>(data: string, read: (db: DatabaseSync) => T) {
  const path = join(data, 'index.sqlite');
  if (!plainFile(path)) return undefined;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

export function mountIdentity(root: string, data: string) {
  // Rust hashes std::fs::canonicalize, including the Windows verbatim/UNC prefix.
  const directory = join(data, 'workspace-registrations');
  const key = normalized(root);
  if (plainDirectory(directory)) {
    for (const spelling of new Set([
      key,
      process.platform === 'win32' ? root.toLowerCase() : root,
    ])) {
      const path = join(directory, createHash('sha256').update(spelling).digest('hex') + '.json');
      if (!plainFile(path)) continue;
      const record = JSON.parse(readFileSync(path, 'utf8'));
      if (
        typeof record.root !== 'string' ||
        normalized(record.root) !== key ||
        typeof record.workspace_id !== 'string'
      )
        throw new Error('工作区身份登记无效');
      return record.workspace_id as string;
    }
  }
  const recent = withIndex(data, (db) => {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recent_workspaces'")
        .get()
    )
      return [];
    return db
      .prepare('SELECT id,path FROM recent_workspaces')
      .all()
      .filter((row) => typeof row.path === 'string' && normalized(row.path) === key);
  });
  if (!recent?.length) throw new Error('请先在 Tano 中添加此文件夹');
  if (recent.length !== 1 || typeof recent[0].id !== 'string')
    throw new Error('工作区身份登记无效');
  return recent[0].id;
}

export type IndexedFile = { path: string; id: string };

export function mountManifest(data: string, id: string, spaceRoot: string): IndexedFile[] {
  const indexed = withIndex(data, (db) => {
    const query = db.prepare(
      'SELECT path,id,hash,version,deleted FROM files WHERE workspace_id=? AND deleted=0',
    );
    return {
      documents: (query.all(id) as IndexedFile[]).filter((file) => !file.path.startsWith('.')),
      space: new Map((query.all(spaceId) as IndexedFile[]).map((file) => [file.path, file.id])),
    };
  });
  if (!indexed) throw new Error('请在 Tano 中刷新工作区索引');
  const { documents, space } = indexed;
  const tano = join(spaceRoot, '.tano');
  if (!plainDirectory(tano)) return documents;
  const objects = join(tano, 'objects');
  if (plainDirectory(objects)) {
    for (const entry of readdirSync(objects, { withFileTypes: true })) {
      const match = /^([a-f0-9]{6})\.tano\.json$/.exec(entry.name);
      if (!entry.isFile() || !match) continue;
      const path = '.tano/objects/' + entry.name;
      // A new object may predate the next desktop scan. Never assign it a random file ID.
      documents.push({ path, id: space.get(path) ?? match[1] });
    }
  }
  const path = '.tano/relations.tano-relations.json';
  const relationId = space.get(path);
  if (relationId && plainFile(join(spaceRoot, path))) documents.push({ path, id: relationId });
  return documents;
}

export function pluginPolicyPath(root: string) {
  const path = join(root, '.tano', 'plugins.tano.json');
  return plainDirectory(root) && plainDirectory(join(root, '.tano')) && plainFile(path)
    ? path
    : undefined;
}
