// SPDX-License-Identifier: Apache-2.0
import type { SandboxedModulePackage } from '../sandbox/index.js';
import type { ModuleManifest } from '../types.js';
import { checkPackageSize, parseSandboxPackage } from './package.js';
import {
  applyEdit, encoder, filesPackage, hashConflict, modulePaths, packageFiles, readLines, textHash,
  type ModuleFiles, type ModulePath,
} from './working-copy.js';

const COPY_LIMIT = 8;

interface Copy {
  files: ModuleFiles;
  baseId?: string;
  baseVersion?: string;
}

function filePath(path: string): ModulePath {
  if (!modulePaths.some(allowed => allowed === path)) throw new Error('Unknown module file');
  return path as ModulePath;
}

function getFile(files: ModuleFiles, path: ModulePath) {
  const content = files[path];
  if (content === undefined) throw new Error(`Module file not found: ${path}`);
  return content;
}

function checkCopySize(files: ModuleFiles) {
  const total = Object.values(files).reduce((bytes, content) => bytes + encoder.encode(content).length, 0);
  checkPackageSize(total);
}

function userManifest(input: unknown): ModuleManifest {
  return { ...(input as ModuleManifest), origin: 'user' };
}

function validatedSummary(files: ModuleFiles) {
  try {
    // Validate the declaration independently so outlines work while UI files
    // are in progress. Return only the small identity summary to the model.
    const { manifest } = filesPackage(files);
    const { id, version, abi, origin, domain } = parseSandboxPackage({
      manifest, worker: '', ...(manifest.surfaces?.includes('root') && { ui: { html: '', css: '', source: '' } }),
    }, manifest.origin === 'factory' ? 'factory' : 'user').manifest;
    return { manifest: { id, version, abi, origin, domain } };
  } catch {
    return { manifest: null, notice: 'Read manifest.json to inspect validation errors.' };
  }
}

async function describeFiles(files: ModuleFiles) {
  const entries = modulePaths.flatMap(path => files[path] === undefined ? [] : [[path, files[path]] as const]);
  const listed = await Promise.all(entries.map(async ([path, content]) => ({
    path, totalLines: content.split('\n').length, bytes: encoder.encode(content).length, hash: await textHash(content),
  })));
  const hash = await textHash(JSON.stringify(listed.map(({ path, hash }) => [path, hash])));
  return { files: listed, hash, ...validatedSummary(files) };
}

export function createWorkingCopies(
  source: (id: string) => SandboxedModulePackage | null,
  signal: AbortSignal,
) {
  const copies = new Map<string, Copy>();
  signal.addEventListener('abort', () => copies.clear(), { once: true });

  function put(copyId: string, copy: Copy) {
    signal.throwIfAborted();
    copies.delete(copyId);
    copies.set(copyId, copy);
    if (copies.size > COPY_LIMIT) copies.delete(copies.keys().next().value!);
  }

  function get(copyId: string) {
    const copy = copies.get(copyId);
    if (!copy) throw new Error('Working copy missing, discarded or evicted');
    put(copyId, copy);
    return copy;
  }

  function active(id: string) {
    const pkg = source(id);
    if (!pkg) throw new Error('Active sandbox module not found');
    return pkg;
  }

  function filesFor(ref: string) {
    if (ref.startsWith('copy_')) return get(ref).files;
    return packageFiles(active(ref));
  }

  function make(copy: Copy) {
    checkCopySize(copy.files);
    const copyId = `copy_${crypto.randomUUID()}`;
    put(copyId, copy);
    return { ok: true, copyId } as const;
  }

  async function update(copyId: string, path: ModulePath, content: string, previous: string | undefined) {
    const hash = await textHash(content);
    const copy = get(copyId);
    const current = copy.files[path];
    if (current !== previous) return hashConflict(await textHash(current ?? ''));
    const files = { ...copy.files, [path]: content };
    if (modulePaths.slice(2).some(uiPath => files[uiPath] !== undefined)) {
      for (const uiPath of modulePaths.slice(2)) files[uiPath] ??= '';
    }
    checkCopySize(files);
    put(copyId, { ...copy, files });
    return { ok: true, hash, baseHash: hash } as const;
  }

  return {
    checkout(id: string) {
      const pkg = active(id);
      return make({ files: packageFiles(pkg), baseId: id, baseVersion: pkg.manifest.version });
    },
    create(manifest: unknown) {
      const normalized = userManifest(manifest);
      const pkg = parseSandboxPackage({
        manifest: normalized, worker: '',
        ...(normalized.surfaces?.includes('root') && { ui: { html: '', css: '', source: '' } }),
      });
      return make({ files: { 'manifest.json': packageFiles(pkg)['manifest.json'] }, baseId: pkg.manifest.id });
    },
    outline: (ref: string) => describeFiles(filesFor(ref)),
    async readFile(ref: string, path: string, offset?: number, limit?: number, column?: number) {
      const content = getFile(filesFor(ref), filePath(path));
      return { path, ...readLines(content, await textHash(content), offset, limit, column) };
    },
    async editFile(copyId: string, path: string, oldText: string, newText: string, baseHash: string) {
      const name = filePath(path);
      const content = getFile(get(copyId).files, name);
      const edit = applyEdit(content, oldText, newText, baseHash, await textHash(content));
      if (!edit.ok) return edit;
      const updated = await update(copyId, name, edit.content, content);
      return updated.ok ? { ...updated, path, context: edit.context } : updated;
    },
    async writeFile(copyId: string, path: string, content: string, baseHash?: string) {
      const name = filePath(path);
      const previous = get(copyId).files[name];
      if (previous !== undefined) {
        if (!baseHash?.trim()) throw new Error('Overwriting a file requires baseHash. Call kernel_read_module_file first.');
        const hash = await textHash(previous);
        if (hash !== baseHash.trim()) return hashConflict(hash);
      } else if (baseHash !== undefined) {
        throw new Error('File missing. Check the working copy file list.');
      }
      return update(copyId, name, content, previous);
    },
    discard: (copyId: string) => ({ ok: true, discarded: copies.delete(copyId) }),
    forStage(copyId: string) {
      const copy = get(copyId);
      if (copy.files['worker.js'] === undefined) throw new Error('Write worker.js in the working copy first');
      let pkg;
      try { pkg = filesPackage(copy.files); }
      catch { throw new Error('Invalid manifest.json. Fix the JSON before staging.'); }
      const manifest = userManifest(pkg.manifest);
      if (manifest.version === copy.baseVersion && copy.baseVersion !== undefined) {
        throw new Error('Change the version in manifest.json before staging');
      }
      return { pkg: { ...pkg, manifest }, baseId: copy.baseId };
    },
  };
}
