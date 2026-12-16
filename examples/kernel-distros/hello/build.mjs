// SPDX-License-Identifier: Apache-2.0
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = new URL('./dist/', import.meta.url);
const entry = fileURLToPath(import.meta.resolve('@tano.page/kernel'));
if (!entry.endsWith('.js')) throw new Error('Install the compiled kernel tarball before building.');
const dist = dirname(entry);
await mkdir(out, { recursive: true });
await cp(dist, fileURLToPath(new URL('kernel/', out)), { recursive: true });
const imports = {};
for (const key of ['@tano.page/kernel', '@tano.page/kernel/dom', '@tano.page/kernel/testing']) {
  const path = fileURLToPath(import.meta.resolve(key));
  if (!path.startsWith(join(dist, '/'))) throw new Error('Unexpected kernel distribution layout');
  imports[key] = './kernel/' + path.slice(dist.length + 1).replaceAll('\\', '/');
}
const html = (await readFile(new URL('index.html', import.meta.url), 'utf8')).replace('<!-- importmap -->',
  '<script type="importmap">' + JSON.stringify({ imports }) + '</script>');
await writeFile(new URL('index.html', out), html);
for (const file of ['main.js', 'distro.manifest.js', 'suite.js', 'samples.js', 'boot.js']) await cp(new URL(file, import.meta.url), new URL(file, out));
