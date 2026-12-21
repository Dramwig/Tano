// SPDX-License-Identifier: Apache-2.0
// Local-only Windows reviewer. No generated tests, network adapter or target app is embedded.
import { build } from 'vite';
import { copyFile, mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

assert.equal(process.platform, 'win32');
const root = resolve('artifacts/adr5-seed-review');
await mkdir(root, { recursive: true });
// A live reviewer may hold the previous executable. Keep its UI and binary
// together, and let this build use its own fresh frontend directory.
const snapshot = process.argv.includes('--snapshot');
const fault = process.argv.includes('--test-first-execute-failure');
if (fault) assert.ok(snapshot, 'Fault injection requires a separate snapshot');
let transformed = 0;
const out = snapshot ? await mkdtemp(join(root, 'review-')) : root;
const web = join(out, 'web');
const result = await build({ root: 'examples/workbench-distros/seed', configFile: false,
  plugins: [{ name: 'local-credential-notice', transformIndexHtml: html =>
    html.replace('id="seed"', 'id="seed" data-local-credentials="true"') },
    fault && {
      name: 'isolated-first-execute-failure',
      enforce: 'pre',
      transform(source, id) {
        if (!id.replaceAll('\\','/').endsWith('/packages/workbench/src/seed/index.ts')) return;
        const needle = 'inspection.wrap(clientSandboxExecutor)';
        assert.equal(source.split(needle).length,2);
        transformed++;
        // Only fail the first harness RPC of the archived third generation.
        // No calls to rollback or recovery here. Package bytes stay untouched.
        return source.replace(needle,`inspection.wrap({
          start(pkg, host) {
            const worker = clientSandboxExecutor.start(pkg, host);
            if (pkg.manifest.id !== 'agent.suite' || pkg.manifest.origin !== 'user' ||
                pkg.manifest.version !== '1.6.0') return worker;
            let armed = true;
            return {...worker, async call(name,method,...rest) {
              if (armed && name === 'agent.harness' && method === 'execute') {
                armed = false;
                throw Error('Isolated first execute failure');
              }
              return worker.call(name,method,...rest);
            }};
          },
        })`);
      },
    }],
  build: { outDir: web, modulePreload: false } });
assert.equal(transformed, Number(fault));
const outputs = new Set();
for (const chunk of result.output) {
  outputs.add(chunk.fileName);
  for (const id of Object.keys(chunk.modules ?? {})) {
    assert.doesNotMatch(id.replaceAll('\\', '/'), /packages\/(distro-docs|workspace|editor)\/|workbench-distros\/board\/|desktop-probe/);
  }
}
// Tauri includes the entire frontend directory. Reject stale or unrecognized assets.
for (const file of await readdir(web, { recursive: true })) {
  if (file !== 'assets') assert.ok(outputs.has(file.replaceAll('\\', '/')), 'Unexpected review asset: ' + file);
}
const target = resolve('apps/client/src-tauri/target');
const env = { ...process.env, CARGO_TARGET_DIR: target, TANO_LOCAL_SEED_DEV: 'tano-seed-review' };
delete env.TAURI_CONFIG;
if (snapshot) env.TAURI_CONFIG = JSON.stringify({
  build: { frontendDist: relative(resolve('examples/workbench-distros/seed/desktop'), web).replaceAll('\\','/') },
});
execFileSync('cargo', ['build', '--locked', '--release', '--manifest-path',
  'examples/workbench-distros/seed/desktop/Cargo.toml'], { env, stdio: 'inherit' });
const name = fault ? 'tano-seed-failure-probe.exe' : 'tano-seed-review.exe';
await copyFile(join(target, 'release', 'tano-seed-review.exe'), join(out, name));
console.log(join(out, name));
