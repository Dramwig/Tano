// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  DISTRO_MANIFEST_VERSION,
  resolveDistroModules,
  validateDistroManifest,
  type DistroManifest,
} from './distro-manifest-schema';

function baseManifest(): DistroManifest {
  return {
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: 'tano.sample',
    name: 'Sample Distro',
    version: '1.0.0',
    shell: ['tano.workbench'],
    modules: [
      { id: 'tano.second', order: 20, requires: ['workbench.factory.regions'] },
      { id: 'tano.first', order: 10, requires: ['workbench.factory.tab-views'] },
      { id: 'tano.desktop-only', order: 15, platforms: ['desktop'], feature: 'desktopMail' },
      { id: 'tano.web-only', order: 25, platforms: ['web'] },
    ],
  };
}

describe('distro-manifest', () => {
  it('validates and freezes a well-formed distribution manifest', () => {
    const manifest = validateDistroManifest(baseManifest());
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.modules)).toBe(true);
    expect(manifest.shell).toEqual(['tano.workbench']);
  });

  it('rejects duplicate module ids, shell overlap, invalid platforms, and bad versions', () => {
    const base = baseManifest();
    expect(() =>
      validateDistroManifest({
        ...base,
        modules: [...base.modules, { id: 'tano.first' }],
      }),
    ).toThrow(/Duplicate module id/);
    expect(() =>
      validateDistroManifest({
        ...base,
        modules: [{ id: 'tano.workbench' }],
      }),
    ).toThrow(/both shell and modules/);
    expect(() =>
      validateDistroManifest({
        ...base,
        modules: [{ id: 'tano.bad', platforms: ['fridge' as never] }],
      }),
    ).toThrow(/Invalid platform/);
    expect(() =>
      validateDistroManifest({ ...base, manifestVersion: 2 as never }),
    ).toThrow(/Unsupported distribution manifestVersion/);
  });

  it('filters by platform and feature flag and sorts deterministically by order', () => {
    const manifest = baseManifest();
    expect(
      resolveDistroModules(manifest, {
        platform: 'desktop',
        isFeatureEnabled: (flag) => flag === 'desktopMail',
      }).map((entry) => entry.id),
    ).toEqual(['tano.first', 'tano.desktop-only', 'tano.second']);

    expect(
      resolveDistroModules(manifest, {
        platform: 'desktop',
        isFeatureEnabled: () => false,
      }).map((entry) => entry.id),
    ).toEqual(['tano.first', 'tano.second']);

    expect(
      resolveDistroModules(manifest, {
        platform: 'web',
        isFeatureEnabled: () => true,
      }).map((entry) => entry.id),
    ).toEqual(['tano.first', 'tano.second', 'tano.web-only']);
  });
});
