// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { integrity, publicationAllowed, sha256 } from './core-distribution.mjs';
import { publicationAuth } from './core-publish-auth.mjs';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export async function publishCore({ root = repository, apply = false, evidencePath,
  npmCli = process.env.npm_execpath, run = execFileSync, fetchImpl = fetch, loadAuth = publicationAuth } = {}) {
  if (!npmCli?.endsWith('.js')) throw new Error('Run through npm run core:publish');
  const directory = join(root, 'artifacts/core-registry');
  const manifest = JSON.parse(await readFile(join(directory, 'core-registry.json'), 'utf8'));
  let auth;
  const npmOptions = () => ({ cwd: auth?.cwd ?? root, ...(auth ? { env: auth.env } : {}), windowsHide: true });
  const npm = args => run(process.execPath, [npmCli, ...args], { ...npmOptions(), encoding: 'utf8', stdio: 'pipe' });
  const git = args => run('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const crates = [manifest.host, manifest.native];
  for (const item of [...manifest.packages, ...crates]) {
    if (!/^[\w.-]+\.(tgz|crate)$/.test(item.file)) throw new Error('Unsafe Core artifact path');
    const bytes = await readFile(join(directory, item.file));
    if (sha256(bytes) !== item.sha256 || (item.integrity && integrity(bytes) !== item.integrity))
      throw new Error(`Core artifact changed: ${item.file}`);
  }
  if (!apply) {
    for (const item of manifest.packages)
      npm(['publish', join(directory, item.file), '--dry-run', '--ignore-scripts', '--access', 'public', '--registry', manifest.npmRegistry]);
    console.log(`Dry run only: ${manifest.packages.map(p => `${p.publishedName}@${p.version}`).join(', ')}, ${crates.map(c => `${c.name}@${c.version}`).join(', ')}. No packages uploaded.`);
    return manifest;
  }
  const evidence = evidencePath ? JSON.parse(await readFile(resolve(evidencePath), 'utf8')) : undefined;
  publicationAllowed(manifest, evidence);
  const smoke = JSON.parse(await readFile(join(directory, 'smoke/summary.json'), 'utf8'));
  if (smoke.sourceCommit !== manifest.sourceCommit || smoke.distributionSha256 !== sha256(await readFile(join(directory, 'core-registry.json'))) ||
      !['installation', 'workbench-production-build', 'mcp-roundtrip', 'kernel-esm'].every(name => smoke.passed?.includes(name)))
    throw new Error('Registry installation smoke must pass for these exact distribution artifacts');
  if (git(['status', '--porcelain']) || git(['rev-parse', 'HEAD']) !== manifest.sourceCommit ||
      git(['rev-parse', `core-v${manifest.version}^{commit}`]) !== manifest.sourceCommit)
    throw new Error('Publish only from the clean, locally validated immutable Core tag');
  run('git', ['merge-base', '--is-ancestor', manifest.sourceCommit, 'origin/main'], { cwd: root });
  // Repack from the validated source before calling this command; Rust's publisher must
  // publish exactly the prepared archive, not silently reuse a modified source tree.
  auth = await loadAuth({ registry: manifest.npmRegistry });
  try {
    // Never fall back to the short-lived login session and interactive prompts.
    // Reject missing/expired credentials before publishing even the native crate.
    npm(['whoami', '--registry', manifest.npmRegistry]);
    const pending = [];
    for (const item of manifest.packages) {
      try {
        const existing = JSON.parse(npm(['view', `${item.publishedName}@${item.version}`, '--json', '--registry', manifest.npmRegistry]));
        if (existing.dist?.integrity !== item.integrity || existing.tanoCore?.sourceCommit !== manifest.sourceCommit)
          throw new Error(`Immutable npm version already contains different code: ${item.publishedName}@${item.version}`);
      } catch (error) {
        if (/E404/.test(String(error.stderr))) pending.push(item);
        else throw error;
      }
    }
    const queryCrate = (name, version) => fetchImpl(
      `https://crates.io/api/v1/crates/${name}/${encodeURIComponent(version)}`,
      { headers: { 'User-Agent': 'Tano-Core-distribution (https://github.com/Dramwig/Tano)' }, signal: AbortSignal.timeout(30_000) },
    );
    const pendingCrates = [];
    for (const crate of crates) {
      const response = await queryCrate(crate.name, manifest.version);
      if (response.status === 404) pendingCrates.push(crate);
      else {
        if (!response.ok) throw new Error(`Cannot query crates.io: HTTP ${response.status}`);
        if ((await response.json()).version?.checksum !== crate.sha256)
          throw new Error(`Immutable Rust version already contains different code: ${crate.name}`);
      }
    }
    const nativeManifestPath = join(root, 'crates/tano-native/Cargo.toml');
    const nativeManifest = await readFile(nativeManifestPath, 'utf8');
    const protocolDependency = /^\s*tano_protocol\s*=\s*\{([^}\r\n]*)\}/m.exec(nativeManifest)?.[1] ?? '';
    const protocolVersion = /(?:^|,)\s*version\s*=\s*"([^"]+)"/.exec(protocolDependency)?.[1];
    if (!protocolVersion || !/(?:^|,)\s*package\s*=\s*"tano-page-protocol"\s*(?:,|$)/.test(protocolDependency))
      throw new Error('Cannot read the tano-page-protocol dependency version from crates/tano-native/Cargo.toml');
    const protocolResponse = await queryCrate('tano-page-protocol', protocolVersion);
    if (protocolResponse.status === 404)
      throw new Error(`Publish tano-page-protocol@${protocolVersion} to crates.io before publishing Core`);
    if (!protocolResponse.ok)
      throw new Error(`Cannot query tano-page-protocol@${protocolVersion} on crates.io: HTTP ${protocolResponse.status}`);

    // Complete all collision checks before the first remote write. Retrying a partial
    // publication skips only versions whose exact bytes and provenance already match.
    if (pendingCrates.length) {
      const options = ['--manifest-path', join(root, 'crates/Cargo.toml'),
        '--target-dir', join(directory, 'native-target'), '--locked', '--no-verify'];
      run('cargo', ['package', '--workspace', ...options], { cwd: root, stdio: 'inherit' });
      for (const crate of crates) {
        const packed = await readFile(join(directory, 'native-target/package', crate.file));
        if (sha256(packed) !== crate.sha256) throw new Error(`Rust archive changed: ${crate.name}`);
      }
      // Cargo waits for the host to appear in the index before publishing the dependent crate.
      for (const crate of pendingCrates)
        run('cargo', ['publish', '-p', crate.name, ...options], { cwd: root, stdio: 'inherit' });
    }
    for (const item of pending)
      run(process.execPath, [npmCli, 'publish', join(directory, item.file), '--ignore-scripts', '--access', 'public', '--loglevel=warn', '--registry', manifest.npmRegistry],
        { ...npmOptions(), stdio: ['ignore', 'inherit', 'inherit'] });
    console.log(`Core ${manifest.version} published. Consumer: npm run core:sync -- --registry "${join(directory, 'core-registry.json')}"`);
    return manifest;
  } finally { await auth.dispose(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const evidenceIndex = args.indexOf('--evidence');
  const valid = evidenceIndex < 0 ? args : args.filter((_, index) => index !== evidenceIndex && index !== evidenceIndex + 1);
  if (valid.some(arg => !['--apply', '--dry-run'].includes(arg)) ||
      args.includes('--apply') && args.includes('--dry-run') || evidenceIndex >= 0 && !args[evidenceIndex + 1]) {
    console.error('Usage: npm run core:publish -- [--dry-run | --apply --evidence <json-file>]');
    process.exitCode = 1;
  } else publishCore({ apply: args.includes('--apply'), evidencePath: evidenceIndex < 0 ? undefined : args[evidenceIndex + 1] })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
