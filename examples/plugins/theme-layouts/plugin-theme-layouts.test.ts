// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { appearancePackage } from '../appearance-test-utils';

it('keeps each preset layout-only and respects different reading widths', () => {
  expect(appearance.colors).toBeUndefined();
  expect(appearance.layouts?.map(layout => [layout.id, layout.pageWidth])).toEqual([['islands', 1040], ['paper', 760]]);
  for (const preset of appearance.presets!) {
    expect(preset).toEqual({ id: preset.id, label: preset.label, layout: preset.id });
  }
});

const appearance = appearancePackage('theme-layouts').manifest.appearance!;
