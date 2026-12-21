// SPDX-License-Identifier: Apache-2.0
import { build } from 'vite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const outDir = await mkdtemp(join(tmpdir(), 'tano-seed-probe-'));
try {
  await build({
    root: 'examples/workbench-distros/seed',
    configFile: false,
    plugins: [{
      name: 'seed-test',
      transformIndexHtml: {
        order: 'pre',
        handler: html => html.replace('/src/main.ts', '/src/desktop-probe.ts'),
      },
    }],
    build: { outDir, modulePreload: false },
  });
  const result = spawnSync('cargo', [
    'test', '--manifest-path', 'crates/tano-native/Cargo.toml', '--release', '--locked',
    '--no-default-features', '--features', 'models,tauri/custom-protocol',
    'models::desktop_test::isolated_seed', '--', '--ignored', '--nocapture',
  ], { stdio: 'inherit', env: { ...process.env, TANO_SEED_DIST: outDir } });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
