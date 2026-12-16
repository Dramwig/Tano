// SPDX-License-Identifier: Apache-2.0
import { cp, mkdir, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(TOOL_ROOT, '../..');
const DEST_ROOT = join(TOOL_ROOT, 'templates');
const SKIP = new Set(['node_modules', 'dist', '.vite', '.git']);

const SOURCES = {
  minimal: join(REPO_ROOT, 'examples', 'create-tano-app'),
  board: join(REPO_ROOT, 'examples', 'workbench-distros', 'board'),
  'csv-viewer': join(REPO_ROOT, 'examples', 'workbench-distros', 'csv-viewer'),
};

await rm(DEST_ROOT, { recursive: true, force: true });
await mkdir(DEST_ROOT, { recursive: true });
for (const [name, source] of Object.entries(SOURCES)) {
  await cp(source, join(DEST_ROOT, name), {
    recursive: true,
    filter: (entry) => !SKIP.has(basename(entry)),
  });
}
console.log(`Synced create-tano-app templates: ${Object.keys(SOURCES).join(', ')}`);
