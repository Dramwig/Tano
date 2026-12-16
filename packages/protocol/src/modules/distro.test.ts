// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  DISTRO_MANIFEST_VERSION,
  DISTRO_OVERLAY_VERSION,
  WORKBENCH_API_VERSION,
  isCompatibleWorkbenchApi,
} from './distro';

describe('@tano.page/protocol/distro (ADR 0003 D6 / D7 / W6)', () => {
  it('exports experimental 0.x WORKBENCH_API_VERSION and v1 schema versions', () => {
    expect(WORKBENCH_API_VERSION).toMatch(/^0\.\d+\.\d+$/);
    expect(DISTRO_MANIFEST_VERSION).toBe(1);
    expect(DISTRO_OVERLAY_VERSION).toBe(1);
  });

  it('evaluates exact and caret workbenchApi version ranges accurately', () => {
    expect(isCompatibleWorkbenchApi('0.1.0', '0.1.0')).toBe(true);
    expect(isCompatibleWorkbenchApi('0.1.0', '0.1.1')).toBe(false);
    expect(isCompatibleWorkbenchApi('^0.1.0', '0.1.0')).toBe(true);
    expect(isCompatibleWorkbenchApi('^0.1.0', '0.1.4')).toBe(true);
    expect(isCompatibleWorkbenchApi('^0.1.0', '0.2.0')).toBe(false);
    expect(isCompatibleWorkbenchApi('^1.2.0', '1.5.0')).toBe(true);
    expect(isCompatibleWorkbenchApi('^1.2.0', '2.0.0')).toBe(false);
    expect(isCompatibleWorkbenchApi('invalid', '0.1.0')).toBe(false);
  });
});
