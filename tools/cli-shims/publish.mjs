// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHIMS_DIR = resolve(dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = resolve(SHIMS_DIR, '../..');
const REGISTRY = 'https://registry.npmjs.org/';

const PACKAGES = [
  join(REPO_ROOT, 'tools/create-tano-app'),
  join(SHIMS_DIR, 'tano-mcp'),
  join(SHIMS_DIR, 'create-tano'),
  join(SHIMS_DIR, 'create-tano-app'),
  join(SHIMS_DIR, 'scope-create'),
];

function parseArgs(argv) {
  let dryRun = false;
  let otp = '';
  let authType = 'web';
  for (const arg of argv) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--otp=')) {
      otp = arg.slice('--otp='.length).trim();
    } else if (arg.startsWith('--auth-type=')) {
      authType = arg.slice('--auth-type='.length).trim();
    } else {
      throw new Error(`Unknown argument: ${arg}\nUsage: node tools/cli-shims/publish.mjs [--dry-run] [--otp=<code>] [--auth-type=web|legacy]`);
    }
  }
  return { dryRun, otp, authType };
}

function runNpm(args, cwd, stdio = 'inherit') {
  const command = process.platform === 'win32' ? 'cmd.exe' : 'npm';
  const fullArgs =
    process.platform === 'win32' ? ['/d', '/s', '/c', `npm ${args.join(' ')}`] : args;
  return spawnSync(command, fullArgs, {
    cwd,
    encoding: 'utf8',
    stdio,
    windowsHide: true,
  });
}

async function isAlreadyPublished(name, version) {
  const url = `${REGISTRY}${encodeURIComponent(name).replace('%40', '@')}/${encodeURIComponent(version)}`;
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  return res.status === 200;
}

async function main() {
  const { dryRun, otp, authType } = parseArgs(process.argv.slice(2));
  for (const folder of PACKAGES) {
    const pkg = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
    if (!dryRun && (await isAlreadyPublished(pkg.name, pkg.version))) {
      console.log(`Skipping ${pkg.name}@${pkg.version} (already published on ${REGISTRY})`);
      continue;
    }
    console.log(`\n=== Publishing ${pkg.name}@${pkg.version}${dryRun ? ' (dry-run)' : ''} ===`);
    const publishArgs = ['publish', '--access', 'public', `--registry=${REGISTRY}`];
    if (dryRun) {
      publishArgs.push('--dry-run');
    } else if (otp) {
      publishArgs.push(`--otp=${otp}`);
    } else if (authType) {
      publishArgs.push(`--auth-type=${authType}`);
    }
    const result = runNpm(publishArgs, folder, 'inherit');
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      return;
    }
  }
  console.log(`\nAll ${PACKAGES.length} CLI packages processed${dryRun ? ' (dry-run)' : ''}.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
