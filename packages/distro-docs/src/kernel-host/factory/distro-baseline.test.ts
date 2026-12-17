// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DISTRO_MANIFEST_VERSION,
  tanoBaseDistroManifest,
  tanoFactoryModuleLoaders,
  tanoMinimalDistroManifest,
  tanoWorkbenchDistroManifest,
  validateDistroManifest,
  type DistroManifest,
} from './distro-manifest';

const fixturePath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '__fixtures__/w35-distro-baseline.json',
);

export function serializeDistroBaseline(manifest: DistroManifest) {
  return {
    manifestVersion: manifest.manifestVersion,
    id: manifest.id,
    name: manifest.name,
    shell: [...manifest.shell],
    modules: manifest.modules.map((entry) => ({
      id: entry.id,
      ...(entry.groupId !== undefined ? { groupId: entry.groupId } : {}),
      ...(entry.name !== undefined ? { name: entry.name } : {}),
      origin: entry.origin ?? 'factory',
      domain: entry.domain ?? 'trusted',
      ...(entry.order !== undefined ? { order: entry.order } : {}),
      ...(entry.optional !== undefined ? { optional: entry.optional } : {}),
      ...(entry.enabledByDefault !== undefined ? { enabledByDefault: entry.enabledByDefault } : {}),
      ...(entry.platforms !== undefined ? { platforms: [...entry.platforms] } : {}),
      ...(entry.feature !== undefined ? { feature: entry.feature } : {}),
      ...(entry.localWorkspaceOnly !== undefined ? { localWorkspaceOnly: entry.localWorkspaceOnly } : {}),
      requires: [...(entry.requires ?? [])],
      provides: [...(entry.provides ?? [])],
      ...(entry.sandboxLoader
        ? {
            sandboxLoader: {
              format: entry.sandboxLoader.format,
              expectedDigest: entry.sandboxLoader.expectedDigest,
              ...(entry.sandboxLoader.system !== undefined ? { system: entry.sandboxLoader.system } : {}),
              hasPluginManifest: Boolean(entry.sandboxLoader.pluginManifest),
            },
          }
        : {}),
    })),
  };
}

export function buildW35DistroBaselineSnapshot() {
  return {
    schema: 'w35-distro-baseline.v1',
    loaderIds: Object.keys(tanoFactoryModuleLoaders),
    manifests: {
      workbench: serializeDistroBaseline(tanoWorkbenchDistroManifest),
      minimal: serializeDistroBaseline(tanoMinimalDistroManifest),
      base: serializeDistroBaseline(tanoBaseDistroManifest),
    },
  };
}

describe('W35-01 pre-migration distro manifest baseline', () => {
  it('matches the frozen pre-D11 workbench, minimal, and base distro manifests', () => {
    const actual = buildW35DistroBaselineSnapshot();
    if (process.env.UPDATE_W35_BASELINE === '1') {
      mkdirSync(dirname(fixturePath), { recursive: true });
      writeFileSync(fixturePath, `${JSON.stringify(actual, null, 2)}\n`, 'utf8');
    }
    const expected = JSON.parse(readFileSync(fixturePath, 'utf8'));
    // Preserve the historical fixture and account explicitly for W35-19's new blocking edges
    // and graduated stable feature flags removed after their retention cycle.
    const graduatedFeatures = new Set([
      'desktopMailClient',
      'sshRemoteWorkspace',
      'desktopGitSync',
      'workbenchUiTree',
      'editorInputRules',
    ]);
    const workspaceDependencies: Record<string, string> = {
      'tano.editor.markdown': 'workspace.buffers',
      'tano.graph': 'workspace.file-navigation',
      'tano.templates': 'workspace.file-navigation',
      'tano.data-tables': 'workspace.file-handlers',
      'tano.folder-home': 'workspace.file-handlers',
      'tano.attachments': 'workspace.file-handlers',
      'tano.objects': 'workspace.session',
      'tano.git': 'workspace.session',
      'tano.suggestions': 'workspace.buffers',
      'tano.import': 'workspace.file-navigation',
    };
    for (const manifestSnapshot of Object.values(expected.manifests) as { modules: { id: string; feature?: string; requires: string[] }[] }[]) {
      for (const entry of manifestSnapshot.modules) {
        if (entry.feature && graduatedFeatures.has(entry.feature)) delete entry.feature;
      }
    }
    for (const entry of expected.manifests.workbench.modules) {
      const dependency = workspaceDependencies[entry.id];
      if (dependency && !entry.requires.includes(dependency)) entry.requires.unshift(dependency);
    }
    expect(actual).toEqual(expected);
  });

  it('rejects duplicate capability providers and blocking cycles in validateDistroManifest (W35-02)', () => {
    expect(() =>
      validateDistroManifest({
        manifestVersion: DISTRO_MANIFEST_VERSION,
        id: 'test.dup',
        name: 'Dup',
        version: '1.0.0',
        shell: ['tano.workbench'],
        modules: [
          { id: 'mod.a', provides: ['test.cap'] },
          { id: 'mod.b', provides: ['test.cap'] },
        ],
      }),
    ).toThrow(/Duplicate capability provider.*test\.cap.*mod\.a, mod\.b/);

    expect(() =>
      validateDistroManifest({
        manifestVersion: DISTRO_MANIFEST_VERSION,
        id: 'test.cycle',
        name: 'Cycle',
        version: '1.0.0',
        shell: ['tano.workbench'],
        modules: [
          { id: 'mod.a', provides: ['cap.a'], requires: ['cap.b'] },
          { id: 'mod.b', provides: ['cap.b'], requires: ['cap.a'] },
        ],
      }),
    ).toThrow(/Blocking dependency cycle.*mod\.a --\(cap\.b\)--> mod\.b --\(cap\.a\)--> mod\.a/);
  });
});
