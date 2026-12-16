import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildPlugin } from '../plugin/plugin-build.mjs';
import { updateDistroDigests } from './distro-digests.mjs';

const root = resolve(import.meta.dirname, '../..');
const source = resolve(root, 'examples/plugins/periodic-notes');
const destination = resolve(root, 'packages/distro-docs/src/plugins/periodic-notes');

const result = await buildPlugin(source);
await mkdir(destination, { recursive: true });
await writeFile(resolve(destination, 'bundle.tano-plugin.json'), result.canonical + '\n');
await writeFile(resolve(destination, 'manifest.json'), await readFile(resolve(source, 'manifest.json')));
await updateDistroDigests();
console.log(`Periodic Notes: ${Buffer.byteLength(result.canonical)} bytes, SHA-256 ${result.integrity}`);
