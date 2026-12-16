// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { canonicalPluginJson, hydratePluginPackageAssets, parsePluginPolicy } from '@tano.page/protocol';
import { appearancePackage } from '../appearance-test-utils';

const pkg = appearancePackage('material-icon-theme');

it('keeps artwork offline and outside portable rules with matching attribution', () => {
  const policy = parsePluginPolicy(JSON.stringify({
    version: 1, plugins: [{ manifest: pkg.manifest, mode: 'optional', settings: {}, integrity: 'a'.repeat(64) }],
  }));
  expect(JSON.stringify(policy)).not.toContain('data:image');
  expect(Buffer.byteLength(canonicalPluginJson(pkg))).toBeLessThan(4 * 1024 * 1024);
  const theme = hydratePluginPackageAssets(policy.plugins[0]!.manifest, pkg).appearance!.icons![0]!;
  expect(theme.notice).toContain(readFileSync('examples/plugins/material-icon-theme/LICENSE', 'utf8').trim());
  expect(theme.notice).toContain('Permission is hereby granted');
  expect(Object.keys(theme.icons)).toHaveLength(1123);
  expect(Object.values(theme.icons).some(icon => icon.lightImage)).toBe(true);
  expect(theme.notice).toContain('Copyright (c) 2025 Material Extensions');
  expect(theme.notice).toContain('material-extensions/vscode-material-icon-theme');
  expect(Object.keys(theme.folderNames!).length).toBeGreaterThan(4000);
});
