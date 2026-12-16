// SPDX-License-Identifier: Apache-2.0
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildPlugin } from '../plugin/plugin-build.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

export async function buildAppearance(id) {
  if (!/^[a-z][a-z0-9-]+$/.test(id)) throw new Error('Expected an appearance plugin ID');
  const source = join(root, 'examples/plugins', id);
  const { pkg, canonical, integrity } = await buildPlugin(source);
  const { manifest } = pkg;
  if (manifest.id !== id || manifest.manifestVersion !== 1 || !manifest.appearance) {
    throw new Error('Expected a declarative appearance manifest matching its directory');
  }
  const target = join(root, 'packages/distro-docs/src/plugins', id);
  await mkdir(target, { recursive: true });
  // The preview is also the Agent checkout. Never copy inline PNGs into the startup graph.
  await writeFile(join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(join(target, 'bundle.tano-plugin.json'), canonical + '\n');
  await writeFile(join(source, `${id}-${manifest.version}.tano-plugin.json`), canonical + '\n');
  return { canonical, integrity };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const id of process.argv.slice(2)) await buildAppearance(id);
}
