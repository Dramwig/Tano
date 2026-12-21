// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { exportCompositionSelection, parseCompositionSelection, previewComposition, readUpgradeSnapshot } from '@tano.page/workbench/distro/composition';
import { composeDistro } from '@tano.page/workbench/kernel-host/factory/distro-overlay';
import {
  composeDocumentSuites, documentBaseModules, FACTORY_CAPABILITY_NAMES,
  resolveDistroModules, tanoWorkbenchDistroManifest,
} from './distro-manifest';

const product = composeDocumentSuites(tanoWorkbenchDistroManifest);
const empty = { version: 1, distroId: product.id, suites: [], modules: {} } as const;
const context = {
  baseModules: documentBaseModules, hostCapabilities: Object.values(FACTORY_CAPABILITY_NAMES),
  isFeatureEnabled: (feature: string) => isFeatureEnabled(feature as never),
};

describe.each(['desktop', 'web'] as const)('%s product selection', platform => {
  const env = { ...context, platform };
  const suites = product.suites!.filter(suite => !suite.platforms || suite.platforms.includes(platform));

  it('preserves shared sources and explicit choices without transferring local authority', () => {
    const all = product.suites!;
    expect(all).toHaveLength(6);
    for (let mask = 0; mask < 64; mask++) {
      const ids = all.filter((_, i) => mask & (1 << i)).map(suite => suite.id);
      const workspaceSources = ['writing', 'knowledge', 'developer'].map(name => 'tano.suite.' + name)
        .filter(id => ids.includes(id)).map(id => ({ kind: 'suite', id }));
      for (const enabled of [true, false]) {
        const modules = { 'tano.workspace': enabled, 'tano.plans': !enabled };
        const selection = { ...empty, suites: ids, modules };
        const local = { ...selection, grants: ['test-only'], credentials: { name: 'not-portable' },
          approvedBindings: ['local-only'], lease: 'test-only' };
        expect(() => parseCompositionSelection(local, product.id)).toThrow();
        const wire = exportCompositionSelection(local);
        expect(JSON.parse(wire)).toEqual(selection);
        const imported = parseCompositionSelection(wire, product.id);
        const roundTrip = parseCompositionSelection(exportCompositionSelection(imported), product.id);
        expect(roundTrip).toEqual(selection);
        const preview = previewComposition(product, roundTrip, env);
        const workspace = preview.modules.find(item => item.id === 'tano.workspace')!;
        expect(workspace.sources).toEqual([...workspaceSources, { kind: 'manual', enabled }]);
        expect(workspace.desired).toBe(enabled);
        expect(preview.modules.find(item => item.id === 'tano.plans')?.desired).toBe(!enabled);
        expect(preview.absentSuites).toEqual(platform === 'web' && ids.includes('tano.suite.model-gateway')
          ? ['tano.suite.model-gateway'] : []);
      }
    }
  });

  it('composes the power set without missing required providers', () => {
    expect(suites).toHaveLength(platform === 'desktop' ? 6 : 5);
    for (let mask = 0; mask < 2 ** suites.length; mask++) {
      const choices = suites.filter((_, i) => mask & (1 << i)).map(suite => suite.id);
      const result = previewComposition(product, { ...empty, suites: choices }, env);
      expect(result.absentModules, choices.join(',')).toEqual([]);
      expect(result.absentSuites).toEqual([]);
      expect(result.modules.filter(item => item.missing.length).map(item => [item.id, item.missing]), choices.join(',')).toEqual([]);
      const { manifest } = composeDistro(product, [result.overlay]);
      expect(resolveDistroModules(manifest, env).filter(entry => entry.enabledByDefault).map(entry => entry.id).sort())
        .toEqual([...result.resolved].sort());
      if (!mask) {
        expect([...result.resolved].sort()).toEqual(platform === 'desktop'
          ? ['tano.models', 'tano.plugins', 'tano.updates'] : ['tano.models', 'tano.plugins']);
      }
    }
  });

  it('preserves the manual seed choice and keeps desktop-only selections portable', () => {
    const gateway = previewComposition(product, {
      ...empty, suites: ['tano.suite.model-gateway'], modules: { 'tano.models': false },
    }, env);
    expect(gateway.resolved).not.toContain('tano.models');
    expect(gateway.resolved).not.toContain('tano.workspace');
    expect(gateway.resolved).not.toContain('tano.assistant');
    if (platform === 'web') expect(gateway.absentSuites).toEqual(['tano.suite.model-gateway']);
    else expect(gateway.modules.find(item => item.id === 'tano.model-gateway')?.missing)
      .toEqual(expect.arrayContaining(['models.providers', 'models.completion']));
  });

  it('preserves actual trusted preferences before applying the narrower factory defaults', () => {
    const prefs = { 'tano.plans': false, 'tano.editor.markdown': true, 'tano.assistant': false, 'tano.plugins': false, 'tano.updates': false };
    const upgradeSnapshot = readUpgradeSnapshot(tanoWorkbenchDistroManifest, env, {
      getItem: key => key === 'tano.distro.trusted-modules.v1' ? JSON.stringify(prefs) : null,
    });
    const preview = previewComposition(product, empty, { ...env, upgradeSnapshot });
    for (const entry of resolveDistroModules(tanoWorkbenchDistroManifest, env)) {
      const desired = prefs[entry.id as keyof typeof prefs] ?? entry.enabledByDefault ?? true;
      expect(preview.modules.find(item => item.id === entry.id)?.desired, entry.id).toBe(desired);
    }
  });
});
