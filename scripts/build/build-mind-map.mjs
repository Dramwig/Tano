// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from '../plugin/plugin-build.mjs';
import { updateDistroDigests } from './distro-digests.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = join(root, 'examples/plugins/mind-map');
const destination = join(root, 'packages/distro-docs/src/plugins/mind-map');

const result = await buildPlugin(source);
const rawManifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
delete rawManifest.$schema;

await mkdir(destination, { recursive: true });
await writeFile(join(destination, 'bundle.tano-plugin.json'), result.canonical + '\n');
await writeFile(join(destination, 'manifest.json'), JSON.stringify(rawManifest, null, 2) + '\n');
await updateDistroDigests();

const bytes = Buffer.byteLength(result.canonical, 'utf8');
console.log(
  `Mind Map ${rawManifest.version}: ${bytes} bytes (${(bytes / 1024).toFixed(1)} KiB), SHA-256 ${result.integrity}`,
);
