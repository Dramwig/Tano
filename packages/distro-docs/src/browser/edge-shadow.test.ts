// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { needsEdgeShadow } from './edge-shadow';
import type { EdgeColor } from './types';

const sidebar: EdgeColor = [248, 248, 247];
const page: EdgeColor = [250, 250, 250];
const white: EdgeColor = [255, 255, 255];
const dark: EdgeColor = [23, 26, 33];
const repeat = (rgb: EdgeColor) => Array(5).fill(rgb);

describe('automatic browser pane shadow', () => {
  it('distinguishes the reported collision from normal light and dark pages', () => {
    expect(needsEdgeShadow(sidebar, repeat(page), false)).toBe(true);
    expect(needsEdgeShadow(sidebar, repeat(sidebar), false)).toBe(true);
    expect(needsEdgeShadow(sidebar, repeat(white), true)).toBe(false);
    expect(needsEdgeShadow(sidebar, repeat(dark), true)).toBe(false);
    expect(needsEdgeShadow(dark, repeat(dark), false)).toBe(true);
    expect(needsEdgeShadow([170, 170, 170], repeat([210, 160, 120]), false)).toBe(false);
  });

  it('requires three matching samples, with unknown colours counted against the shadow', () => {
    expect(needsEdgeShadow(sidebar, [dark, null, page, sidebar, page], false)).toBe(true);
    expect(needsEdgeShadow(sidebar, [page, null, null, null, page], true)).toBe(false);
    expect(needsEdgeShadow(sidebar, null, true)).toBe(false);
    expect(needsEdgeShadow(sidebar, [page, page, page], false)).toBe(false);
  });

  it('avoids flickering between the two thresholds', () => {
    const near = repeat([253, 253, 253]);
    expect(needsEdgeShadow(sidebar, near, false)).toBe(false);
    expect(needsEdgeShadow(sidebar, near, true)).toBe(true);
  });
});
