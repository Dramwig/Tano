// SPDX-License-Identifier: Apache-2.0
// Verifies the ADR 0003 W6 exit criterion: an isolated third-party repository
// based on `examples/create-tano-app` installs ONLY published `@tano.page/*`
// packages (no workspace links, no npm aliases), passes TypeScript typecheck,
// and produces a working Vite production bundle.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { integrity } from '../core/core-distribution.mjs';

const defaultDir = existsSync(resolve('artifacts/core-registry/core-registry.json'))
  ? resolve('artifacts/core-registry')
  : resolve('artifacts/core');
const directory = resolve(process.argv[2] ?? defaultDir);
const manifestPath = existsSync(join(directory, 'core-registry.json'))
  ? join(directory, 'core-registry.json')
  : join(directory, 'core-manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const npmCli = process.env.npm_execpath;
if (!npmCli?.endsWith('.js')) {
  throw new Error('Run through npm run template:smoke -- [artifact-directory]');
}

const project = await mkdtemp(join(tmpdir(), 'tano-create-app-smoke-'));
const verifiedProject = await realpath(project);

const packages = new Map();
for (const item of manifest.packages) {
  const bytes = await readFile(join(directory, item.file));
  const pkg = JSON.parse(
    execFileSync('tar', ['-xOzf', join(directory, item.file), 'package/package.json'], {
      encoding: 'utf8',
    }),
  );
  const publishedName = item.publishedName ?? item.name;
  packages.set(publishedName, {
    item: { ...item, publishedName, integrity: item.integrity ?? integrity(bytes) },
    pkg: { ...pkg, name: publishedName },
    bytes,
  });
}

let origin;
const server = createServer((request, response) => {
  const reqPath = decodeURIComponent(new URL(request.url, origin).pathname).slice(1);
  if (reqPath.startsWith('archives/')) {
    const pkg = [...packages.values()].find((p) => p.item.file === reqPath.slice(9));
    if (pkg) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(pkg.bytes);
      return;
    }
  }
  const pkg = packages.get(reqPath);
  if (!pkg) {
    response.writeHead(404);
    response.end();
    return;
  }
  const metadata = {
    ...pkg.pkg,
    dist: { integrity: pkg.item.integrity, tarball: `${origin}/archives/${pkg.item.file}` },
  };
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({
      name: pkg.pkg.name,
      'dist-tags': { latest: pkg.pkg.version },
      versions: { [pkg.pkg.version]: metadata },
    }),
  );
});
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
origin = `http://127.0.0.1:${server.address().port}`;

const run = (label, command, args) =>
  new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd: project, stdio: 'pipe', windowsHide: true });
    let stderr = '';
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', rejectRun);
    child.on('close', (code) => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`${label} failed (${code}):\n${stdout}\n${stderr}`));
    });
  });

try {
  await cp(resolve('examples/create-tano-app'), project, { recursive: true });
  const tplPkg = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
  for (const dep of Object.keys(tplPkg.dependencies ?? {})) {
    if (dep.startsWith('@tano.page/')) {
      tplPkg.dependencies[dep] = manifest.version;
    }
  }
  await writeFile(join(project, 'package.json'), JSON.stringify(tplPkg, null, 2) + '\n');
  await writeFile(join(project, '.npmrc'), `@tano.page:registry=${origin}\n`);

  await run('npm install', process.execPath, [
    npmCli,
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ]);

  // Verify zero workspace-only or distro-docs packages were pulled in
  assert(!existsSync(join(project, 'node_modules/@tano.page/workspace')));
  assert(!existsSync(join(project, 'node_modules/@tano.page/distro-docs')));

  await run('vue-tsc --noEmit', process.execPath, [
    join(project, 'node_modules/vue-tsc/bin/vue-tsc.js'),
    '--noEmit',
  ]);
  await run('vite build', process.execPath, [
    join(project, 'node_modules/vite/bin/vite.js'),
    'build',
  ]);

  assert(existsSync(join(project, 'dist/index.html')), 'dist/index.html should exist');
  console.log(
    `PASS isolated create-tano-app template install, typecheck, and Vite build on @tano.page/* ${manifest.version}`,
  );
} finally {
  await new Promise((resolveClose) => server.close(resolveClose));
  if ((await realpath(project)) !== verifiedProject) {
    throw new Error('Temporary template directory changed; refusing cleanup');
  }
  await rm(verifiedProject, { recursive: true, force: true });
}
