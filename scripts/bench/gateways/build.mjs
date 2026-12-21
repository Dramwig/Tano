// SPDX-License-Identifier: Apache-2.0
// Build a disposable Windows test binary. No test transport, credential or
// approval bypass is compiled into the product or added to a production crate.
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

assert.equal(process.platform, 'win32');
const flash = process.argv.includes('--flash-continuity');
if (flash) assert.ok(process.argv.includes('--g3'));
const root = resolve('artifacts');
await mkdir(root, { recursive: true });
const dir = await mkdtemp(join(root, 'a5-'));
const app = join(dir, 'apps/client/src-tauri');
const native = join(dir, 'crates/tano-native');
const gateway = join(native, 'src/model_gateway');
const id = 'app.tano.cold-start-bench.c6-a5-' + randomUUID();
const binary = 'a5-' + id.slice(-12);
const target = resolve('apps/client/src-tauri/target');
const copy = name => cp(name, join(dir, name), { recursive: true, errorOnExist: true, force: false });
for (const part of ['Cargo.lock','Cargo.toml','src','build.rs','icons','tests','capabilities','windows','tauri.conf.json']) await copy('apps/client/src-tauri/' + part);
for (const part of ['Cargo.toml','src','build.rs']) await copy('crates/tano-native/' + part);
for (const part of ['LICENSE','apps/mcp/dist/tano-mcp.cjs','apps/client/public/THIRD_PARTY_NOTICES.txt']) await copy(part);
const edit = async (path, fn) => {
  const before = await readFile(path, 'utf8');
  const result = fn(before);
  assert.notEqual(result, before);
  await writeFile(path, result);
};
await edit(join(app,'Cargo.toml'), s => s.replace('name = "tano_lib"', 'name = "a5_lib"').replace('["staticlib", "cdylib", "rlib"]', '["rlib"]') + '\n[[bin]]\nname = "' + binary + '"\npath = "src/main.rs"\n');
await edit(join(app,'src/main.rs'), s => s.replaceAll('tano_lib::','a5_lib::'));
await edit(join(native,'Cargo.toml'), s => s.replace('../tano-host"',resolve('crates/tano-host').replaceAll('\\','/')+'"')
  .replace('../../packages/rust-protocol"',resolve('packages/rust-protocol').replaceAll('\\','/')+'"'));
await edit(join(gateway,'server.rs'), s => s.replaceAll('#[cfg(test)]', ''));
await edit(join(native,'src/activation.rs'), s => s.replace('crate::live_bridge::start(app.clone())?;', `crate::live_bridge::start(app.clone())?;
        }
        if p.binding.groups.contains(&"native.model-gateway") {
            app.state::<crate::model_gateway::GatewayState>().fixture_start()?;`));
await edit(join(gateway,'management.rs'), s => s + `
impl GatewayState {
  pub(crate) fn fixture_start(&self) -> Result<(),String> {
    if std::env::var_os("FIXTURE_RECOVERY").is_some() { return Ok(()); }
    let mut mgr = self.0.lock().unwrap();
    if mgr.config.is_some() { return Err("fixture must never restart".into()); }
    let port:u16 = std::env::var("FIXTURE_PORT").unwrap().parse().unwrap();
    let remote:u16 = std::env::var("FIXTURE_UPSTREAM").unwrap().parse().unwrap();
    let cfg: GatewayConfig = serde_json::from_value(json!({
      "port":port, "connections":(["a","b"].map(|id|json!({"id":id,"baseUrl":"https://example.invalid/v1","model":"test","provider":"fixture","pool":"approved","context":8000,"tools":true,"paid":false,"budget":100000}))),
      "routes":[{"alias":"coding","strategy":"roundRobin","targets":[{"id":"a","priority":0,"weight":1},{"id":"b","priority":0,"weight":1}]}]
    })).unwrap();
    cfg.validate()?;
    let token = std::env::var("FIXTURE_TOKEN").unwrap();
    mgr.access.lock().unwrap().issue(&cfg,&token,"sample".into(), Client {alias_list:vec!["coding".into()],remaining:50000,local_only:false})?;
    let cfg=Arc::new(cfg);
    mgr.listener = Some(Listener::fixture(cfg.clone(),mgr.access.clone(),([127,0,0,1],remote).into())?);
    mgr.config=Some(cfg);
    Ok(())
  }
}
`);
// Only in the disposable A5 copy. Reuse the opt-in native transport with a
// single paid connection. Never copy the dev credential file into artifacts.
if (flash) {
  await edit(join(native,'Cargo.toml'),s=>s.replace('models = []','models = ["dep:zeroize"]'));
  await edit(join(native,'src/models/mod.rs'),s=>s.replace(
    '#[cfg(any(tano_local_seed_dev, all(test, windows)))]\npub(crate) mod local_dev;',
    'pub(crate) mod local_dev;'));
  await edit(join(native,'src/models/local_dev.rs'),s=>s.replace(
    'env!("CARGO_MANIFEST_DIR")', JSON.stringify(resolve('crates/tano-native').replaceAll('\\','/'))));
  await edit(join(gateway,'server.rs'),s=>s.replaceAll('#[cfg(all(test, windows))]','')
    .replace('(v < 2).then','(v < 4).then')
    .replace('if n>=2 ||', 'let n = n % 2; if target.model != "deepseek-flash" ||')
    .replaceAll('two-public-requests','four-public-requests')
    .replace('let response = target',`
            use sha2::{Digest, Sha256};
            static PIN: std::sync::OnceLock<[u8;32]> = std::sync::OnceLock::new();
            let fingerprint: [u8;32] = Sha256::digest(key.as_bytes()).into();
            if PIN.get_or_init(|| fingerprint) != &fingerprint {return Err("unauthorized")}
            let response = target`));
  await edit(join(gateway,'management.rs'),s=>s.replace('let remote:u16','let _remote:u16')
    .replace(/"connections":\(\["a","b"\].*\n +"routes":.*\n/, `
      "connections":[{"id":"flash","baseUrl":"https://api.deepseek.com/v1","model":"deepseek-flash","provider":"deepseek","pool":"approved","context":8000,"tools":true,"paid":true,"budget":100000}],
      "routes":[{"alias":"coding","allowPaid":true,"strategy":"ordered","targets":[{"id":"flash","priority":0,"weight":1}]}]
    `)
    .replace('Listener::fixture(cfg.clone(),mgr.access.clone(),([127,0,0,1],remote).into())',
      'Listener::opted_in_probe(cfg.clone(),std::sync::mpsc::channel().0,mgr.access.clone())'));
}
const frontendDist = relative(app, resolve(process.argv.includes('--a3') ? 'artifacts/adr5-c6/desktop-a3' : process.argv.includes('--g3') ? 'artifacts/adr5-c6/desktop-g3' : 'artifacts/adr5-c6/desktop-a5')).replaceAll('\\','/');
console.log({dir,id,binary});
const result = spawnSync('cargo',['build','--release','--locked','--offline','--features','tauri/custom-protocol,dev-execution',
  '--manifest-path',join(app,'Cargo.toml'),'--bin',binary], {
  env:{...process.env,CARGO_TARGET_DIR:target,VITE_TANO_CHANNEL:'dev',TAURI_CONFIG:JSON.stringify({identifier:id,build:{frontendDist}})},
  windowsHide:true,stdio:'inherit',
});
assert.equal(result.status,0);
await writeFile(join(dir,'fixture.json'), JSON.stringify({ id, flash, exe:join(target,'release',binary+'.exe') }), {flag:'wx'});
console.log(join(dir,'fixture.json'));
