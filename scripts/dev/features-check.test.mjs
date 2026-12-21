import { expect, it } from 'vitest';
import {
  parseDefinitions,
  scanReferences,
  scanManifestGates,
  compareReferences,
  unsafeChannel,
  formatDevFeatures,
  checkFeatures,
} from './features-check.mjs';
it('reads empty and literal registries and reports unfinished work', () => {
  expect(parseDefinitions('export const features = defineFeatures({});')).toEqual({});
  const defs = parseDefinitions(
    "export const features = defineFeatures({ draft: {status: 'dev', note: 'Draft'}, live: {status: 'stable', note: 'Live'} });",
  );
  expect(formatDevFeatures(defs)).toBe('- draft: Draft');
  expect(formatDevFeatures({})).toBe('- 无');
  expect(compareReferences(defs, ['draft', 'unknown'])).toEqual([
    'Unregistered feature: unknown',
    'Unused feature: live',
  ]);
});
it('scans literal calls and rejects release channel assignments', () => {
  expect(scanReferences(`isFeatureEnabled('one'); isFeatureEnabled("two");`)).toEqual([
    'one',
    'two',
  ]);
  for (const source of [
    'VITE_TANO_CHANNEL=dev',
    'VITE_TANO_CHANNEL: dev',
    '"VITE_TANO_CHANNEL": "dev"',
    'TANO_CHANNEL=dev',
  ])
    expect(unsafeChannel(source)).toBe(true);
  expect(unsafeChannel('VITE_TANO_CHANNEL=stable')).toBe(false);
});
it('checks the real registry and its references', () => {
  expect(() => checkFeatures(process.cwd())).not.toThrow();
});

it('checks literal distro gates without counting unrelated metadata or comments', () => {
  const entry = "id:'example.tool', domain:'sandboxed', origin:'factory'";
  const source = `const modules = [{${entry}, feature:'draft'}, {feature:'other'}]; // feature:'unused'`;
  expect(scanManifestGates(source)).toEqual(['draft']);
  expect(compareReferences({}, scanManifestGates(source))).toEqual(['Unregistered feature: draft']);
  expect(() => scanManifestGates(`const m = {${entry}, feature: dynamic};`)).toThrow('literal');
});
