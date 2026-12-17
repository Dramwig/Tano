// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function desktopBuildArgs(env = process.env, extraArgs = []) {
  const isDevChannel = env.VITE_TANO_CHANNEL === 'dev';
  return isDevChannel
    ? ['build', '--features', 'dev-execution', ...extraArgs]
    : ['build', ...extraArgs];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = spawnSync(
    process.execPath,
    [
      resolve(root, 'node_modules/@tauri-apps/cli/tauri.js'),
      ...desktopBuildArgs(process.env, process.argv.slice(2)),
    ],
    { cwd: resolve(root, 'apps/client'), stdio: 'inherit', env: process.env },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
