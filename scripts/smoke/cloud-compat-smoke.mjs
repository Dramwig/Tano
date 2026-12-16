// SPDX-License-Identifier: Apache-2.0
// Verifies the ADR 0003 W7 exit criterion for Tano-cloud dual-path consumption:
//   1. Compatibility proxy build (`@tano/workbench` -> `@tano.page/distro-docs`,
//      `@tano/{kernel,protocol,markdown,editor}` -> `@tano.page/*`), verifying
//      every `@tano/*` Core subpath imported in sibling `../Tano-cloud` resolves
//      and producing a real Vite production bundle.
//   2. New direct `@tano.page/*` exports build (`@tano.page/distro-docs`,
//      `@tano.page/workbench`, `@tano.page/workspace`, `@tano.page/kernel`,
//      `@tano.page/protocol`, `@tano.page/markdown`, `@tano.page/editor`).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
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
  throw new Error('Run through npm run cloud:compat:smoke -- [artifact-directory]');
}

// 1. If sibling ../Tano-cloud exists, verify every @tano/workbench subpath it imports
//    exists in @tano.page/distro-docs compatibility proxy exports.
const siblingCloud = resolve('..', 'Tano-cloud');
const distroDocsPkg = JSON.parse(await readFile(resolve('packages/distro-docs/package.json'), 'utf8'));
const distroDocsExports = new Set(Object.keys(distroDocsPkg.exports ?? {}));
let verifiedCloudSubpaths = 0;

if (existsSync(siblingCloud)) {
  const seen = new Set();
  const scan = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'target' || entry.name.startsWith('.')) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await scan(full);
      } else if (/\.(ts|mts|tsx|vue|js|mjs)$/.test(entry.name)) {
        const text = await readFile(full, 'utf8');
        for (const match of text.matchAll(/['"]@tano\/workbench(\/[^'"]+)?['"]/g)) {
          const subpath = match[1] ? `.${match[1]}` : '.';
          seen.add(subpath);
        }
      }
    }
  };
  await scan(join(siblingCloud, 'apps'));
  await scan(join(siblingCloud, 'packages'));
  const missing = [...seen].filter((sub) => !distroDocsExports.has(sub));
  assert.deepEqual(missing, [], `Missing @tano.page/distro-docs compat exports for Tano-cloud: ${missing.join(', ')}`);
  verifiedCloudSubpaths = seen.size;
}

// 2. Serve exported @tano.page/* tarballs over a local HTTP registry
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

const run = (cwd, label, command, args) =>
  new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, stdio: 'pipe', windowsHide: true });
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

const project = await mkdtemp(join(tmpdir(), 'tano-cloud-dual-path-'));
const verifiedProject = await realpath(project);

try {
  const devDependencies = {};
  for (const name of ['vite', '@vitejs/plugin-vue', 'vue', 'pinia', 'typescript']) {
    devDependencies[name] = JSON.parse(
      await readFile(resolve('node_modules', name, 'package.json'), 'utf8'),
    ).version;
  }

  // Install BOTH compatibility aliases (@tano/*) AND direct new exports (@tano.page/*)
  const dependencies = {
    '@tano/workbench': `npm:@tano.page/distro-docs@${manifest.version}`,
    '@tano/kernel': `npm:@tano.page/kernel@${manifest.version}`,
    '@tano/protocol': `npm:@tano.page/protocol@${manifest.version}`,
    '@tano/markdown': `npm:@tano.page/markdown@${manifest.version}`,
    '@tano/editor': `npm:@tano.page/editor@${manifest.version}`,
    '@tano.page/distro-docs': manifest.version,
    '@tano.page/workbench': manifest.version,
    '@tano.page/workspace': manifest.version,
    '@tano.page/kernel': manifest.version,
    '@tano.page/protocol': manifest.version,
    '@tano.page/markdown': manifest.version,
    '@tano.page/editor': manifest.version,
  };

  await writeFile(join(project, '.npmrc'), `@tano.page:registry=${origin}\n`);
  await writeFile(
    join(project, 'package.json'),
    JSON.stringify(
      { name: 'tano-cloud-dual-path-smoke', private: true, type: 'module', dependencies, devDependencies },
      null,
      2,
    ),
  );
  await writeFile(
    join(project, 'vite.config.ts'),
    `import { defineConfig } from 'vite';\nimport vue from '@vitejs/plugin-vue';\nexport default defineConfig({ plugins: [vue()] });\n`,
  );

  await run(project, 'npm install', process.execPath, [
    npmCli,
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ]);

  // Build 1: Compatibility proxy path (`@tano/*` -> `@tano.page/distro-docs` & `@tano.page/*`)
  await writeFile(join(project, 'index.html'), '<div id="app"></div><script type="module" src="/compat.ts"></script>');
  await writeFile(
    join(project, 'compat.ts'),
    `import { createApp } from 'vue';
import { createPinia } from 'pinia';
import Workbench from '@tano/workbench';
import { configureWorkbench } from '@tano/workbench/runtime';
import { factoryAgentChat } from '@tano/workbench/agent-chat';
import { t } from '@tano/workbench/i18n';
import { useWorkspaceStore } from '@tano/workbench/stores/workspace';
import { NativeAdapter } from '@tano/workbench/adapter';
import { createKernel } from '@tano/kernel';
configureWorkbench({ adapter: new NativeAdapter() });
const app = createApp(Workbench);
app.use(createPinia());
console.log(Boolean(factoryAgentChat), Boolean(t), Boolean(useWorkspaceStore), Boolean(createKernel));
`,
  );
  await run(project, 'vite build (compat proxy)', process.execPath, [
    join(project, 'node_modules/vite/bin/vite.js'),
    'build',
    '--outDir',
    'dist-compat',
  ]);
  assert(existsSync(join(project, 'dist-compat/index.html')));

  // Build 2: New direct `@tano.page/*` exports path
  await writeFile(join(project, 'index.html'), '<div id="app"></div><script type="module" src="/direct.ts"></script>');
  await writeFile(
    join(project, 'direct.ts'),
    `import { createApp } from 'vue';
import { createPinia } from 'pinia';
import Workbench from '@tano.page/distro-docs';
import { factoryAgentChat } from '@tano.page/distro-docs/agent-chat';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { WORKBENCH_API_VERSION, useWorkbenchContributions } from '@tano.page/workbench/distro';
import { NativeAdapter } from '@tano.page/workspace/adapter';
import { WORKSPACE_CAPABILITY_NAMES } from '@tano.page/workspace/workspace/distro/contribution';
import { createKernel } from '@tano.page/kernel';
configureWorkbench({ adapter: new NativeAdapter() });
const app = createApp(Workbench);
app.use(createPinia());
console.log(WORKBENCH_API_VERSION, Boolean(factoryAgentChat), Boolean(useWorkbenchContributions), Boolean(WORKSPACE_CAPABILITY_NAMES), Boolean(createKernel));
`,
  );
  await run(project, 'vite build (new @tano.page/* exports)', process.execPath, [
    join(project, 'node_modules/vite/bin/vite.js'),
    'build',
    '--outDir',
    'dist-direct',
  ]);
  assert(existsSync(join(project, 'dist-direct/index.html')));

  console.log(
    `PASS Tano-cloud dual-path build (compat proxy [${verifiedCloudSubpaths} cloud subpaths verified] + new @tano.page/* exports) on ${manifest.version}`,
  );
} finally {
  await new Promise((resolveClose) => server.close(resolveClose));
  if ((await realpath(project)) !== verifiedProject) {
    throw new Error('Temporary directory changed; refusing cleanup');
  }
  await rm(verifiedProject, { recursive: true, force: true });
}
