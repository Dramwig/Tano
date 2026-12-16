// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { buildPlugin } from '../plugin/plugin-build.mjs';
import { updateDistroDigests } from './distro-digests.mjs';

const root = resolve(import.meta.dirname, '../..');
const source = resolve(root, 'examples/plugins/charts');
const destination = resolve(root, 'packages/distro-docs/src/plugins/charts');

async function readLicenseText(directory) {
  const candidates = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'LICENSE-MIT'];
  let result = '';
  for (const name of candidates) {
    try {
      result = await readFile(resolve(directory, name), 'utf8');
      break;
    } catch {
      // continue
    }
  }
  if (!result) throw new Error(`License file missing in ${directory}`);
  for (const extra of ['NOTICE', 'THIRD_PARTY_NOTICES.txt']) {
    try {
      result += '\n' + (await readFile(resolve(directory, extra), 'utf8'));
    } catch {
      // optional
    }
  }
  return result.trim();
}

const inventories = await Promise.all([
  build({
    entryPoints: [resolve(source, 'main.ts')],
    absWorkingDir: root,
    outfile: 'worker-inventory.js',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    metafile: true,
    logLevel: 'silent',
  }),
  build({
    entryPoints: [resolve(source, 'ui/chart-block.ts')],
    absWorkingDir: root,
    outfile: 'ui-inventory.js',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    write: false,
    metafile: true,
    logLevel: 'silent',
  }),
]);

const depDirs = new Set();
for (const inv of inventories) {
  for (const input of Object.keys(inv.metafile.inputs)) {
    const match = input.replaceAll('\\', '/').match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (match) depDirs.add(resolve(root, match[1]));
  }
}

const notices = [
  'Tano Charts Module — Apache-2.0\nCopyright 九野通衢（深圳）科技有限公司\n\nBundled third-party dependencies retain their original permissive licenses:',
];
for (const dir of [...depDirs].sort()) {
  const pkg = JSON.parse(await readFile(resolve(dir, 'package.json'), 'utf8'));
  const licenseName = typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license);
  notices.push(`${pkg.name}@${pkg.version} (${licenseName})\n\n${await readLicenseText(dir)}`);
}
await writeFile(
  resolve(source, 'THIRD_PARTY_NOTICES.txt'),
  notices.join('\n\n========================================\n\n') + '\n',
);

const result = await buildPlugin(source);
const manifest = JSON.parse(await readFile(resolve(source, 'manifest.json'), 'utf8'));
delete manifest.$schema;

await mkdir(destination, { recursive: true });
await writeFile(resolve(destination, 'bundle.tano-plugin.json'), result.canonical + '\n');
await writeFile(resolve(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
await updateDistroDigests();

const totalBytes = Buffer.byteLength(result.canonical, 'utf8');
const workerBytes = Buffer.byteLength(result.pkg.source ?? '', 'utf8');
const uiJsBytes = Buffer.byteLength(result.pkg.ui?.['chart-block']?.source ?? '', 'utf8');
const uiCssBytes = Buffer.byteLength(result.pkg.ui?.['chart-block']?.css ?? '', 'utf8');
console.log(
  `Charts ${manifest.version}: ${totalBytes} bytes total (worker=${workerBytes}, ui.js=${uiJsBytes}, ui.css=${uiCssBytes}), SHA-256 ${result.integrity}`,
);
