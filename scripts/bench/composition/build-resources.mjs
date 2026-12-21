// SPDX-License-Identifier: Apache-2.0
// Separate package copy so a benchmark never overwrites the product executable.
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

assert.equal(process.platform, 'win32');
await mkdir('artifacts', {recursive:true});
const dir = await mkdtemp(resolve('artifacts/a4-release-'));
const surface = process.argv.includes('--surface');
const retention = process.argv.includes('--retention');
if (retention) assert.ok(!surface && !process.argv.includes('--running-gateway'));
const id = 'app.tano.cold-start-bench.c6-' + (retention ? 'retention-' : surface ? 'surface-' : 'resources-') + randomUUID();
const binary = 'a4-' + id.slice(-12);
const target = resolve('apps/client/src-tauri/target');
const app = join(dir, 'apps/client/src-tauri');
const assets = join(dir,'desktop-resources');
const actions = process.argv.includes('--actions');
if (actions) assert.ok(surface && process.argv.includes('--expanded'));
await cp(resolve(actions ? 'artifacts/adr5-c6/desktop-surface119-actions' : retention ? 'artifacts/adr5-c6/desktop-retention' : surface ? (process.argv.includes('--expanded') ? 'artifacts/adr5-c6/desktop-surface119' : 'artifacts/adr5-c6/desktop-surface90') : process.argv.includes('--last-holder') ? 'artifacts/adr5-c6/desktop-resources-holder' : 'artifacts/adr5-c6/desktop-resources'),assets,{recursive:true,errorOnExist:true,force:false});
await readFile(join(assets,'index.html'));
const copy = name => cp(name,join(dir,name),{recursive:true,errorOnExist:true,force:false});
for (const name of ['Cargo.toml','Cargo.lock','build.rs','src','icons','tests','capabilities','windows','tauri.conf.json']) {
  await copy('apps/client/src-tauri/'+name);
}
for (const name of ['LICENSE','apps/mcp/dist/tano-mcp.cjs','apps/client/public/THIRD_PARTY_NOTICES.txt']) await copy(name);
const runningGateway = process.argv.includes('--running-gateway');
if (runningGateway) {
  assert.ok(surface && process.argv.includes('--expanded'));
  const { installGatewayFixture } = await import('./running-gateway.mjs');
  await installGatewayFixture(copy,dir);
}
const toml = join(app,'Cargo.toml');
const source = (await readFile(toml,'utf8')).replace('../../../crates/tano-native',resolve(runningGateway ? dir : '.', 'crates/tano-native').replaceAll('\\','/'))
  .replace('name = "tano_lib"', 'name = "a4_lib"').replace('["staticlib", "cdylib", "rlib"]','["rlib"]');
await writeFile(toml,source+'\n[[bin]]\nname = "'+binary+'"\npath = "src/main.rs"\n');
const main = join(app,'src/main.rs');
await writeFile(main,(await readFile(main,'utf8')).replaceAll('tano_lib::','a4_lib::'));
const frontendDist = relative(app,assets).replaceAll('\\','/');
const result = spawnSync('cargo',['build','--release','--locked','--offline','--features','tauri/custom-protocol,dev-execution',
  '--manifest-path',toml,'--bin',binary],{windowsHide:true,stdio:'inherit',env:{...process.env,
  CARGO_TARGET_DIR:target,VITE_TANO_CHANNEL:'dev',TAURI_CONFIG:JSON.stringify({identifier:id,build:{frontendDist}})}});
assert.equal(result.status,0);
const exe = join(target,'release',binary+'.exe');
const digest = createHash('sha256').update(await readFile(exe)).digest('hex');
const fixture = join(dir,'fixture.json');
await writeFile(fixture,JSON.stringify({id,exe,digest,runningGateway}),{flag:'wx'});
console.log(fixture);
