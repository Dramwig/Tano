// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  tanoBaseDistroComposed,
  tanoBaseDistroManifest,
  tanoFactoryModuleLoaders,
  tanoMinimalDistroComposed,
  tanoWorkbenchDistroComposed,
  tanoWorkbenchDistroManifest,
} from './distro-manifest';
import {
  composeDistro,
  DISTRO_OVERLAY_VERSION,
  type DistroOverlay,
} from '@tano.page/workbench/kernel-host/factory/distro-overlay';
import { describeWorkbenchDistro } from '@tano.page/workbench/kernel-host/factory/distro-describe';

describe('W35-12..14 D11 distro composition, migration, provenance, and describe', () => {
  it('composes base -> product -> dev -> user deterministically without mutating inputs and records field provenance (W35-12)', () => {
    const product: DistroOverlay = {
      overlayVersion: DISTRO_OVERLAY_VERSION,
      id: 'acme.workbench',
      layer: 'product',
      extends: tanoBaseDistroManifest.id,
      name: 'Acme Workbench',
      version: '1.0.0',
      operations: [
        {
          op: 'add',
          entry: {
            id: 'tano.workspace',
            name: '文件工作区',
            provides: ['workspace.files'],
          },
        },
        {
          op: 'add',
          entry: {
            id: 'tano.editor.markdown',
            name: 'Markdown 编辑器',
            requires: ['workspace.files'],
          },
        },
      ],
    };
    const dev: DistroOverlay = {
      overlayVersion: DISTRO_OVERLAY_VERSION,
      id: 'acme.dev',
      layer: 'dev',
      extends: 'acme.workbench',
      operations: [
        { op: 'set', id: 'tano.editor.markdown', patch: { description: 'Dev description' } },
      ],
    };
    const user: DistroOverlay = {
      overlayVersion: DISTRO_OVERLAY_VERSION,
      id: 'user.local',
      layer: 'user',
      extends: 'acme.dev',
      operations: [
        { op: 'set', id: 'tano.editor.markdown', patch: { enabledByDefault: false } },
      ],
    };

    const beforeSnapshot = JSON.stringify([tanoBaseDistroManifest, product, dev, user]);
    const first = composeDistro(tanoBaseDistroManifest, [product, dev, user], {
      registeredLoaderIds: Object.keys(tanoFactoryModuleLoaders),
    });
    const second = composeDistro(tanoBaseDistroManifest, [product, dev, user], {
      registeredLoaderIds: Object.keys(tanoFactoryModuleLoaders),
    });

    expect(first).toEqual(second);
    expect(JSON.stringify([tanoBaseDistroManifest, product, dev, user])).toBe(beforeSnapshot);
    expect(first.manifest.id).toBe('acme.workbench');
    expect(first.provenance.layers).toEqual([
      { id: 'tano.base-workbench', layer: 'base' },
      { id: 'acme.workbench', layer: 'product' },
      { id: 'acme.dev', layer: 'dev' },
      { id: 'user.local', layer: 'user' },
    ]);
    expect(first.provenance.modules['tano.editor.markdown'].addedBy).toEqual({
      layer: 'product',
      overlayId: 'acme.workbench',
    });
    expect(first.provenance.modules['tano.editor.markdown'].fields.description).toEqual({
      layer: 'dev',
      overlayId: 'acme.dev',
    });
    expect(first.provenance.modules['tano.editor.markdown'].fields.enabledByDefault).toEqual({
      layer: 'user',
      overlayId: 'user.local',
    });
  });

  it('enforces all D11 operation and field permission rejections atomically (W35-12)', () => {
    const baseProduct: DistroOverlay = {
      overlayVersion: DISTRO_OVERLAY_VERSION,
      id: 'prod.one',
      layer: 'product',
      extends: tanoBaseDistroManifest.id,
      operations: [
        { op: 'add', entry: { id: 'tano.workspace', provides: ['workspace.files'] } },
      ],
    };

    // Unknown loader rejected
    expect(() =>
      composeDistro(
        tanoBaseDistroManifest,
        [
          {
            overlayVersion: DISTRO_OVERLAY_VERSION,
            id: 'bad.loader',
            layer: 'product',
            extends: tanoBaseDistroManifest.id,
            operations: [{ op: 'add', entry: { id: 'tano.unknown' } }],
          },
        ],
        { registeredLoaderIds: ['tano.workspace'] },
      ),
    ).toThrow(/unregistered trusted module loader/);

    // Embedded executable code rejected
    expect(() =>
      composeDistro(tanoBaseDistroManifest, [
        {
          overlayVersion: DISTRO_OVERLAY_VERSION,
          id: 'bad.code',
          layer: 'product',
          extends: tanoBaseDistroManifest.id,
          operations: [
            { op: 'add', entry: { id: 'tano.workspace', worker: 'evil()' } as never },
          ],
        },
      ]),
    ).toThrow(/embed executable code/);

    // Removing shell or protected module rejected
    expect(() =>
      composeDistro(tanoBaseDistroManifest, [
        baseProduct,
        {
          overlayVersion: DISTRO_OVERLAY_VERSION,
          id: 'bad.remove',
          layer: 'dev',
          extends: 'prod.one',
          operations: [{ op: 'remove', id: 'tano.workbench' }],
        },
      ]),
    ).toThrow(/protected or shell/);

    // Remove + re-add bypass rejected
    expect(() =>
      composeDistro(tanoBaseDistroManifest, [
        baseProduct,
        {
          overlayVersion: DISTRO_OVERLAY_VERSION,
          id: 'bad.bypass',
          layer: 'dev',
          extends: 'prod.one',
          operations: [
            { op: 'remove', id: 'tano.workspace' },
            { op: 'add', entry: { id: 'tano.workspace' } },
          ],
        },
      ]),
    ).toThrow(/remove and re-add/);

    // User layer modifying immutable or non-whitelisted fields rejected
    expect(() =>
      composeDistro(tanoBaseDistroManifest, [
        baseProduct,
        {
          overlayVersion: DISTRO_OVERLAY_VERSION,
          id: 'bad.user',
          layer: 'user',
          extends: 'prod.one',
          operations: [{ op: 'set', id: 'tano.workspace', patch: { domain: 'sandboxed' } }],
        },
      ]),
    ).toThrow(/not permitted to modify field "domain"/);

    // Dev/user layer replace rejected
    expect(() =>
      composeDistro(tanoBaseDistroManifest, [
        baseProduct,
        {
          overlayVersion: DISTRO_OVERLAY_VERSION,
          id: 'bad.replace',
          layer: 'dev',
          extends: 'prod.one',
          operations: [
            { op: 'replace', id: 'tano.workspace', entry: { id: 'tano.workspace' } },
          ],
        },
      ]),
    ).toThrow(/only product layer may replace/);

    // Workspace layer rejected
    expect(() =>
      composeDistro(tanoBaseDistroManifest, [
        {
          overlayVersion: DISTRO_OVERLAY_VERSION,
          id: 'bad.ws',
          layer: 'workspace' as never,
          extends: tanoBaseDistroManifest.id,
          operations: [],
        },
      ]),
    ).toThrow(/Disallowed distro overlay layer "workspace"/);
  });

  it('supports Tano-cloud selective product overlay on top of tano.base-workbench (W35-13)', () => {
    const cloudEntries = tanoWorkbenchDistroManifest.modules.filter((m) =>
      ['tano.workspace', 'tano.editor.markdown', 'tano.assistant'].includes(m.id),
    );
    const tanoCloudOverlay: DistroOverlay = {
      overlayVersion: DISTRO_OVERLAY_VERSION,
      id: 'tano.cloud-workbench',
      layer: 'product',
      extends: tanoBaseDistroManifest.id,
      name: 'Tano Cloud Workbench',
      version: tanoWorkbenchDistroManifest.version,
      operations: cloudEntries.map((entry) => ({ op: 'add', entry })),
    };

    const composed = composeDistro(tanoBaseDistroManifest, [tanoCloudOverlay], {
      registeredLoaderIds: Object.keys(tanoFactoryModuleLoaders),
    });
    expect(composed.manifest.modules.map((m) => m.id)).toEqual([
      'tano.workspace',
      'tano.editor.markdown',
      'tano.assistant',
    ]);
    expect(tanoBaseDistroComposed.manifest.modules).toEqual([]);
    expect(tanoMinimalDistroComposed.manifest.modules.map((m) => m.id)).toEqual([
      'tano.editor.markdown',
    ]);
  });

  it('prints the composed product including field sources, not a fixture or live state (W35-20)', () => {
    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    const output = execFileSync(process.execPath, ['scripts/distro/dump-distro.mjs'], { cwd: root, encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual(describeWorkbenchDistro(tanoWorkbenchDistroComposed));
  }, 30000);

  it('describes offline and live distro snapshots with provenance and recovery hints without leaking host objects (W35-14)', () => {
    const offline = describeWorkbenchDistro(tanoWorkbenchDistroComposed);
    expect(offline.mode).toBe('offline');
    expect(offline.modules.every((m) => m.active === undefined && m.state === undefined)).toBe(true);
    expect(JSON.parse(JSON.stringify(offline))).toEqual(offline);

    const live = describeWorkbenchDistro({
      manifest: tanoWorkbenchDistroComposed.manifest,
      provenance: tanoWorkbenchDistroComposed.provenance,
      runtimeModules: [
        {
          id: 'tano.workspace',
          name: '文件工作区',
          active: false,
          state: 'disabled',
          domain: 'trusted',
          origin: 'factory',
          enabledByDefault: true,
          inactiveReason: 'user-disabled',
        },
        {
          id: 'tano.git',
          name: 'Git',
          active: false,
          state: 'waiting',
          domain: 'trusted',
          origin: 'factory',
          enabledByDefault: true,
          missing: ['workspace.files'],
          possibleProviders: { 'workspace.files': ['tano.workspace'] },
          waitingReason: 'Waiting for capabilities: workspace.files',
          inactiveReason: 'no-provider',
        },
      ],
    });
    expect(live.mode).toBe('live');
    expect(live.modules.find((m) => m.id === 'tano.workspace')?.recoveryHint).toContain('重新启用');
    expect(live.modules.find((m) => m.id === 'tano.git')?.recoveryHint).toContain('tano.workspace');
  });
});
