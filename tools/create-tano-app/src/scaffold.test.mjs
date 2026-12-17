// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  parseCliArgs,
  resolveLatestPublishedCoreVersion,
  scaffoldTanoApp,
  toPackageName,
} from './scaffold.mjs';

describe('@tano.page/create-tano-app CLI scaffolder', () => {
  it('parses CLI options and normalizes package names', () => {
    const parsed = parseCliArgs(['my-board', '--template', 'board', '--core-version=0.22.0', '--force']);
    assert.equal(parsed.targetDir, 'my-board');
    assert.equal(parsed.template, 'board');
    assert.equal(parsed.coreVersion, '0.22.0');
    assert.equal(parsed.force, true);
    assert.equal(toPackageName('My Cool App!'), 'my-cool-app');
  });

  it('scaffolds minimal, board, and csv-viewer templates cleanly and guards non-empty directories', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tano-create-app-test-'));
    try {
      for (const template of ['minimal', 'board', 'csv-viewer']) {
        const result = await scaffoldTanoApp({
          cwd: root,
          targetDir: `demo-${template}`,
          template,
          coreVersion: '0.21.0',
        });
        assert.equal(result.packageName, `demo-${template}`);
        const pkg = JSON.parse(await readFile(join(result.destination, 'package.json'), 'utf8'));
        assert.equal(pkg.name, `demo-${template}`);
        assert.equal(pkg.dependencies['@tano.page/workbench'], '0.21.0');
        if (template !== 'csv-viewer') {
          assert.equal(pkg.dependencies['@tano.page/workspace'], undefined);
        }
        assert.equal(pkg.dependencies['@tano.page/distro-docs'], undefined);
      }

      // Guard non-empty target directory unless --force is passed.
      const existing = join(root, 'demo-minimal');
      await writeFile(join(existing, 'keep.txt'), 'keep', 'utf8');
      await assert.rejects(
        () => scaffoldTanoApp({ cwd: root, targetDir: 'demo-minimal' }),
        /not empty/,
      );
      const forced = await scaffoldTanoApp({ cwd: root, targetDir: 'demo-minimal', force: true });
      assert.equal(forced.packageName, 'demo-minimal');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('resolves latest published Core version from registry and falls back cleanly on error', async () => {
    const resolved = await resolveLatestPublishedCoreVersion({
      registry: 'https://registry.example.test/',
      fetchImpl: async (url) => {
        assert.equal(url, 'https://registry.example.test/@tano.page%2fworkbench/latest');
        return {
          ok: true,
          json: async () => ({ version: '0.24.1' }),
        };
      },
      fallback: '0.21.0',
    });
    assert.equal(resolved, '0.24.1');

    const fallback = await resolveLatestPublishedCoreVersion({
      fetchImpl: async () => {
        throw new Error('offline');
      },
      fallback: '0.21.0',
    });
    assert.equal(fallback, '0.21.0');
  });
});
