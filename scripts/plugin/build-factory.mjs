// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildPlugin } from './plugin-build.mjs';
import { updateDistroDigests } from '../build/distro-digests.mjs';

const root = resolve(import.meta.dirname, '../..');
const { scripts } = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const ids = Object.keys(scripts).filter(key => key.startsWith('plugin:') &&
  scripts[key].startsWith('node scripts/plugin/build-factory.mjs ')).map(key => key.slice(7));
const target = process.argv[2];
const check = target === '--check';
if (!check && !ids.includes(target)) throw new Error('Unknown factory plugin');

for (const id of check ? ids : [target]) {
  const source = resolve(root, 'examples/plugins', id);
  const dir = resolve(root, 'packages/distro-docs/src/plugins', id);
  const { canonical, integrity } = await buildPlugin(source);
  const manifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8'));
  delete manifest.$schema;
  if (manifest.id !== id) throw new Error('Unexpected plugin id: ' + manifest.id);
  if (!check) await mkdir(dir, { recursive: true });
  for (const [name, content] of [
    ['manifest.json', JSON.stringify(manifest, null, 2)],
    ['bundle.tano-plugin.json', canonical],
  ]) {
    const path = resolve(dir, name);
    if (!check) await writeFile(path, content + '\n');
    else if ((await readFile(path, 'utf8')).replaceAll('\r\n', '\n').trimEnd() !== content) {
      throw new Error('Stale ' + path + '. Run npm run plugin:' + id);
    }
  }
  console.log(id, Buffer.byteLength(canonical), integrity);
}
if (!check) await updateDistroDigests();
