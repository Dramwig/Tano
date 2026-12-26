// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  DISTRO_MANIFEST_VERSION,
  distroEntryExposure,
  resolveDistroModules,
  validateDistroManifest,
  type DistroManifest,
} from './distro-manifest-schema';
import {
  createKernelDistroSandboxLoader,
  createPluginV2DistroSandboxLoader,
} from './sandbox-loader';
import { KERNEL_ABI_VERSION } from '@tano.page/kernel';

function baseManifest(): DistroManifest {
  return {
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: 'tano.sample',
    name: 'Sample Distro',
    version: '1.0.0',
    shell: ['tano.workbench'],
    modules: [
      { id: 'tano.second', order: 20, requires: ['workbench.factory.regions'] },
      { id: 'tano.first', order: 10, requires: ['workbench.views'] },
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

  it('validates exposure and host references independently of module order', () => {
    const base = baseManifest();
    const module = { id: 'tano.display', exposure: 'companion', hostModule: 'tano.first' } as const;
    const validated = validateDistroManifest({ ...base, modules: [module, ...base.modules] });
    expect(validated.modules[0]).toMatchObject(module);
    expect(distroEntryExposure(validated.modules[0]!)).toBe('companion');
    expect(distroEntryExposure({ domain: 'trusted' })).toBe('builtin');
    for (const hostModule of ['tano.display', 'tano.absent', 'bad ID']) {
      expect(() => validateDistroManifest({ ...base, modules: [{ ...module, hostModule }] })).toThrow(/hostModule/);
    }
    expect(() => validateDistroManifest({ ...base, modules: [{ ...module, exposure: 'unknown' as never }] })).toThrow(/exposure/);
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

  it('validates domain, provides, enabledByDefault, optional requires, and sandboxLoader rules', () => {
    const base = baseManifest();
    const validLoader = createKernelDistroSandboxLoader({
      id: 'sample.sandbox',
      loadPackage: async () => ({
        manifest: {
          id: 'sample.sandbox',
          version: '1.0.0',
          abi: KERNEL_ABI_VERSION,
          origin: 'factory',
          domain: 'sandboxed',
        },
        worker: 'export default {}',
      }),
    });

    const valid = validateDistroManifest({
      ...base,
      modules: [
        {
          id: 'tano.provider',
          domain: 'trusted',
          provides: ['editor.input-rules'],
          requires: [{ name: 'tano.service.typeset.format', optional: true }],
          enabledByDefault: true,
        },
        {
          id: 'sample.sandbox',
          origin: 'factory',
          domain: 'sandboxed',
          enabledByDefault: false,
          sandboxLoader: validLoader,
        },
      ],
    });
    expect(valid.modules[0]?.provides).toEqual(['editor.input-rules']);
    expect(valid.modules[1]?.domain).toBe('sandboxed');
    expect(valid.modules[1]?.enabledByDefault).toBe(false);

    // Sandboxed module without sandboxLoader is rejected.
    expect(() =>
      validateDistroManifest({
        ...base,
        modules: [{ id: 'sample.sandbox', domain: 'sandboxed' }],
      }),
    ).toThrow(/sandboxLoader/);

    // Trusted module with sandboxLoader is rejected.
    expect(() =>
      validateDistroManifest({
        ...base,
        modules: [{ id: 'tano.trusted', domain: 'trusted', sandboxLoader: validLoader }],
      }),
    ).toThrow(/cannot declare sandboxLoader/);

    // Invalid provides capability name or duplicates are rejected.
    expect(() =>
      validateDistroManifest({
        ...base,
        modules: [{ id: 'tano.bad-cap', provides: ['INVALID'] }],
      }),
    ).toThrow(/Invalid provides/);

    expect(() =>
      validateDistroManifest({
        ...base,
        modules: [{ id: 'tano.dup-cap', provides: ['demo.cap', 'demo.cap'] }],
      }),
    ).toThrow(/Invalid provides/);
  });

  it('lazily loads sandbox bundles, computes & locks SHA-256 digest, and rejects digest mismatch', async () => {
    let calls = 0;
    const samplePkg = {
      packageVersion: 1 as const,
      manifest: {
        manifestVersion: 2 as const,
        apiVersion: 1 as const,
        id: 'demo-sandbox',
        name: '演示沙箱',
        version: '1.0.0',
        description: '测试用沙箱模块',
        objectTypes: [],
        relationTypes: [],
        permissions: [],
        networkOrigins: [],
        nativeCommands: [],
        commands: [],
        views: [],
      },
      source: 'export async function activate() {}',
    };
    const loader = createPluginV2DistroSandboxLoader({
      id: 'demo-sandbox',
      loadBundle: async () => {
        calls++;
        return { default: samplePkg };
      },
    });

    expect(calls).toBe(0);
    expect(loader.lockedDigest()).toBeUndefined();

    const first = await loader.load();
    expect(calls).toBe(1);
    expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(loader.lockedDigest()).toBe(first.digest);

    // Subsequent load uses cached/locked result without re-importing.
    const second = await loader.load();
    expect(calls).toBe(1);
    expect(second.digest).toBe(first.digest);

    // Pinned expectedDigest mismatch rejects.
    const badPinned = createPluginV2DistroSandboxLoader({
      id: 'demo-sandbox',
      expectedDigest: '0'.repeat(64),
      loadBundle: async () => ({ default: samplePkg }),
    });
    await expect(badPinned.load()).rejects.toThrow(/摘要校验失败/);
  });
});
