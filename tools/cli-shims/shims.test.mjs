// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SHIMS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));

const SHIMS = [
  {
    dir: 'tano-mcp',
    name: 'tano-mcp',
    binKey: 'tano-mcp',
    binFile: 'bin.cjs',
    targetDep: '@tano.page/mcp',
  },
  {
    dir: 'create-tano',
    name: 'create-tano',
    binKey: 'create-tano',
    binFile: 'bin.mjs',
    targetDep: '@tano.page/create-tano-app',
  },
  {
    dir: 'create-tano-app',
    name: 'create-tano-app',
    binKey: 'create-tano-app',
    binFile: 'bin.mjs',
    targetDep: '@tano.page/create-tano-app',
  },
  {
    dir: 'scope-create',
    name: '@tano.page/create',
    binKey: 'create',
    binFile: 'bin.mjs',
    targetDep: '@tano.page/create-tano-app',
  },
];

describe('CLI shim packages', () => {
  for (const shim of SHIMS) {
    it(`validates manifest, Apache-2.0 legal files, and pack list for ${shim.name}`, async () => {
      const folder = join(SHIMS_ROOT, shim.dir);
      const pkg = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
      assert.equal(pkg.name, shim.name);
      assert.equal(pkg.license, 'Apache-2.0');
      assert.equal(pkg.bin?.[shim.binKey], shim.binFile);
      assert.ok(pkg.dependencies?.[shim.targetDep], `Missing dependency ${shim.targetDep}`);

      for (const requiredFile of [shim.binFile, 'LICENSE', 'NOTICE', 'README.md']) {
        await access(join(folder, requiredFile));
        assert.ok(pkg.files?.includes(requiredFile), `${requiredFile} must be listed in files`);
      }

      const binSource = await readFile(join(folder, shim.binFile), 'utf8');
      assert.ok(binSource.startsWith('#!/usr/bin/env node'), 'bin entrypoint must start with node shebang');

      const packed = JSON.parse(
        execFileSync(
          process.platform === 'win32' ? 'cmd.exe' : 'npm',
          process.platform === 'win32'
            ? ['/d', '/s', '/c', 'npm pack --dry-run --json']
            : ['pack', '--dry-run', '--json'],
          {
            cwd: folder,
            encoding: 'utf8',
            windowsHide: true,
          },
        ),
      )[0];
      const packedPaths = new Set(packed.files.map((f) => f.path));
      for (const expected of ['package.json', shim.binFile, 'LICENSE', 'NOTICE', 'README.md']) {
        assert.ok(packedPaths.has(expected), `tarball for ${shim.name} missing ${expected}`);
      }
    });
  }
});
