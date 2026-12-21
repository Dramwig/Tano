// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { resolveActivationHints } from '@tano.page/workbench/distro/composition';
import { tanoWorkbenchDistroManifest } from './distro-manifest';
import { composeDocumentSuites } from './suites';

it('discovers only installed and disabled handlers on the matching platform', () => {
  const product = composeDocumentSuites(tanoWorkbenchDistroManifest);
  const desktop = { platform: 'desktop' } as const;
  for (const resource of ['mail:item', 'inbox/letter.EML']) {
    expect(resolveActivationHints(product, desktop, [], { resource })).toEqual(['tano.mail']);
    expect(resolveActivationHints(product, { platform: 'web' }, [], { resource })).toEqual([]);
    expect(resolveActivationHints(product, desktop, ['tano.mail'], { resource })).toEqual([]);
  }
  expect(resolveActivationHints(product, desktop, [], { commandSearch: 'mail' })).toEqual(['tano.mail']);
  expect(resolveActivationHints(product, desktop, [], { resource: 'sample.table.json' })).toEqual(['tano.data-tables']);
});
