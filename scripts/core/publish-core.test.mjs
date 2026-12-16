import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { corePackages, integrity, sha256 } from './core-distribution.mjs';
import { publishCore } from './publish-core.mjs';

const directories = [];
const protocolVersion = '0.2.0-alpha.7';
const protocolUrl = `https://crates.io/api/v1/crates/tano-page-protocol/${protocolVersion}`;
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tano-core-publisher-')); directories.push(root);
  const nativeDirectory = join(root, 'crates/tano-native');
  await mkdir(nativeDirectory, { recursive: true });
  await writeFile(join(nativeDirectory, 'Cargo.toml'),
    `[dependencies]\ntano_protocol = { version = "${protocolVersion}", package = "tano-page-protocol", path = "../../packages/rust-protocol" }\n`);
  const out = join(root, 'artifacts/core-registry'); await mkdir(out, { recursive: true });
  const manifest = { format: 2, version: '0.8.2', dirty: false, sourceCommit: 'a'.repeat(40), npmRegistry: 'https://registry.npmjs.org/', packages: [] };
  for (const name of corePackages) {
    const bytes = Buffer.from(name), file = `${name}.tgz`; await writeFile(join(out, file), bytes);
    manifest.packages.push({ name: `@tano.page/${name}`, publishedName: `@tano.page/${name}`, version: manifest.version,
      file, sha256: sha256(bytes), integrity: integrity(bytes) });
  }
  await writeFile(join(out, 'host.crate'), 'host');
  manifest.host = { name: 'tano-host', version: manifest.version, file: 'host.crate', sha256: sha256('host') };
  const bytes = Buffer.from('native'); await writeFile(join(out, 'native.crate'), bytes);
  manifest.native = { name: 'tano-native', version: manifest.version, file: 'native.crate', sha256: sha256(bytes) };
  const manifestBytes = JSON.stringify(manifest);
  await writeFile(join(out, 'core-registry.json'), manifestBytes);
  await mkdir(join(out, 'smoke'));
  await writeFile(join(out, 'smoke/summary.json'), JSON.stringify({ sourceCommit: manifest.sourceCommit,
    distributionSha256: sha256(manifestBytes), passed: ['installation', 'workbench-production-build', 'mcp-roundtrip', 'kernel-esm'] }));
  const evidencePath = join(out, 'evidence.json');
  await writeFile(evidencePath, JSON.stringify({ sourceCommit: manifest.sourceCommit,
    commands: ['npm run check', 'npm run test:native', 'npm run mcp:smoke', 'npm run core:registry:smoke'].map(command => ({ command, exitCode: 0 })) }));
  return { root, out, manifest, evidencePath,
    fetchImpl: vi.fn(() => { throw new Error('unexpected crates.io query'); }),
    loadAuth: async () => ({ cwd: root, env: {}, dispose: async () => {} }) };
}
it('keeps the dry run offline and previews the same Core distribution', async () => {
  const f = await fixture();
  const run = vi.fn();
  const loadAuth = vi.fn();
  await expect(publishCore({ ...f, npmCli: '/npm.js', run, loadAuth })).resolves.toEqual(f.manifest);
  expect(run).toHaveBeenCalledTimes(corePackages.length);
  for (const [, args] of run.mock.calls) expect(args).toEqual(expect.arrayContaining(['publish', '--dry-run']));
  expect(f.fetchImpl).not.toHaveBeenCalled();
  expect(loadAuth).not.toHaveBeenCalled();
});
it('retries a partial publication by skipping only identical existing versions', async () => {
  const f = await fixture(), published = [];
  const run = (command, args) => {
    if (command === 'git') return args[0] === 'rev-parse' ? f.manifest.sourceCommit : '';
    if (args[1] === 'view') {
      const item = f.manifest.packages.find(p => args[2].startsWith(p.publishedName + '@'));
      if (item.name === '@tano.page/protocol') return JSON.stringify({ dist: { integrity: item.integrity }, tanoCore: { sourceCommit: f.manifest.sourceCommit } });
      const error = new Error('missing'); error.stderr = 'E404'; throw error;
    }
    if (args[1] === 'publish') published.push(args[2]);
    return 'dramwig';
  };
  await publishCore({ ...f, apply: true, npmCli: '/npm.js', run,
    fetchImpl: async url => url === protocolUrl ? new Response() : Response.json({ version: { checksum: url.includes('tano-host') ? f.manifest.host.sha256 : f.manifest.native.sha256 } }) });
  expect(published).toHaveLength(corePackages.length - 1);
  expect(published.some(path => path.endsWith('protocol.tgz'))).toBe(false);
});
it('rejects a version collision before any remote writes', async () => {
  const f = await fixture(), commands = [];
  const run = (command, args) => {
    commands.push({ command, args });
    if (command === 'git') return args[0] === 'rev-parse' ? f.manifest.sourceCommit : '';
    if (args[1] === 'view') return JSON.stringify({ dist: { integrity: 'different' } });
    return 'dramwig';
  };
  await expect(publishCore({ ...f, apply: true, npmCli: '/npm.js', run })).rejects.toThrow('different code');
  expect(commands.some(c => c.command === 'cargo' || c.args[1] === 'publish')).toBe(false);
});
it('blocks all uploads when the Rust protocol dependency version is missing on crates.io', async () => {
  const f = await fixture();
  const run = vi.fn((command, args) => {
    if (command === 'git') return args[0] === 'rev-parse' ? f.manifest.sourceCommit : '';
    if (args[1] === 'view') { const error = new Error('missing'); error.stderr = 'E404'; throw error; }
    return 'dramwig';
  });
  const fetchImpl = vi.fn(async () => new Response(null, { status: 404 }));
  await expect(publishCore({ ...f, apply: true, npmCli: '/npm.js', run, fetchImpl }))
    .rejects.toThrow(`Publish tano-page-protocol@${protocolVersion} to crates.io before publishing Core`);
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
    `https://crates.io/api/v1/crates/tano-host/${f.manifest.version}`,
    `https://crates.io/api/v1/crates/tano-native/${f.manifest.version}`,
    protocolUrl,
  ]);
  expect(run.mock.calls.some(([command, args]) => command === 'cargo' || args[1] === 'publish')).toBe(false);
});
it('rejects modified archives before contacting a registry', async () => {
  const f = await fixture(); await writeFile(join(f.out, 'editor.tgz'), 'tampered');
  await expect(publishCore({ ...f, npmCli: '/npm.js', run: () => { throw new Error('unexpected network'); } })).rejects.toThrow('artifact changed');
});
it('fails missing publication authentication before publishing any registry artifact', async () => {
  const f = await fixture(), commands = [];
  await expect(publishCore({ ...f, apply: true, npmCli: '/npm.js',
    run: (command, args) => { commands.push(command); return args[0] === 'rev-parse' ? f.manifest.sourceCommit : ''; },
    loadAuth: async () => { throw new Error('Dedicated credential expired'); },
  })).rejects.toThrow('credential expired');
  expect(commands.every(command => command === 'git')).toBe(true);
});
it('isolates credentials to npm and disposes the configuration after a registry failure', async () => {
  const f = await fixture(); let disposed = false;
  const isolated = { cwd: '/isolated', env: { TANO_NPM_PUBLISH_TOKEN: 'test-only' }, dispose: async () => { disposed = true; } };
  await expect(publishCore({ ...f, apply: true, npmCli: '/npm.js', loadAuth: async () => isolated,
    run: (command, args, options) => {
      if (command === 'git') { expect(options.env).toBeUndefined(); return args[0] === 'rev-parse' ? f.manifest.sourceCommit : ''; }
      expect(options.cwd).toBe(isolated.cwd);
      expect(options.env).toBe(isolated.env);
      expect(args.join(' ')).not.toContain('test-only');
      throw new Error('Registry authentication rejected');
    },
  })).rejects.toThrow('authentication rejected');
  expect(disposed).toBe(true);
});
it('publishes the complete set without passing the npm token to Cargo or enabling interactive npm auth', async () => {
  const f = await fixture(), commands = []; let disposed = false;
  const isolated = { cwd: '/isolated', env: { TANO_NPM_PUBLISH_TOKEN: 'test-only' }, dispose: async () => { disposed = true; } };
  await publishCore({ ...f, apply: true, npmCli: '/npm.js', loadAuth: async () => isolated,
    fetchImpl: async url => url === protocolUrl ? new Response() : new Response(null, { status: 404 }),
    run: (command, args, options) => {
      commands.push({ command, args });
      if (command === 'git') return args[0] === 'rev-parse' ? f.manifest.sourceCommit : '';
      if (command === 'cargo') {
        expect(options.env).toBeUndefined();
        if (args[0] === 'package') {
          mkdirSync(join(f.out, 'native-target/package'), { recursive: true });
          writeFileSync(join(f.out, 'native-target/package/host.crate'), 'host');
          writeFileSync(join(f.out, 'native-target/package/native.crate'), 'native');
        }
        return '';
      }
      expect(options.env).toBe(isolated.env);
      expect(options.cwd).toBe(isolated.cwd);
      if (args[1] === 'view') { const error = new Error('missing'); error.stderr = 'E404'; throw error; }
      if (args[1] === 'publish') expect(options.stdio[0]).toBe('ignore');
      return 'dramwig';
    },
  });
  expect(commands.filter(c => c.args[1] === 'publish')).toHaveLength(corePackages.length);
  expect(commands.filter(c => c.command === 'cargo' && c.args[0] === 'publish').map(c => c.args[2])).toEqual(['tano-host', 'tano-native']);
  expect(disposed).toBe(true);
});
