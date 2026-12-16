// SPDX-License-Identifier: Apache-2.0
// Pins the SHA-256 content digests of factory sandboxed modules declared in the distro manifest.
// Usage: node scripts/build/distro-digests.mjs [--check]
import { access, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { protocol } from '../plugin/plugin-build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const digestsPath = join(root, 'packages/distro-docs/src/kernel-host/factory/distro-digests.json');
// Every built factory Plugin V2 bundle is discovered automatically, so parallel module work
// never edits a shared list here.
async function pluginV2Modules() {
  const dir = join(root, 'packages/distro-docs/src/plugins');
  const ids = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try { await access(join(dir, entry.name, 'bundle.tano-plugin.json')); ids.push(entry.name); } catch {}
  }
  return ids.sort();
}
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

let kernelModule;
async function kernel() {
  if (!kernelModule) {
    const built = await build({
      entryPoints: [join(root, 'packages/kernel/src/index.ts')],
      bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    });
    kernelModule = import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
  }
  return kernelModule;
}

async function pluginDigest(id) {
  const { parsePluginPackage, canonicalPluginJson } = await protocol();
  const text = await readFile(join(root, 'packages/distro-docs/src/plugins', id, 'bundle.tano-plugin.json'), 'utf8');
  return sha256(canonicalPluginJson(parsePluginPackage(text)));
}

// Kernel sandbox seeds are directories holding manifest.json + worker.js (+ optional ui.html,
// ui.css, ui.js) whose manifest declares origin "factory" and domain "sandboxed". They are
// discovered in the shell and document distro so new seeds need no edit here.
async function kernelSeedDirs(dir, out = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
  if (names.has('manifest.json') && names.has('worker.js')) {
    try {
      const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
      if (manifest.origin === 'factory' && manifest.domain === 'sandboxed' && typeof manifest.id === 'string') {
        out.push({ id: manifest.id, dir, names });
      }
    } catch {}
  }
  for (const entry of entries) {
    if (entry.isDirectory() && entry.name !== 'node_modules') await kernelSeedDirs(join(dir, entry.name), out);
  }
  return out;
}

async function kernelSeedDigest({ dir, names }) {
  const { parseSandboxPackage, packageBytes } = await kernel();
  const read = (name) => readFile(join(dir, name), 'utf8');
  const input = { manifest: JSON.parse(await read('manifest.json')), worker: await read('worker.js') };
  if (names.has('ui.html') || names.has('ui.css') || names.has('ui.js')) {
    input.ui = {
      html: names.has('ui.html') ? await read('ui.html') : '',
      css: names.has('ui.css') ? await read('ui.css') : '',
      source: names.has('ui.js') ? await read('ui.js') : '',
    };
  }
  return sha256(packageBytes(parseSandboxPackage(input, 'factory')));
}

export async function computeDistroDigests() {
  const digests = {};
  for (const id of await pluginV2Modules()) digests[id] = await pluginDigest(id);
  const seeds = [];
  for (const pkg of ['workbench', 'distro-docs']) await kernelSeedDirs(join(root, 'packages', pkg, 'src'), seeds);
  for (const seed of seeds.sort((a, b) => a.id.localeCompare(b.id))) {
    digests[seed.id] = await kernelSeedDigest(seed);
  }
  return { version: 1, digests };
}

// The native connection provider cannot read factory declarations from workspace rules.
// Derive its read-only policy from the same canonical packages and integrity pins.
const policyPath = join(root, 'crates/tano-native/src/plugins/factory-connections.json');
async function factoryConnections({ digests }) {
  const result = {};
  const { parsePluginPackage, canonicalPluginJson } = await protocol();
  for (const id of await pluginV2Modules()) {
    const file = join(root, 'packages/distro-docs/src/plugins', id, 'bundle.tano-plugin.json');
    const pkg = parsePluginPackage(await readFile(file, 'utf8'));
    const { manifest } = pkg;
    if (!manifest.permissions?.includes('connections')) continue;
    if (manifest.id !== id || manifest.manifestVersion !== 2 || manifest.apiVersion !== 1 ||
        sha256(canonicalPluginJson(pkg)) !== digests[id]) throw new Error(`Invalid factory connection pin: ${id}`);
    result[id] = { integrity: digests[id], origins: manifest.networkOrigins };
  }
  return JSON.stringify(result, null, 2) + '\n';
}

/** Rewrites the pinned digest file; build scripts call this after regenerating a bundle. */
export async function updateDistroDigests() {
  const next = await computeDistroDigests();
  await writeFile(digestsPath, JSON.stringify(next, null, 2) + '\n');
  await writeFile(policyPath, await factoryConnections(next));
  return next;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--check')) {
    const expected = JSON.parse(await readFile(digestsPath, 'utf8'));
    const actual = await computeDistroDigests();
    const stale = [...new Set([...Object.keys(actual.digests), ...Object.keys(expected.digests)])].filter((id) => expected.digests?.[id] !== actual.digests[id]);
    if ((await readFile(policyPath, 'utf8')).replaceAll('\r\n', '\n') !== await factoryConnections(actual))
      stale.push('native factory connection policy');
    if (stale.length) {
      console.error(`Pinned distro digests are stale for: ${stale.join(', ')}. Run npm run distro:digests.`);
      process.exit(1);
    }
    console.log('Pinned distro digests verified.');
  } else {
    const { digests } = await updateDistroDigests();
    for (const [id, digest] of Object.entries(digests)) console.log(`${id}: ${digest}`);
  }
}
