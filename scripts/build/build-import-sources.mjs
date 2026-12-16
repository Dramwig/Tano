// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildPlugin } from '../plugin/plugin-build.mjs';

const root = resolve(import.meta.dirname, '../..');

const SOURCE_PLUGIN_IDS = [
  'import-source-markdown',
  'import-source-evernote',
  'import-source-documents',
  'import-source-accounts',
  'import-source-siyuan',
];

for (const id of SOURCE_PLUGIN_IDS) {
  const source = resolve(root, 'examples/plugins', id);
  const destination = resolve(root, 'packages/distro-docs/src/plugins', id);
  const result = await buildPlugin(source);
  await mkdir(destination, { recursive: true });
  await writeFile(resolve(destination, 'bundle.tano-plugin.json'), result.canonical + '\n');
  await writeFile(resolve(destination, 'manifest.json'), await readFile(resolve(source, 'manifest.json')));
  console.log(`${id}: ${Buffer.byteLength(result.canonical)} bytes, SHA-256 ${result.integrity}`);
}
