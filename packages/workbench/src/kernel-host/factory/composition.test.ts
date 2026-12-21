// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import {
  composeDistro, exportCompositionSelection, parseCompositionSelection, previewComposition, resolveActivationHints,
  type CompositionSelection, type DistroOverlay,
} from './distro-overlay';
import { validateDistroManifest, type DistroManifest, type DistroSuite } from './distro-manifest-schema';

const writing: DistroSuite = { id: 'writing', name: '写作', description: '写作', modules: ['editor', 'files'] };
const product: DistroManifest = {
  manifestVersion: 1, id: 'demo', version: '1', name: '测试', shell: ['host'], seedModules: ['models'],
  modules: [
    { id: 'models', enabledByDefault: false },
    { id: 'files', provides: ['files.read'], enabledByDefault: false },
    { id: 'editor', provides: ['editor.text'], requires: ['files.read'], enabledByDefault: false },
    { id: 'index', requires: ['editor.text', { name: 'tags.lookup', optional: true }], enabledByDefault: false },
    { id: 'mail', platforms: ['desktop'], enabledByDefault: false,
      activationHints: { schemes: ['mail'], extensions: ['.eml'], commands: ['mail.open'] } },
    { id: 'tables', enabledByDefault: false, activationHints: { extensions: ['.table.json'] } },
  ],
  suites: [
    writing, { ...writing, id: 'knowledge', modules: ['editor', 'files', 'index'] },
    { ...writing, id: 'personal', modules: [], platformModules: { desktop: ['mail'] } },
  ],
};
const both: CompositionSelection = { version: 1, distroId: 'demo', suites: ['writing', 'knowledge'], modules: {} };
const desktop = { platform: 'desktop' } as const;
const overlay: DistroOverlay = {
  overlayVersion: 1, id: 'extension', extends: product.id, layer: 'product', operations: [],
};

it('validates common and platform-specific members against the final protected distribution', () => {
  for (const suite of [
    { ...writing, modules: ['mail'] }, { ...writing, modules: ['absent'] },
    { ...writing, modules: ['models'] }, { ...writing, modules: ['files', 'files'] },
    { ...writing, platformModules: { web: ['mail'] } },
    { ...writing, platforms: ['web'] as const, platformModules: { desktop: ['mail'] } },
    { ...writing, code: 'not data' },
  ]) {
    expect(() => composeDistro({ ...product, suites: [suite] }, [])).toThrow(/writing/);
  }
  expect(() => composeDistro({
    ...product, features: { testGate: { enabled: false } },
    modules: product.modules.map(entry => entry.id === 'files' ? { ...entry, feature: 'testGate' } : entry),
  }, [])).toThrow(/testGate.*writing/);
  expect(() => composeDistro(product, [{ ...overlay, operations: [{ op: 'remove', id: 'files' }] }]))
    .toThrow(/files.*writing/);
  expect(() => composeDistro(product, [{ ...overlay, operations: [{ op: 'remove', id: 'models' }] }]))
    .toThrow(/protected/);
});

it('only product overlays can edit suite definitions and preserves their provenance across profiles', () => {
  const change: DistroOverlay = { ...overlay, suites: [
    { op: 'remove', id: 'knowledge' },
    { op: 'replace', id: 'writing', entry: { ...writing, name: '新写作' } },
    { op: 'add', entry: { ...writing, id: 'tables', modules: ['tables'] } },
  ] };
  const { manifest } = composeDistro(product, [change]);
  expect(manifest.suites?.map(item => item.id)).toEqual(['writing', 'personal', 'tables']);
  expect(manifest.suites?.[0].name).toBe('新写作');
  expect(Object.isFrozen(manifest.suites?.[1].platformModules?.desktop)).toBe(true);
  const { provenance } = composeDistro(manifest, []);
  expect(provenance.suites?.writing.overlayId).toBe('extension');
  expect(provenance.suites?.personal.overlayId).toBe('demo');
  for (const layer of ['user', 'dev'] as const) {
    expect(() => composeDistro(product, [{ ...change, layer }])).toThrow(/product/);
  }
  for (const patch of [{ activationHints: {} }, { feature: 'alternate' }, { enabledByDefault: undefined }]) {
    expect(() => composeDistro(product, [{ ...overlay, layer: 'user', operations: [{ op: 'set', id: 'files', patch }] }]))
      .toThrow(/extension/);
  }
});

