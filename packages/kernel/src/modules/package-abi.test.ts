// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { SANDBOX_LIMITS } from '../sandbox/index.js';
import { packageDiff, parseSandboxPackage } from './package.js';

const baseManifest = {
  id: 'excalidraw.board',
  version: '2.0.0',
  abi: 1 as const,
  domain: 'sandboxed' as const,
  origin: 'workspace' as const,
  requires: [{ name: 'tano.workbench.views', config: { views: ['canvas', 'sidebar'] } }],
};
const ui = { html: '<div id="app"></div>', css: 'body{}', source: 'console.log(1);' };
const digestA = 'a'.repeat(64);
const digestB = 'b'.repeat(64);

describe('M6a extended sandbox package ABI (multi-view & external assets)', () => {
  it('parses multi-view packages with external binary assets and supports workspace origin', () => {
    const pkg = parseSandboxPackage(
      {
        manifest: baseManifest,
        worker: 'export function activate() {}',
        views: { canvas: ui, sidebar: { html: '<aside></aside>', css: '', source: '' } },
        assets: [
          { path: 'wasm/scene.wasm', digest: digestA, bytes: 3_700_000, mimeType: 'application/wasm' },
          { path: 'icons/logo.png', digest: digestB, bytes: 4_096, mimeType: 'image/png' },
        ],
      },
      'workspace',
    );
    expect(Object.keys(pkg.views!)).toEqual(['canvas', 'sidebar']);
    expect(pkg.assets).toHaveLength(2);
    expect(Object.isFrozen(pkg.views)).toBe(true);
    expect(Object.isFrozen(pkg.assets)).toBe(true);
  });

  it('rejects path traversal, internal .tano/ paths, duplicate paths, and oversized assets', () => {
    for (const badPath of ['../secret.bin', '/abs/icon.png', '.tano/config.json', 'a//b.png']) {
      expect(() =>
        parseSandboxPackage(
          {
            manifest: baseManifest,
            worker: '',
            assets: [{ path: badPath, digest: digestA, bytes: 100 }],
          },
          'workspace',
        ),
      ).toThrow(/Invalid sandbox asset path/);
    }
    expect(() =>
      parseSandboxPackage(
        {
          manifest: baseManifest,
          worker: '',
          assets: [
            { path: 'dup.bin', digest: digestA, bytes: 10 },
            { path: 'dup.bin', digest: digestB, bytes: 20 },
          ],
        },
        'workspace',
      ),
    ).toThrow(/Duplicate sandbox asset path/);
    expect(() =>
      parseSandboxPackage(
        {
          manifest: baseManifest,
          worker: '',
          assets: [{ path: 'huge.bin', digest: digestA, bytes: SANDBOX_LIMITS.maxAssetBytes + 1 }],
        },
        'workspace',
      ),
    ).toThrow(/Invalid byte size/);
  });

  it('includes multi-view bundles and external assets in human approval diffs', () => {
    const prev = parseSandboxPackage(
      {
        manifest: { ...baseManifest, version: '1.0.0' },
        worker: 'v1',
        views: { canvas: ui },
        assets: [{ path: 'wasm/scene.wasm', digest: digestA, bytes: 1000 }],
      },
      'workspace',
    );
    const next = parseSandboxPackage(
      {
        manifest: { ...baseManifest, version: '2.0.0' },
        worker: 'v1',
        views: { canvas: ui, sidebar: { html: '<p>new</p>', css: '', source: '' } },
        assets: [{ path: 'wasm/scene.wasm', digest: digestB, bytes: 2000, mimeType: 'application/wasm' }],
      },
      'workspace',
    );
    const diff = packageDiff(prev, next);
    expect(diff).toContain('+[views.sidebar.html]');
    expect(diff).toContain(`-wasm/scene.wasm ${digestA} 1000`);
    expect(diff).toContain(`+wasm/scene.wasm ${digestB} 2000 application/wasm`);
  });
});
