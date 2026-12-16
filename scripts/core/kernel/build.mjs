// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const source = join(root, 'packages/kernel');
const snapshotFile = join(source, 'api/public.api.txt');
const entries = ['.', './dom', './sandbox-glue', './testing'];

async function compile(stage) {
  const dist = join(stage, 'dist');
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(source, 'tsconfig.build.json'), '--outDir', dist], { stdio: 'inherit' });
  for (const file of ['package-packets.mjs', 'package-packets.d.mts'])
    await copyFile(join(source, 'src/dom', file), join(dist, 'dom', file));
  // Source maps stay relocatable and contain the original source for debuggers.
  for (const file of await readdir(dist, { recursive: true })) {
    if (!file.endsWith('.js.map')) continue;
    const path = join(dist, file);
    const map = JSON.parse(await readFile(path, 'utf8'));
    map.sources = [file.replaceAll('\\', '/').replace(/\.js\.map$/, '.ts')];
    map.sourceRoot = 'kernel-source:///';
    await writeFile(path, JSON.stringify(map));
  }
  return dist;
}

async function snapshot(dist) {
  // Follow the declarations reachable through a public entry. This includes named
  // option types and callbacks whose signatures can change without a barrel edit.
  const seen = new Map();
  async function visit(file) {
    if (seen.has(file)) return;
    const content = (await readFile(file, 'utf8')).replaceAll('\r\n', '\n').replace(/^\/\/# sourceMappingURL=.*$/gm, '').trim();
    seen.set(file, content);
    for (const [, spec] of content.matchAll(/(?:from\s+|import\()(['"][.][^'"]+['"])/g)) {
      const name = spec.slice(1, -1);
      await visit(resolve(dirname(file), name.replace(/\.js$/, '.d.ts').replace(/\.mjs$/, '.d.mts')));
    }
  }
  for (const entry of entries) await visit(join(dist, entry, 'index.d.ts'));
  const exports = JSON.parse(await readFile(join(source, 'package.json'), 'utf8')).exports;
  const parts = [...seen.keys()].sort().map(file => '// ' + relative(dist, file).replaceAll('\\', '/') + '\n' + seen.get(file));
  return ['// SPDX-License-Identifier: Apache-2.0', JSON.stringify(exports, null, 2), ...parts].join('\n\n') + '\n';
}

export async function prepareKernelPackage({ updateSnapshot = false } = {}) {
  execFileSync(process.execPath, [join(root, 'scripts/core/generate-kernel-glue.mjs'), '--check']);
  const stage = await mkdtemp(join(tmpdir(), 'tano-kernel-package-'));
  const dist = await compile(stage);
  const api = await snapshot(dist);
  if (updateSnapshot) {
    await mkdir(dirname(snapshotFile), { recursive: true }); await writeFile(snapshotFile, api);
  } else if ((await readFile(snapshotFile, 'utf8')).replaceAll('\r\n', '\n') !== api) {
    throw new Error('Public kernel API changed. Review the change and run npm run kernel:api:update.');
  }
  const pkg = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  for (const key of entries) {
    const folder = key === '.' ? './dist/' : './dist/' + key.slice(2) + '/';
    pkg.exports[key] = { types: folder + 'index.d.ts', import: folder + 'index.js' };
  }
  delete pkg.private;
  pkg.types = './dist/index.d.ts';
  pkg.files = ['dist', 'schema', 'ABI.md', 'README.md', 'LICENSE', 'NOTICE'];
  await writeFile(join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  for (const file of ['README.md', 'ABI.md']) await copyFile(join(source, file), join(stage, file));
  for (const file of ['LICENSE', 'NOTICE']) await copyFile(join(root, file), join(stage, file));
  await cp(join(source, 'schema'), join(stage, 'schema'), { recursive: true });
  return stage;
}

if (process.argv[1] && realpathSync.native(fileURLToPath(import.meta.url)) === realpathSync.native(resolve(process.argv[1])))
  console.log(await prepareKernelPackage({ updateSnapshot: process.argv.includes('--update') }));
