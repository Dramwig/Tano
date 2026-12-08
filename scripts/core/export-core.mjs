import { cp, mkdir, mkdtemp, readFile, readdir, writeFile, lstat, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, relative, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { corePackages } from './core-distribution.mjs';
import { prepareKernelPackage } from './kernel/build.mjs';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = resolve(process.argv[2] ?? join(root, 'artifacts/core'));
await mkdir(output, { recursive: true });
const kernel = await prepareKernelPackage();
const packages = corePackages.map(name => name === 'kernel' ? kernel : join(root, name === 'mcp' ? 'apps/mcp' : 'packages/' + name));
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
const npmCli = process.env.npm_execpath;
if (!npmCli?.endsWith('.js')) throw new Error('Run through npm run core:export -- <output-directory>');
const files = [];
async function pack(folder) {
  const args = [npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', output];
  const run = cwd => JSON.parse(execFileSync(process.execPath, args, { cwd, encoding: 'utf8' }))[0];
  if (folder !== join(root, 'packages/workbench')) return run(folder);
  // Keep the editable distribution seed in apps/client and ship the same bytes to Core consumers.
  const stage = await mkdtemp(join(tmpdir(), 'tano-workbench-package-'));
  try {
    const pkg = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
    for (const path of [...pkg.files, '.npmignore']) await cp(join(folder, path), join(stage, path), { recursive: true });
    await cp(join(root, 'apps/client/src/distro/agent-chat'), join(stage, 'src/agent-chat'), { recursive: true });
    pkg.exports['./agent-chat'] = './src/agent-chat/index.ts';
    await writeFile(join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    return run(stage);
  } finally { await rm(stage, { recursive: true, force: true }); }
}
for (const folder of packages) {
  const packed = await pack(folder);
  if (packed.version !== version) throw new Error(`${packed.name} version differs from public Tano ${version}`);
  const bytes = await readFile(join(output, packed.filename));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const file = packed.filename.replace(/\.tgz$/, `-${sha256.slice(0, 12)}.tgz`);
  await rename(join(output, packed.filename), join(output, file));
  files.push({ name: packed.name, version: packed.version, file, sha256 });
}
async function collect(folder, prefix = '') {
  const entries = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const p = join(folder, entry.name), name = prefix + entry.name;
    if ((await lstat(p)).isSymbolicLink()) throw new Error('Core export does not follow symlinks');
    if (entry.isDirectory()) entries.push(...await collect(p, name + '/'));
    else entries.push({ path: name, content: (await readFile(p)).toString('base64') });
  }
  return entries;
}
const native = await collect(join(root, 'crates/tano-native/src'), 'src/');
for (const name of ['Cargo.toml', 'Cargo.lock', 'build.rs', 'LICENSE']) native.push({ path: name, content: (await readFile(join(root, 'crates/tano-native', name))).toString('base64') });
const nativeBytes = Buffer.from(JSON.stringify(native));
await writeFile(join(output, 'tano-native.json'), nativeBytes);
let commit = 'uncommitted';
try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch {}
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0;
await writeFile(join(output, 'core-manifest.json'), JSON.stringify({ format: 1, version, sourceCommit: commit, dirty, packages: files, native: {file: 'tano-native.json', sha256: createHash('sha256').update(nativeBytes).digest('hex')} }, null, 2) + '\n');
console.log(`Core distribution exported to ${relative(root, output)} (${commit}${dirty ? ', working changes' : ''})`);
