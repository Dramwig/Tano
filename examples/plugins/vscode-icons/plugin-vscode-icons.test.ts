// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { canonicalPluginJson, hydratePluginPackageAssets, parsePluginPolicy } from '@tano.page/protocol';
import { appearancePackage } from '../appearance-test-utils';

const pkg = appearancePackage('vscode-icons');

it('keeps artwork offline and outside portable rules with matching attribution', () => {
  const policy = parsePluginPolicy(JSON.stringify({
    version: 1, plugins: [{ manifest: pkg.manifest, mode: 'optional', settings: {}, integrity: 'a'.repeat(64) }],
  }));
  expect(JSON.stringify(policy)).not.toContain('data:image');
  expect(Buffer.byteLength(canonicalPluginJson(pkg))).toBeLessThan(4 * 1024 * 1024);
  const theme = hydratePluginPackageAssets(policy.plugins[0]!.manifest, pkg).appearance!.icons![0]!;
  expect(theme.notice).toContain(readFileSync('examples/plugins/vscode-icons/NOTICE.txt', 'utf8').trim());
  expect(theme.notice).toContain('Permission is hereby granted');
  expect(Object.keys(theme.icons)).toHaveLength(1309);
  expect(Object.values(theme.icons).some(icon => icon.lightImage)).toBe(true);
  expect(theme.notice).toContain('Copyright The vscode-icons Contributors');
  expect(theme.notice).toContain('https://creativecommons.org/licenses/by-sa/4.0/');
  expect(theme.notice).toContain('These artwork adaptations remain CC BY-SA 4.0');
  expect(theme.fileNames).not.toHaveProperty('xposed_init');
});
