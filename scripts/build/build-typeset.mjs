// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildPlugin } from '../plugin/plugin-build.mjs';
import { updateDistroDigests } from './distro-digests.mjs';

const root = resolve(import.meta.dirname, '../..');
const source = resolve(root, 'examples/plugins/typeset');
const destination = resolve(root, 'packages/distro-docs/src/plugins/typeset');

const result = await buildPlugin(source);
const rawManifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8'));
if (rawManifest && typeof rawManifest === 'object' && !Array.isArray(rawManifest)) {
  delete rawManifest.$schema;
}

await mkdir(destination, { recursive: true });
await writeFile(resolve(destination, 'bundle.tano-plugin.json'), result.canonical + '\n');
await writeFile(resolve(destination, 'manifest.json'), JSON.stringify(rawManifest, null, 2) + '\n');
await updateDistroDigests();

console.log(
  `Typeset: ${Buffer.byteLength(result.canonical)} bytes, SHA-256 ${result.integrity}`,
);
