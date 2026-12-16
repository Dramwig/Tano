// SPDX-License-Identifier: Apache-2.0
/**
 * Offline distribution manifest & provenance dump CLI (ADR 0003 D11 / W35-14).
 *
 * Usage:
 *   npm run distro:dump
 *   npm run distro:dump -- --distro minimal
 *   npm run distro:dump -- --distro base
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const args = process.argv.slice(2);
const distroIdx = args.indexOf('--distro');
const distroName = distroIdx >= 0 && args[distroIdx + 1] ? args[distroIdx + 1] : 'workbench';

if (!['workbench', 'minimal', 'base'].includes(distroName)) {
  console.error(`Unknown --distro "${distroName}". Expected: workbench | minimal | base`);
  process.exit(1);
}

const baselinePath = resolve(
  root,
  'packages/distro-docs/src/kernel-host/factory/__fixtures__/w35-distro-baseline.json',
);
const snapshot = JSON.parse(readFileSync(baselinePath, 'utf8'));
const pkgJson = JSON.parse(readFileSync(resolve(root, 'packages/workbench/package.json'), 'utf8'));
const manifest = snapshot.manifests[distroName];

const baseLayer = { id: 'tano.base-workbench', layer: 'base' };
const layers =
  distroName === 'base'
    ? [baseLayer]
    : [baseLayer, { id: manifest.id, layer: 'product' }];
const sourceLayer = layers[layers.length - 1];

const output = {
  mode: 'offline',
  distro: {
    id: manifest.id,
    name: manifest.name,
    version: pkgJson.version,
    shell: manifest.shell,
  },
  layers,
  modules: manifest.modules.map((entry) => ({
    id: entry.id,
    ...(entry.name !== undefined ? { name: entry.name } : {}),
    ...(entry.groupId !== undefined ? { groupId: entry.groupId } : {}),
    domain: entry.domain,
    origin: entry.origin,
    enabledByDefault: entry.enabledByDefault ?? true,
    requires: (entry.requires ?? []).map((r) => (typeof r === 'string' ? r : r.name)),
    provides: entry.provides ?? [],
    provenance: {
      addedBy: { layer: sourceLayer.layer, overlayId: sourceLayer.id },
      fields: Object.fromEntries(
        Object.keys(entry).map((key) => [
          key,
          { layer: sourceLayer.layer, overlayId: sourceLayer.id },
        ]),
      ),
    },
  })),
};

process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