it('preserves all enabling sources, manual overrides and upgrade snapshots without inferring active state', () => {
  const preview = previewComposition(product, both, desktop);
  expect(preview.modules.find(item => item.id === 'editor')?.sources).toEqual([
    { kind: 'suite', id: 'writing' }, { kind: 'suite', id: 'knowledge' },
  ]);
  const knowledge = { ...both, suites: ['knowledge'] };
  expect(previewComposition(product, knowledge, desktop).resolved).toEqual(['files', 'editor', 'index']);
  expect(preview.modules.find(item => item.id === 'index')).toMatchObject({ degraded: ['tags.lookup'], missing: [] });
  expect(preview.modules[0]).not.toHaveProperty('actual');
  const held = previewComposition(product, { ...both, modules: { files: false } }, {
    ...desktop, currentEnabled: ['files'], runtime: { files: 'active' },
    sessions: { files: ['draft'] }, permissions: { editor: ['files.read'] },
  });
  expect(held.resolved).toEqual([]);
  expect(held.disable).toEqual(['files']);
  expect(held.modules.find(item => item.id === 'files')).toMatchObject({ actual: 'active', affectedSessions: ['draft'] });
  expect(held.modules.find(item => item.id === 'editor')).toMatchObject({
    missing: ['files.read'], possibleProviders: { 'files.read': ['files'] }, permissions: ['files.read'],
  });
  expect(held.modules.find(item => item.id === 'index')?.missing).toEqual(['editor.text']);
  const migrated = previewComposition(product, both, { ...desktop, upgradeSnapshot: { files: false } });
  expect(migrated.resolved).toEqual([]);
  expect(previewComposition(product, both, { ...desktop, denied: ['files'] }).resolved).toEqual([]);
  expect(() => previewComposition(product, { ...both, modules: { files: false } }, { ...desktop, baseModules: ['files'] }))
    .toThrow(/required base/);
  expect(composeDistro(product, [preview.overlay]).manifest.modules.filter(m => m.enabledByDefault).map(m => m.id))
    .toEqual(preview.resolved);
});

it('exports only choices and retains absent IDs without submitting them to loaders', () => {
  const selection = { ...both, suites: ['personal', 'unknown'], modules: { unknown: true, mail: true }, home: 'view:home' };
  const local = { ...selection, credential: 'private', approvals: ['mail'] };
  expect(parseCompositionSelection(exportCompositionSelection(local), product.id)).toEqual(selection);
  const web = previewComposition(product, selection, { platform: 'web' });
  expect(web.absentSuites).toEqual(['unknown']);
  expect(web.absentModules).toEqual(['unknown', 'mail']);
  expect(web.overlay.operations).toEqual([]);
  expect(previewComposition(product, { ...selection, modules: {} }, desktop).resolved).toEqual(['mail']);
  for (const extra of [
    { home: 'file:///secret' }, { suites: ['writing', 'writing'] }, { distroId: 'other' },
    { modules: { mail: { enabled: true } } }, { operations: [] }, { grants: [] }, { code: 'run' },
  ]) {
    expect(() => parseCompositionSelection({ ...both, ...extra }, product.id)).toThrow();
  }
});

it('looks up only disabled, available declarations without matching empty commands', () => {
  const hints = (resource: string) => resolveActivationHints(product, desktop, [], { resource });
  expect(hints('file:foo.EML?title=hello')).toEqual(['mail']);
  expect(hints('mail:item')).toEqual(['mail']);
  expect(hints('file:foo.table.json')).toEqual(['tables']);
  expect(hints('file:foo.json')).toEqual([]);
  expect(resolveActivationHints(product, desktop, [], { commandSearch: '  ' })).toEqual([]);
  expect(resolveActivationHints(product, desktop, [], { commandSearch: 'Open' })).toEqual(['mail']);
  expect(resolveActivationHints(product, desktop, ['mail'], { resource: 'mail:item' })).toEqual([]);
  expect(resolveActivationHints(product, { platform: 'web' }, [], { resource: 'mail:item' })).toEqual([]);
  for (const activationHints of [{ extensions: ['eml'] }, { schemes: ['file:'] }, { commands: [''] }, { run: true }]) {
    expect(() => validateDistroManifest({ ...product, modules: [{ id: 'invalid', activationHints } as never] }))
      .toThrow(/activationHints/);
  }
});

it('treats approved installation references as metadata only, including scoped preference changes', () => {
  const record = { id: 'generated.board', version: '1.0.0', digest: '3'.repeat(64), enabled: false };
  const selection = { ...both, suites: [], modules: { [record.id]: true, 'other.unknown': false } };
  const context = {
    ...desktop,
    installations: [
      { ...record, privileged: true, grants: ['secret'], source: 'hidden' },
      { ...record, id: 'editor' }, { ...record, id: 'host' }, { ...record, id: 'other.unknown', digest: '' },
    ],
    previousSelection: { ...selection, modules: { [record.id]: false } },
  };
  const preview = previewComposition(product, selection, context);
  expect(preview.installations).toEqual([{ ...record, preference: true, previousPreference: false }]);
  expect(preview.absentModules).toEqual(['other.unknown']);
  expect(preview.enable).toEqual([]);
  expect(preview.resolved).toEqual([]);
  expect(preview.overlay.operations).toEqual([]);
  expect(exportCompositionSelection(preview.selection)).not.toContain(record.digest);
  expect(previewComposition(product, selection, desktop).absentModules).toContain(record.id);
  expect(() => parseCompositionSelection({ ...selection, installations: [record] }, product.id)).toThrow();
});
